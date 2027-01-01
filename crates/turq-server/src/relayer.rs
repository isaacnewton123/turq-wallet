//! Ed25519 Testnet fee-payer relayer, SAC drip faucet, and two-pass Soroban orchestrator.

use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use ed25519_dalek::{Signer, SigningKey};
use stellar_xdr::{
    ContractIdPreimage, ContractIdPreimageFromAddress, DecoratedSignature, Hash, HashIdPreimage,
    HashIdPreimageContractId, LedgerEntryData, Limits, Memo, OperationBody, Preconditions, ReadXdr,
    ScBytes, ScVal, SequenceNumber, Signature, SignatureHint, SorobanAuthorizationEntry,
    SorobanTransactionData, TransactionEnvelope, TransactionExt, TransactionResult,
    TransactionResultResult, TransactionV1Envelope, Uint256, WriteXdr,
};
use tokio::{io::AsyncWriteExt, sync::Mutex};
use turq_crypto::{derive_smart_account_address, ML_DSA_65_PK_LEN};
use turq_types::{McpErrorCode, StroopAmount, NATIVE_XLM_SAC_TESTNET};
use zeroize::Zeroizing;

use crate::{
    config::ServerConfig,
    db::TurqDb,
    error::AppError,
    stellar_rpc::{extract_owner_pk_from_ledger_entry, StellarRpcClient},
    tx_builder::{
        build_create_contract_envelope_b64, build_create_contract_v2_envelope_b64,
        build_invoke_contract_envelope_b64, build_upload_wasm_envelope_b64, contract_strkey,
        ed25519_strkey, i128_to_scval, strkey_to_sc_address,
    },
    xdr_guard::{parse_v1_envelope, sha256_bytes, validate_sponsored_xdr, RPC_XDR_LIMITS},
};

/// Receipt returned after a Testnet transaction reaches `SUCCESS`.
#[derive(Debug, Clone)]
pub struct SponsoredTxReceipt {
    /// Confirmed hex-encoded Stellar transaction hash.
    pub tx_hash: String,
    /// Confirmed ledger sequence.
    pub ledger: u32,
    /// Total fee stamped on the submitted transaction in stroops.
    pub fee_stroops: u32,
}

/// Pre-fetched authoritative on-chain `OwnerPk` and pre-RPC generation snapshot for an
/// already-deployed `TurqAccount`.
#[derive(Debug, Clone)]
pub struct PrefetchedAccountOwnerPk {
    /// Live on-chain 1,952-byte ML-DSA-65 `DataKey::OwnerPk`.
    pub owner_pk: [u8; ML_DSA_65_PK_LEN],
    /// `TurqDb::pk_sync_generation` captured before issuing the Soroban RPC query.
    pub pk_sync_generation: u64,
}

/// Result of batched deploy preflight checks for a deterministic `TurqAccount`.
#[derive(Debug, Clone)]
pub struct DeployAccountPreflight {
    /// Deterministic `C...` Smart Account StrKey.
    pub c_address: String,
    /// Resolved `TurqFactory` contract ID used to derive/deploy `c_address`.
    pub factory_contract_id: String,
    /// Populated when `c_address` already exists on-chain, containing its validated on-chain
    /// `OwnerPk` and pre-RPC `pk_sync_generation` guard.
    pub already_deployed: Option<PrefetchedAccountOwnerPk>,
}

/// Deployment result for a deterministic `TurqAccount`.
#[derive(Debug, Clone)]
pub struct DeployAccountOutcome {
    /// Deterministic `C...` Smart Account StrKey.
    pub c_address: String,
    /// `true` once deployed on-chain.
    pub deployed: bool,
    /// `true` if short-circuited via existing ledger state.
    pub already_deployed: bool,
    /// Deployment transaction hash, if newly submitted.
    pub tx_hash: Option<String>,
    /// Resolved `TurqFactory` contract ID used to derive/deploy `c_address`.
    pub factory_contract_id: String,
}

/// Maximum submission attempts when recovering from `tx_bad_seq` or `tx_no_account`.
const MAX_SUBMIT_ATTEMPTS: u32 = 4;

/// Maximum submission attempts when Soroban RPC returns `TRY_AGAIN_LATER`.
const MAX_TRY_AGAIN_LATER_ATTEMPTS: u32 = 4;

/// Sequence state protected by `Relayer::submit_mutex`.
#[derive(Debug, Default)]
struct SubmitState {
    /// Highest sequence number accepted (`PENDING` or `DUPLICATE`) by Soroban RPC.
    last_accepted_seq: Option<i64>,
}

enum RetryReason {
    SequenceOrAccount,
    TryAgainLater,
}

enum SubmitOutcome {
    Accepted(String),
    Retry(RetryReason),
    Fail(AppError),
}

/// Manages the server's Ed25519 Testnet fee-payer account and serialized sequence submission.
pub struct Relayer {
    signing_key: SigningKey,
    public_key_bytes: [u8; 32],
    relayer_g_address: String,
    network_id: [u8; 32],
    network_passphrase: String,
    rpc: StellarRpcClient,
    db: TurqDb,
    config: ServerConfig,
    /// Tracks whether the relayer `G...` account is known to be funded on-chain so steady-state
    /// simulations run without locking `submit_mutex`.
    funded: AtomicBool,
    /// Serializes sequence-number assignment -> Ed25519 sign -> `sendTransaction`.
    submit_mutex: Arc<Mutex<SubmitState>>,
    contract_bootstrap_mutex: Arc<Mutex<()>>,
}

impl Relayer {
    /// Initializes the relayer by loading or generating its Ed25519 fee-payer keypair.
    pub async fn initialize(
        config: ServerConfig,
        rpc: StellarRpcClient,
        db: TurqDb,
    ) -> Result<Self, AppError> {
        let secret_bytes = load_or_create_relayer_key(&config.relayer_key_path).await?;
        let signing_key = SigningKey::from_bytes(&secret_bytes);
        let public_key_bytes = signing_key.verifying_key().to_bytes();
        let relayer_g_address = ed25519_strkey(public_key_bytes);
        let network_id = sha256_bytes(config.network_passphrase.as_bytes());

        Ok(Self {
            signing_key,
            public_key_bytes,
            relayer_g_address,
            network_id,
            network_passphrase: config.network_passphrase.clone(),
            rpc,
            db,
            config,
            funded: AtomicBool::new(false),
            submit_mutex: Arc::new(Mutex::new(SubmitState::default())),
            contract_bootstrap_mutex: Arc::new(Mutex::new(())),
        })
    }

    /// Returns the relayer's classic `G...` public address.
    #[must_use]
    pub fn g_address(&self) -> &str {
        &self.relayer_g_address
    }

    /// Returns the relayer's raw 32-byte Ed25519 public key.
    #[must_use]
    pub fn public_key_bytes(&self) -> [u8; 32] {
        self.public_key_bytes
    }

    /// Returns the active `TurqFactory` contract ID if configured or already bootstrapped.
    pub async fn current_factory_id(&self) -> Result<Option<String>, AppError> {
        if let Some(id) = &self.config.factory_contract_id {
            return Ok(Some(id.clone()));
        }
        self.db.get_meta("factory_contract_id").await
    }

    /// Returns the active `TurqPulse` contract ID if configured or already bootstrapped.
    pub async fn current_pulse_id(&self) -> Result<Option<String>, AppError> {
        if let Some(id) = &self.config.pulse_contract_id {
            return Ok(Some(id.clone()));
        }
        self.db.get_meta("pulse_contract_id").await
    }

    /// Resolves (and auto-bootstraps from compiled WASM if needed) `(factory_id, pulse_id)`,
    /// verifying on-chain existence so stale `server_meta` entries recover after ledger resets.
    pub async fn ensure_contracts_bootstrapped(
        &self,
    ) -> Result<(String, Option<String>), AppError> {
        let pulse_wasm_path = self.config.wasm_artifacts_dir.join("turq_pulse.wasm");
        if let Some(resolved) = self
            .resolve_deployed_contracts(pulse_wasm_path.exists())
            .await?
        {
            return Ok(resolved);
        }

        let _guard = self.contract_bootstrap_mutex.lock().await;
        if let Some(resolved) = self
            .resolve_deployed_contracts(pulse_wasm_path.exists())
            .await?
        {
            return Ok(resolved);
        }

        let factory_id = if let Some(pinned_factory) = &self.config.factory_contract_id {
            pinned_factory.clone()
        } else {
            let cached_factory = match self.db.get_meta("factory_contract_id").await? {
                Some(fid) if self.rpc.is_contract_deployed(&fid).await? => Some(fid),
                Some(stale) => {
                    tracing::warn!(
                        factory = %stale,
                        "cached TurqFactory contract is missing on Stellar RPC; re-bootstrapping"
                    );
                    None
                }
                None => None,
            };

            if let Some(fid) = cached_factory {
                fid
            } else {
                let acct_wasm_path = self.config.wasm_artifacts_dir.join("turq_account.wasm");
                let factory_wasm_path = self.config.wasm_artifacts_dir.join("turq_factory.wasm");
                if !acct_wasm_path.exists() || !factory_wasm_path.exists() {
                    return Err(AppError::Internal(
                        "TURQ_FACTORY_CONTRACT_ID is unset and compiled WASM artifacts were not found"
                            .to_owned(),
                    ));
                }

                let acct_wasm = tokio::fs::read(&acct_wasm_path).await.map_err(|e| {
                    AppError::Internal(format!("failed to read {}: {e}", acct_wasm_path.display()))
                })?;
                let acct_hash = sha256_bytes(&acct_wasm);
                self.upload_wasm_bytes(acct_wasm).await?;

                let factory_wasm = tokio::fs::read(&factory_wasm_path).await.map_err(|e| {
                    AppError::Internal(format!(
                        "failed to read {}: {e}",
                        factory_wasm_path.display()
                    ))
                })?;
                let factory_hash = sha256_bytes(&factory_wasm);
                self.upload_wasm_bytes(factory_wasm).await?;

                let factory_salt = sha256_bytes(b"turq:bootstrap:factory:v1");
                let acct_hash_scval =
                    ScVal::Bytes(ScBytes(acct_hash.to_vec().try_into().map_err(|_| {
                        AppError::Internal("invalid wasm hash length".into())
                    })?));
                let fid = self
                    .create_contract_v2(factory_salt, factory_hash, vec![acct_hash_scval])
                    .await?;
                self.db.set_meta("factory_contract_id", &fid).await?;
                fid
            }
        };

        let pulse_id = if let Some(pinned_pulse) = &self.config.pulse_contract_id {
            Some(pinned_pulse.clone())
        } else {
            let cached_pulse = match self.db.get_meta("pulse_contract_id").await? {
                Some(pid) if self.rpc.is_contract_deployed(&pid).await? => Some(pid),
                Some(stale) => {
                    tracing::warn!(
                        pulse = %stale,
                        "cached TurqPulse contract is missing on Stellar RPC; re-bootstrapping"
                    );
                    None
                }
                None => None,
            };

            if let Some(pid) = cached_pulse {
                Some(pid)
            } else if pulse_wasm_path.exists() {
                let pulse_wasm = tokio::fs::read(&pulse_wasm_path).await.map_err(|e| {
                    AppError::Internal(format!("failed to read {}: {e}", pulse_wasm_path.display()))
                })?;
                let pulse_hash = sha256_bytes(&pulse_wasm);
                self.upload_wasm_bytes(pulse_wasm).await?;
                let pulse_salt = sha256_bytes(b"turq:bootstrap:pulse:v1");
                let id = self.create_contract(pulse_salt, pulse_hash).await?;
                self.db.set_meta("pulse_contract_id", &id).await?;
                Some(id)
            } else {
                None
            }
        };

        Ok((factory_id, pulse_id))
    }

    async fn resolve_deployed_contracts(
        &self,
        pulse_wasm_exists: bool,
    ) -> Result<Option<(String, Option<String>)>, AppError> {
        let factory_id = if let Some(pinned_factory) = &self.config.factory_contract_id {
            if !self.rpc.is_contract_deployed(pinned_factory).await? {
                return Err(AppError::UpstreamRpc(format!(
                    "configured TURQ_FACTORY_CONTRACT_ID ({pinned_factory}) is not deployed on the target Stellar RPC"
                )));
            }
            pinned_factory.clone()
        } else {
            let Some(fid) = self.db.get_meta("factory_contract_id").await? else {
                return Ok(None);
            };
            if !self.rpc.is_contract_deployed(&fid).await? {
                return Ok(None);
            }
            fid
        };

        if let Some(pinned_pulse) = &self.config.pulse_contract_id {
            return Ok(Some((factory_id, Some(pinned_pulse.clone()))));
        }
        match self.db.get_meta("pulse_contract_id").await? {
            Some(pid) if self.rpc.is_contract_deployed(&pid).await? => {
                Ok(Some((factory_id, Some(pid))))
            }
            None if !pulse_wasm_exists => Ok(Some((factory_id, None))),
            _ => Ok(None),
        }
    }

    async fn ensure_funded_locked(
        &self,
        submit_state: &mut SubmitState,
    ) -> Result<(i64, StroopAmount), AppError> {
        if let Some(info) = self
            .rpc
            .get_account_seq_and_balance(&self.relayer_g_address)
            .await?
        {
            self.funded.store(true, Ordering::Release);
            return Ok(info);
        }

        // Account is absent on ledger (initial startup or ledger reset): clear stale local sequence.
        submit_state.last_accepted_seq = None;
        self.funded.store(false, Ordering::Release);

        tracing::info!(
            relayer = %self.relayer_g_address,
            "relayer account absent on ledger; requesting Testnet Friendbot funding"
        );
        self.rpc.fund_via_friendbot(&self.relayer_g_address).await?;
        let info = self
            .rpc
            .get_account_seq_and_balance(&self.relayer_g_address)
            .await?
            .ok_or_else(|| {
                AppError::UpstreamRpc("relayer account still absent after Friendbot funding".into())
            })?;
        self.funded.store(true, Ordering::Release);
        Ok(info)
    }

    /// Ensures the relayer G... account is funded via Friendbot if absent on ledger.
    pub async fn ensure_funded(&self) -> Result<(i64, StroopAmount), AppError> {
        let mut submit_state = self.submit_mutex.lock().await;
        self.ensure_funded_locked(&mut submit_state).await
    }

    /// Returns `(onchain_seq, freshly_funded)` for the relayer without locking `submit_mutex`
    /// in steady state, falling back to locked `ensure_funded_locked` only when the account is
    /// absent or reset. `freshly_funded` is `true` when the locked funding path was traversed.
    async fn resolve_funded_sequence_unlocked(&self) -> Result<(i64, bool), AppError> {
        if self.funded.load(Ordering::Acquire) {
            if let Some((seq, _)) = self
                .rpc
                .get_account_seq_and_balance(&self.relayer_g_address)
                .await?
            {
                return Ok((seq, false));
            }
            self.funded.store(false, Ordering::Release);
        }

        let mut submit_state = self.submit_mutex.lock().await;
        let (seq, _) = self.ensure_funded_locked(&mut submit_state).await?;
        Ok((seq, true))
    }

    /// Returns the relayer `G...` account's current sequence number and balance, if funded.
    pub async fn relayer_status(&self) -> Result<Option<(i64, StroopAmount)>, AppError> {
        self.rpc
            .get_account_seq_and_balance(&self.relayer_g_address)
            .await
    }

    /// Runs Recording Mode simulation for an unsigned contract call and returns assembled base64 XDR + latest ledger.
    pub async fn prepare_recording_proposal_xdr(
        &self,
        contract_c_address: &str,
        method: &str,
        args: Vec<ScVal>,
    ) -> Result<(String, u32), McpErrorCode> {
        let (assembled, latest_ledger, _) = self
            .prepare_recording_proposal_with_auth(contract_c_address, method, args)
            .await?;
        Ok((assembled, latest_ledger))
    }

    /// Runs Recording Mode simulation for an unsigned contract call and returns assembled base64 XDR,
    /// latest ledger, and decoded `SorobanAuthorizationEntry` items recorded by Soroban RPC.
    pub async fn prepare_recording_proposal_with_auth(
        &self,
        contract_c_address: &str,
        method: &str,
        args: Vec<ScVal>,
    ) -> Result<(String, u32, Vec<SorobanAuthorizationEntry>), McpErrorCode> {
        let initial_b64 = build_invoke_contract_envelope_b64(
            &self.relayer_g_address,
            1,
            contract_c_address,
            method,
            args,
            Vec::new(),
            100,
        )
        .map_err(|_| McpErrorCode::InvalidInput)?;

        let sim = self
            .rpc
            .simulate_transaction(&initial_b64, Some("record"), true)
            .await
            .map_err(|_| McpErrorCode::SimulationFailed)?;
        if let Some(err) = sim.error {
            tracing::warn!(error = %err, "Recording Mode simulation rejected proposal");
            return Err(McpErrorCode::SimulationFailed);
        }

        let mut env =
            parse_v1_envelope(&initial_b64).map_err(|_| McpErrorCode::SimulationFailed)?;
        let recorded_auth = if let Some(first) = sim.results.and_then(|r| r.into_iter().next()) {
            attach_recorded_auth(&mut env, first.auth)
                .map_err(|_| McpErrorCode::SimulationFailed)?
        } else {
            Vec::new()
        };

        if let Some(tx_data_b64) = sim.transaction_data {
            let data = SorobanTransactionData::from_xdr_base64(&tx_data_b64, RPC_XDR_LIMITS)
                .map_err(|_| McpErrorCode::SimulationFailed)?;
            env.tx.ext = TransactionExt::V1(data);
        }

        if let Some(min_res_str) = sim.min_resource_fee {
            if let Ok(min_res) = min_res_str.parse::<u64>() {
                let total_fee = min_res.saturating_add(100);
                env.tx.fee = u32::try_from(total_fee.min(u64::from(u32::MAX))).unwrap_or(u32::MAX);
            }
        }

        let assembled = TransactionEnvelope::Tx(env)
            .to_xdr_base64(Limits::none())
            .map_err(|_| McpErrorCode::SimulationFailed)?;

        Ok((assembled, sim.latest_ledger, recorded_auth))
    }

    /// Validates external XDR, runs Enforcing Mode simulation, sponsors fee, signs Ed25519, submits & polls.
    pub async fn sponsor_and_submit(
        &self,
        signed_client_xdr: &str,
    ) -> Result<SponsoredTxReceipt, AppError> {
        validate_sponsored_xdr(signed_client_xdr, &self.public_key_bytes)?;
        self.submit_validated_xdr_internal(signed_client_xdr, true, None)
            .await
    }

    /// Same as [`Self::sponsor_and_submit`], additionally recording the deterministic `tx_hash`
    /// onto the `SUBMITTING` approval row immediately before calling `sendTransaction` so crash
    /// recovery can distinguish pre-broadcast vs post-broadcast failures.
    pub async fn sponsor_and_submit_for_approval(
        &self,
        signed_client_xdr: &str,
        approval_id: &str,
    ) -> Result<SponsoredTxReceipt, AppError> {
        validate_sponsored_xdr(signed_client_xdr, &self.public_key_bytes)?;
        self.submit_validated_xdr_internal(signed_client_xdr, true, Some(approval_id))
            .await
    }

    /// Returns `true` if the deterministic `C...` account for `ml_dsa_pk` is already registered
    /// in local SQLite under the currently known `TurqFactory` contract ID, without issuing any
    /// outbound Soroban RPC requests.
    pub async fn is_account_locally_registered(
        &self,
        ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
    ) -> Result<bool, AppError> {
        let factory_id = if let Some(pinned_factory) = &self.config.factory_contract_id {
            Some(pinned_factory.clone())
        } else {
            self.db.get_meta("factory_contract_id").await?
        };
        let Some(factory_id) = factory_id else {
            return Ok(false);
        };
        let c_address =
            derive_smart_account_address(&factory_id, &self.network_passphrase, ml_dsa_pk)
                .map_err(|e| AppError::invalid_input(format!("failed to derive c_address: {e}")))?;
        Ok(self.db.get_wallet(&c_address).await?.is_some())
    }

    /// Performs batched deploy preflight checks (verifying `TurqFactory`, any required unpinned
    /// `TurqPulse`, and `c_address` in a single `getLedgerEntries` RPC call in steady state),
    /// falling back to locked `ensure_contracts_bootstrapped` only when bootstrap metadata is
    /// missing or stale on-chain.
    ///
    /// When `c_address` is already deployed, its authoritative 1,952-byte `DataKey::OwnerPk` is
    /// decoded directly from the same batched response (failing closed on missing, malformed, or
    /// all-zero keys) alongside the pre-RPC `pk_sync_generation` guard.
    pub async fn preflight_deploy_account(
        &self,
        ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
    ) -> Result<DeployAccountPreflight, AppError> {
        enum PulsePreflight {
            Pinned,
            Unpinned(String),
            NotRequired,
            NeedsBootstrap,
        }

        let pulse_wasm_exists = self
            .config
            .wasm_artifacts_dir
            .join("turq_pulse.wasm")
            .exists();

        let factory_candidate = if let Some(pinned_factory) = &self.config.factory_contract_id {
            Some((pinned_factory.clone(), true))
        } else {
            self.db
                .get_meta("factory_contract_id")
                .await?
                .map(|fid| (fid, false))
        };

        let pulse_preflight = if self.config.pulse_contract_id.is_some() {
            PulsePreflight::Pinned
        } else {
            match self.db.get_meta("pulse_contract_id").await? {
                Some(pid) => PulsePreflight::Unpinned(pid),
                None if !pulse_wasm_exists => PulsePreflight::NotRequired,
                None => PulsePreflight::NeedsBootstrap,
            }
        };

        if let (Some((factory_id, factory_is_pinned)), false) = (
            factory_candidate,
            matches!(pulse_preflight, PulsePreflight::NeedsBootstrap),
        ) {
            let c_address =
                derive_smart_account_address(&factory_id, &self.network_passphrase, ml_dsa_pk)
                    .map_err(|e| {
                        AppError::invalid_input(format!("failed to derive c_address: {e}"))
                    })?;
            let pk_sync_generation = self.db.pk_sync_generation(&c_address);

            let mut keys = Vec::with_capacity(3);
            keys.push(factory_id.as_str());
            if let PulsePreflight::Unpinned(ref pid) = pulse_preflight {
                keys.push(pid.as_str());
            }
            keys.push(c_address.as_str());

            let entries = self.rpc.get_contract_instance_entries(&keys).await?;

            if !entries.contains_key(&factory_id) {
                if factory_is_pinned {
                    return Err(AppError::UpstreamRpc(format!(
                        "configured TURQ_FACTORY_CONTRACT_ID ({factory_id}) is not deployed on the target Stellar RPC"
                    )));
                }
            } else {
                let pulse_ok = match &pulse_preflight {
                    PulsePreflight::Unpinned(pid) => entries.contains_key(pid),
                    PulsePreflight::Pinned | PulsePreflight::NotRequired => true,
                    PulsePreflight::NeedsBootstrap => false,
                };

                if pulse_ok {
                    let already_deployed = match entries.get(&c_address) {
                        Some(item) => {
                            let data = LedgerEntryData::from_xdr_base64(&item.xdr, Limits::none())
                                .map_err(|e| {
                                    AppError::UpstreamRpc(format!(
                                        "invalid ContractDataEntry XDR: {e}"
                                    ))
                                })?;
                            let owner_pk = extract_owner_pk_from_ledger_entry(&data)?;
                            Some(PrefetchedAccountOwnerPk {
                                owner_pk,
                                pk_sync_generation,
                            })
                        }
                        None => None,
                    };

                    return Ok(DeployAccountPreflight {
                        c_address,
                        factory_contract_id: factory_id,
                        already_deployed,
                    });
                }
            }
        }

        let (factory_id, _) = self.ensure_contracts_bootstrapped().await?;
        let c_address =
            derive_smart_account_address(&factory_id, &self.network_passphrase, ml_dsa_pk)
                .map_err(|e| AppError::invalid_input(format!("failed to derive c_address: {e}")))?;
        let pk_sync_generation = self.db.pk_sync_generation(&c_address);
        let already_deployed = self
            .rpc
            .get_account_owner_pk(&c_address)
            .await?
            .map(|owner_pk| PrefetchedAccountOwnerPk {
                owner_pk,
                pk_sync_generation,
            });

        Ok(DeployAccountPreflight {
            c_address,
            factory_contract_id: factory_id,
            already_deployed,
        })
    }

    /// Deploys a deterministic `TurqAccount` via `TurqFactory::deploy_account` and registers it in SQLite.
    #[cfg(any(test, feature = "test-utils"))]
    pub async fn deploy_turq_account(
        &self,
        ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
    ) -> Result<DeployAccountOutcome, AppError> {
        if ml_dsa_pk.iter().all(|&b| b == 0) {
            return Err(AppError::invalid_input(
                "ML-DSA-65 public key must not be all zeros",
            ));
        }

        let preflight = self.preflight_deploy_account(ml_dsa_pk).await?;

        if let Some(prefetched) = preflight.already_deployed {
            crate::auth::sync_deployed_wallet_pk_from_onchain(
                &self.db,
                &preflight.c_address,
                &prefetched.owner_pk,
                prefetched.pk_sync_generation,
            )
            .await?;
            return Ok(DeployAccountOutcome {
                c_address: preflight.c_address,
                deployed: true,
                already_deployed: true,
                tx_hash: None,
                factory_contract_id: preflight.factory_contract_id,
            });
        }

        self.deploy_resolved_account(
            ml_dsa_pk,
            preflight.c_address,
            preflight.factory_contract_id,
        )
        .await
    }

    /// Deploys an already-resolved absent `TurqAccount` without repeating the RPC existence check.
    pub(crate) async fn deploy_resolved_account(
        &self,
        ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
        c_address: String,
        factory_id: String,
    ) -> Result<DeployAccountOutcome, AppError> {
        let pk_hex = hex::encode(ml_dsa_pk);
        let pk_scval =
            ScVal::Bytes(ScBytes(ml_dsa_pk.to_vec().try_into().map_err(|_| {
                AppError::Internal("public key exceeds ScBytes limit".into())
            })?));
        let unsigned_b64 = build_invoke_contract_envelope_b64(
            &self.relayer_g_address,
            1,
            &factory_id,
            "deploy_account",
            vec![pk_scval],
            Vec::new(),
            100,
        )?;
        let receipt = self
            .submit_validated_xdr_internal(&unsigned_b64, false, None)
            .await?;
        if !self.rpc.is_contract_deployed(&c_address).await? {
            return Err(AppError::UpstreamRpc(format!(
                "deploy_account settled ({}) but smart account {c_address} is still absent on ledger",
                receipt.tx_hash
            )));
        }
        self.db.upsert_wallet(&c_address, &pk_hex).await?;

        Ok(DeployAccountOutcome {
            c_address,
            deployed: true,
            already_deployed: false,
            tx_hash: Some(receipt.tx_hash),
            factory_contract_id: factory_id,
        })
    }

    /// Funds a deployed `C...` Smart Account using Native XLM SAC `transfer` from the server's Friendbot-funded `G...` faucet.
    pub async fn fund_smart_account_faucet(
        &self,
        c_address: &str,
    ) -> Result<(SponsoredTxReceipt, StroopAmount), AppError> {
        turq_types::validate_c_address(c_address)?;
        let amount = self.config.faucet_drip_stroops;
        let from_sc = ScVal::Address(strkey_to_sc_address(&self.relayer_g_address)?);
        let to_sc = ScVal::Address(strkey_to_sc_address(c_address)?);
        let amt_sc = i128_to_scval(amount.as_i128());

        // Trusted server-only Native XLM SAC drip: Recording simulation will attach SourceAccount auth for relayer G...
        let drip_b64 = build_invoke_contract_envelope_b64(
            &self.relayer_g_address,
            1,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![from_sc, to_sc, amt_sc],
            Vec::new(),
            100,
        )?;
        let receipt = self
            .submit_validated_xdr_internal(&drip_b64, false, None)
            .await?;
        Ok((receipt, amount))
    }

    async fn upload_wasm_bytes(&self, wasm: Vec<u8>) -> Result<(), AppError> {
        let tx_b64 = build_upload_wasm_envelope_b64(&self.relayer_g_address, 1, wasm, 100)?;
        self.submit_validated_xdr_internal(&tx_b64, false, None)
            .await?;
        Ok(())
    }

    async fn create_contract(
        &self,
        salt: [u8; 32],
        wasm_hash: [u8; 32],
    ) -> Result<String, AppError> {
        let expected_id = self.derive_deployer_contract_id(salt)?;
        if self.rpc.is_contract_deployed(&expected_id).await? {
            return Ok(expected_id);
        }
        let tx_b64 = build_create_contract_envelope_b64(
            &self.relayer_g_address,
            1,
            &self.relayer_g_address,
            salt,
            wasm_hash,
            100,
        )?;
        self.submit_validated_xdr_internal(&tx_b64, false, None)
            .await?;
        Ok(expected_id)
    }

    async fn create_contract_v2(
        &self,
        salt: [u8; 32],
        wasm_hash: [u8; 32],
        constructor_args: Vec<ScVal>,
    ) -> Result<String, AppError> {
        let expected_id = self.derive_deployer_contract_id(salt)?;
        if self.rpc.is_contract_deployed(&expected_id).await? {
            return Ok(expected_id);
        }
        let tx_b64 = build_create_contract_v2_envelope_b64(
            &self.relayer_g_address,
            1,
            &self.relayer_g_address,
            salt,
            wasm_hash,
            constructor_args,
            100,
        )?;
        self.submit_validated_xdr_internal(&tx_b64, false, None)
            .await?;
        Ok(expected_id)
    }

    fn derive_deployer_contract_id(&self, salt: [u8; 32]) -> Result<String, AppError> {
        let preimage = HashIdPreimage::ContractId(HashIdPreimageContractId {
            network_id: Hash(self.network_id),
            contract_id_preimage: ContractIdPreimage::Address(ContractIdPreimageFromAddress {
                address: strkey_to_sc_address(&self.relayer_g_address)?,
                salt: Uint256(salt),
            }),
        });
        let encoded = preimage
            .to_xdr(Limits::none())
            .map_err(|e| AppError::Internal(format!("encode contract preimage: {e}")))?;
        let hash = sha256_bytes(&encoded);
        Ok(contract_strkey(hash))
    }

    fn sign_v1_envelope(
        &self,
        env: TransactionV1Envelope,
    ) -> Result<(TransactionV1Envelope, String, [u8; 32]), AppError> {
        let mut tx_env = TransactionEnvelope::Tx(env);
        let tx_hash_bytes = tx_env
            .hash(self.network_id)
            .map_err(|e| AppError::Internal(format!("compute tx hash: {e}")))?;
        let signature = self.signing_key.sign(&tx_hash_bytes);

        let hint = SignatureHint([
            self.public_key_bytes[28],
            self.public_key_bytes[29],
            self.public_key_bytes[30],
            self.public_key_bytes[31],
        ]);
        let decorated = DecoratedSignature {
            hint,
            signature: Signature(
                signature
                    .to_bytes()
                    .to_vec()
                    .try_into()
                    .map_err(|_| AppError::Internal("ed25519 signature bytes".into()))?,
            ),
        };
        if let TransactionEnvelope::Tx(ref mut v1) = tx_env {
            v1.signatures = vec![decorated]
                .try_into()
                .map_err(|_| AppError::Internal("signatures VecM".into()))?;
        }

        let signed_b64 = tx_env
            .to_xdr_base64(Limits::none())
            .map_err(|e| AppError::Internal(format!("encode signed TransactionEnvelope: {e}")))?;
        let TransactionEnvelope::Tx(returned_env) = tx_env else {
            unreachable!("just constructed TransactionEnvelope::Tx");
        };
        Ok((returned_env, signed_b64, tx_hash_bytes))
    }

    async fn submit_validated_xdr_internal(
        &self,
        input_xdr_b64: &str,
        enforce_existing_auth: bool,
        approval_id: Option<&str>,
    ) -> Result<SponsoredTxReceipt, AppError> {
        // Phase 1 (unlocked): XDR parsing, envelope normalization, simulation, recorded auth
        // attachment, SorobanTransactionData decoding, and fee-ceiling validation.
        let mut env = parse_v1_envelope(input_xdr_b64)?;
        env.tx.source_account = crate::tx_builder::g_address_to_muxed(&self.relayer_g_address)?;
        env.tx.seq_num = SequenceNumber(1);
        env.tx.memo = Memo::None;
        env.tx.cond = Preconditions::None;
        env.signatures = Vec::new()
            .try_into()
            .map_err(|_| AppError::Internal("failed to reset signatures".into()))?;

        let is_footprint_op = env.tx.operations.first().is_some_and(|op| {
            matches!(
                op.body,
                OperationBody::ExtendFootprintTtl(_) | OperationBody::RestoreFootprint(_)
            )
        });
        let auth_mode = if is_footprint_op {
            None
        } else if enforce_existing_auth {
            Some("enforce")
        } else {
            Some("record")
        };

        let tx_env = TransactionEnvelope::Tx(env);
        let prep_b64 = tx_env
            .to_xdr_base64(Limits::none())
            .map_err(|e| AppError::Internal(format!("encode tx for simulation: {e}")))?;
        let TransactionEnvelope::Tx(mut env) = tx_env else {
            unreachable!("just constructed TransactionEnvelope::Tx");
        };

        let (mut onchain_seq, sim) = if self.funded.load(Ordering::Acquire) {
            let ((seq, freshly_funded), sim_result) =
                tokio::try_join!(self.resolve_funded_sequence_unlocked(), async {
                    Ok::<_, AppError>(
                        self.rpc
                            .simulate_transaction(&prep_b64, auth_mode, !enforce_existing_auth)
                            .await,
                    )
                },)?;
            let sim = match (sim_result, freshly_funded) {
                (Ok(sim), false) => sim,
                (Ok(sim), true) if sim.error.is_none() => sim,
                (Ok(_) | Err(_), true) => {
                    tracing::info!(
                        relayer = %self.relayer_g_address,
                        "retrying simulation once after relayer account was freshly funded"
                    );
                    self.rpc
                        .simulate_transaction(&prep_b64, auth_mode, !enforce_existing_auth)
                        .await?
                }
                (Err(err), false) => return Err(err),
            };
            (seq, sim)
        } else {
            let (seq, _) = self.resolve_funded_sequence_unlocked().await?;
            let sim = self
                .rpc
                .simulate_transaction(&prep_b64, auth_mode, !enforce_existing_auth)
                .await?;
            (seq, sim)
        };

        if let Some(err) = sim.error {
            let detail = format!("Soroban Enforcing simulation failed: {err}");
            tracing::warn!(error = %err, "Soroban enforcing simulation failed");
            return Err(AppError::unprocessable_with_detail(
                "SIMULATION_FAILED",
                "This transaction could not be simulated. Check your balance and try again.",
                detail,
            ));
        }

        if !enforce_existing_auth {
            if let Some(first) = sim.results.and_then(|r| r.into_iter().next()) {
                let _ = attach_recorded_auth(&mut env, first.auth)?;
            }
        }

        if let Some(tx_data_b64) = sim.transaction_data {
            let tx_data = SorobanTransactionData::from_xdr_base64(&tx_data_b64, RPC_XDR_LIMITS)
                .map_err(|e| {
                    AppError::UpstreamRpc(format!("invalid SorobanTransactionData: {e}"))
                })?;
            env.tx.ext = TransactionExt::V1(tx_data);
        }

        let min_resource_fee: u64 = sim
            .min_resource_fee
            .as_deref()
            .unwrap_or("0")
            .parse()
            .map_err(|_| AppError::UpstreamRpc("invalid minResourceFee from RPC".into()))?;

        if min_resource_fee > self.config.max_resource_fee_stroops {
            let detail = format!(
                "transaction resource fee ({min_resource_fee} stroops) exceeds relayer ceiling ({})",
                self.config.max_resource_fee_stroops
            );
            tracing::warn!(
                min_resource_fee,
                max_resource_fee_stroops = self.config.max_resource_fee_stroops,
                "{detail}"
            );
            return Err(AppError::forbidden_with_detail(
                "RELAYER_FEE_CEILING_EXCEEDED",
                "This transaction's network fee exceeds the sponsored limit.",
                detail,
            ));
        }

        // Always stamp standard 100-stroop inclusion fee so client Recording fees cannot inflate relayer cost.
        let base_inclusion = 100_u64;
        if base_inclusion > self.config.max_inclusion_fee_stroops {
            let detail = format!(
                "inclusion fee ({base_inclusion} stroops) exceeds relayer ceiling ({})",
                self.config.max_inclusion_fee_stroops
            );
            tracing::warn!(
                base_inclusion,
                max_inclusion_fee_stroops = self.config.max_inclusion_fee_stroops,
                "{detail}"
            );
            return Err(AppError::forbidden_with_detail(
                "RELAYER_FEE_CEILING_EXCEEDED",
                "This transaction's network fee exceeds the sponsored limit.",
                detail,
            ));
        }

        // Apply ~14% resource headroom clamped safely to configured ceiling + inclusion cap.
        let padded_resource = min_resource_fee
            .saturating_add(min_resource_fee / 7)
            .min(self.config.max_resource_fee_stroops);
        let total_fee_u64 = padded_resource.saturating_add(base_inclusion);
        let total_fee = u32::try_from(total_fee_u64).map_err(|_| {
            let detail = format!("computed total fee ({total_fee_u64} stroops) exceeds u32");
            tracing::warn!(total_fee_u64, "{detail}");
            AppError::forbidden_with_detail(
                "RELAYER_FEE_CEILING_EXCEEDED",
                "This transaction's network fee exceeds the sponsored limit.",
                detail,
            )
        })?;
        env.tx.fee = total_fee;

        // Phase 2 (locked): assign next sequence number, sign with Ed25519, record approval
        // submission hash (if any), and issue a single `send_transaction` attempt. All retry
        // backoff sleeps and steady-state sequence refreshes run outside `submit_mutex` so
        // concurrent writes do not stall behind one retried submission.
        let mut seq_retries: u32 = 0;
        let mut try_again_later_retries: u32 = 0;
        let mut pending_retry: Option<RetryReason> = None;

        let tx_hash_hex = loop {
            if let Some(reason) = pending_retry.take() {
                let backoff = match reason {
                    RetryReason::SequenceOrAccount => {
                        Duration::from_millis(100 * u64::from(seq_retries))
                    }
                    RetryReason::TryAgainLater => {
                        Duration::from_millis(400 * u64::from(try_again_later_retries))
                    }
                };
                tokio::time::sleep(backoff).await;
                (onchain_seq, _) = self.resolve_funded_sequence_unlocked().await?;
            }

            let outcome = {
                let mut submit_state = self.submit_mutex.lock().await;

                let next_seq = match submit_state.last_accepted_seq {
                    Some(last) => (onchain_seq + 1).max(last + 1),
                    None => onchain_seq + 1,
                };
                env.tx.seq_num = SequenceNumber(next_seq);

                let (signed_env, signed_b64, tx_hash_bytes) = self.sign_v1_envelope(env)?;
                env = signed_env;

                let computed_tx_hash = hex::encode(tx_hash_bytes);
                if let Some(aid) = approval_id {
                    self.db
                        .record_submitting_tx_hash(aid, &computed_tx_hash)
                        .await?;
                }

                let send_res = self.rpc.send_transaction(&signed_b64).await?;
                let tx_hash_hex = send_res.hash.unwrap_or(computed_tx_hash);

                match send_res.status.as_str() {
                    "PENDING" | "DUPLICATE" => {
                        submit_state.last_accepted_seq = Some(
                            submit_state
                                .last_accepted_seq
                                .map_or(next_seq, |prev| prev.max(next_seq)),
                        );
                        SubmitOutcome::Accepted(tx_hash_hex)
                    }
                    "ERROR" => {
                        let err_xdr = send_res
                            .error_result_xdr
                            .unwrap_or_else(|| "unknown error".to_owned());
                        let is_bad_seq = is_tx_bad_seq_error(&err_xdr);
                        let is_no_account = is_tx_no_account_error(&err_xdr);
                        if is_bad_seq || is_no_account {
                            submit_state.last_accepted_seq = None;
                            if is_no_account {
                                self.funded.store(false, Ordering::Release);
                            }
                            if seq_retries + 1 < MAX_SUBMIT_ATTEMPTS {
                                seq_retries += 1;
                                tracing::warn!(
                                    attempt = seq_retries,
                                    error = %err_xdr,
                                    "sendTransaction sequence/account error; refreshing on-chain sequence and retrying"
                                );
                                SubmitOutcome::Retry(RetryReason::SequenceOrAccount)
                            } else {
                                tracing::warn!(
                                    error = %err_xdr,
                                    "Soroban RPC rejected transaction after sequence/account retries"
                                );
                                SubmitOutcome::Fail(AppError::unprocessable_with_detail(
                                    "TX_REJECTED_BY_RPC",
                                    "The Stellar network rejected this transaction. Please try again.",
                                    format!("Soroban RPC rejected transaction: {err_xdr}"),
                                ))
                            }
                        } else {
                            tracing::warn!(
                                error = %err_xdr,
                                "Soroban RPC rejected transaction"
                            );
                            SubmitOutcome::Fail(AppError::unprocessable_with_detail(
                                "TX_REJECTED_BY_RPC",
                                "The Stellar network rejected this transaction. Please try again.",
                                format!("Soroban RPC rejected transaction: {err_xdr}"),
                            ))
                        }
                    }
                    "TRY_AGAIN_LATER" => {
                        // Do not clear `last_accepted_seq`: `next_seq` was never recorded as
                        // accepted, and clearing would clobber higher sequences accepted by
                        // concurrent submissions.
                        if try_again_later_retries + 1 < MAX_TRY_AGAIN_LATER_ATTEMPTS {
                            try_again_later_retries += 1;
                            tracing::warn!(
                                attempt = try_again_later_retries,
                                max_attempts = MAX_TRY_AGAIN_LATER_ATTEMPTS,
                                "sendTransaction returned TRY_AGAIN_LATER; releasing lock, backing off, and retrying"
                            );
                            SubmitOutcome::Retry(RetryReason::TryAgainLater)
                        } else {
                            SubmitOutcome::Fail(AppError::UpstreamRpc(
                                "Soroban RPC sendTransaction remained TRY_AGAIN_LATER".to_owned(),
                            ))
                        }
                    }
                    other => SubmitOutcome::Fail(AppError::UpstreamRpc(format!(
                        "unexpected sendTransaction status '{other}'"
                    ))),
                }
            };

            match outcome {
                SubmitOutcome::Accepted(hash) => break hash,
                SubmitOutcome::Retry(reason) => {
                    pending_retry = Some(reason);
                }
                SubmitOutcome::Fail(err) => return Err(err),
            }
        };

        // Phase 3 (unlocked): poll finality concurrently outside `submit_mutex`.
        let polled = self
            .rpc
            .poll_transaction(&tx_hash_hex, Duration::from_secs(30))
            .await?;
        if polled.status == "SUCCESS" {
            Ok(SponsoredTxReceipt {
                tx_hash: tx_hash_hex,
                ledger: polled.ledger.unwrap_or(sim.latest_ledger),
                fee_stroops: total_fee,
            })
        } else {
            let detail = format!(
                "transaction {tx_hash_hex} failed on-chain ({})",
                polled
                    .result_xdr
                    .unwrap_or_else(|| "no resultXdr".to_owned())
            );
            tracing::warn!(tx_hash = %tx_hash_hex, "{detail}");
            Err(AppError::unprocessable_with_detail(
                "TX_FAILED_ONCHAIN",
                "This transaction did not go through on the Stellar network.",
                detail,
            ))
        }
    }
}

fn is_tx_bad_seq_error(err_xdr: &str) -> bool {
    if err_xdr.contains("tx_bad_seq") {
        return true;
    }
    matches!(
        TransactionResult::from_xdr_base64(err_xdr, RPC_XDR_LIMITS).map(|r| r.result),
        Ok(TransactionResultResult::TxBadSeq)
    )
}

fn is_tx_no_account_error(err_xdr: &str) -> bool {
    if err_xdr.contains("tx_no_account") {
        return true;
    }
    matches!(
        TransactionResult::from_xdr_base64(err_xdr, RPC_XDR_LIMITS).map(|r| r.result),
        Ok(TransactionResultResult::TxNoAccount)
    )
}

fn attach_recorded_auth(
    env: &mut stellar_xdr::TransactionV1Envelope,
    recorded_auth: Vec<String>,
) -> Result<Vec<SorobanAuthorizationEntry>, AppError> {
    let mut auths = Vec::with_capacity(recorded_auth.len());
    for auth_b64 in recorded_auth {
        let entry = SorobanAuthorizationEntry::from_xdr_base64(&auth_b64, RPC_XDR_LIMITS)
            .map_err(|e| AppError::UpstreamRpc(format!("invalid auth XDR from RPC: {e}")))?;
        auths.push(entry);
    }
    let decoded = auths.clone();
    let mut ops = env.tx.operations.to_vec();
    if let Some(op) = ops.first_mut() {
        if let OperationBody::InvokeHostFunction(ref mut ihf) = op.body {
            ihf.auth = auths
                .try_into()
                .map_err(|_| AppError::Internal("auth entries exceed XDR VecM".into()))?;
        }
    }
    env.tx.operations = ops
        .try_into()
        .map_err(|_| AppError::Internal("ops exceed XDR VecM".into()))?;
    Ok(decoded)
}

async fn enforce_owner_only_permissions(path: &Path) -> Result<(), AppError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .await
            .map_err(|e| {
                AppError::Internal(format!(
                    "failed to restrict permissions on relayer key {}: {e}",
                    path.display()
                ))
            })?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

async fn write_owner_only_secret_file(path: &Path, contents: &[u8]) -> Result<(), AppError> {
    let mut opts = tokio::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        opts.mode(0o600);
    }

    let mut file = opts.open(path).await.map_err(|e| {
        AppError::Internal(format!(
            "failed to create relayer key {}: {e}",
            path.display()
        ))
    })?;
    file.write_all(contents).await.map_err(|e| {
        AppError::Internal(format!(
            "failed to write relayer key {}: {e}",
            path.display()
        ))
    })?;
    file.flush().await.map_err(|e| {
        AppError::Internal(format!(
            "failed to flush relayer key {}: {e}",
            path.display()
        ))
    })?;
    drop(file);

    enforce_owner_only_permissions(path).await
}

async fn load_or_create_relayer_key(path: &Path) -> Result<Zeroizing<[u8; 32]>, AppError> {
    if tokio::fs::try_exists(path).await.unwrap_or(false) {
        enforce_owner_only_permissions(path).await?;
        let raw = Zeroizing::new(tokio::fs::read_to_string(path).await.map_err(|e| {
            AppError::Internal(format!(
                "failed to read relayer key {}: {e}",
                path.display()
            ))
        })?);
        let trimmed = raw.trim();
        if let Ok(seed) = stellar_strkey::ed25519::PrivateKey::from_string(trimmed) {
            return Ok(Zeroizing::new(seed.0));
        }
        let decoded =
            Zeroizing::new(hex::decode(trimmed).map_err(|_| {
                AppError::Internal("invalid relayer key format on disk".to_owned())
            })?);
        let arr: [u8; 32] = decoded
            .as_slice()
            .try_into()
            .map_err(|_| AppError::Internal("relayer key must be 32 bytes".to_owned()))?;
        return Ok(Zeroizing::new(arr));
    }

    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            AppError::Internal(format!("failed to create relayer key directory: {e}"))
        })?;
    }

    let mut secret = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *secret)
        .map_err(|e| AppError::Internal(format!("CSPRNG failed generating relayer key: {e}")))?;

    let hex_encoded = Zeroizing::new(hex::encode(*secret));
    write_owner_only_secret_file(path, hex_encoded.as_bytes()).await?;

    Ok(secret)
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    #[tokio::test]
    async fn creates_and_reloads_relayer_key_across_hex_and_strkey_formats() {
        let dir = TempDir::new().unwrap();
        let key_path = dir.path().join("nested").join("relayer.key");

        let generated = load_or_create_relayer_key(&key_path).await.unwrap();
        let reloaded = load_or_create_relayer_key(&key_path).await.unwrap();
        assert_eq!(*generated, *reloaded);

        // Verify loading S... StrKey seed format works too.
        let s_path = dir.path().join("relayer_s.key");
        let s_str = stellar_strkey::Unredacted(&stellar_strkey::ed25519::PrivateKey(*generated))
            .to_string();
        write_owner_only_secret_file(&s_path, s_str.as_bytes())
            .await
            .unwrap();
        let reloaded_s = load_or_create_relayer_key(&s_path).await.unwrap();
        assert_eq!(*generated, *reloaded_s);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn enforces_owner_only_0600_permissions_on_unix() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let key_path = dir.path().join("relayer.key");
        let _ = load_or_create_relayer_key(&key_path).await.unwrap();

        let mode = std::fs::metadata(&key_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "newly created key must be 0600");

        // Loosen permissions to 0644 and confirm reload tightens back to 0600.
        std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let _ = load_or_create_relayer_key(&key_path).await.unwrap();
        let tightened = std::fs::metadata(&key_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(tightened, 0o600, "reloaded key must be tightened to 0600");
    }

    #[test]
    fn detects_tx_bad_seq_and_tx_no_account_from_text_and_xdr() {
        assert!(is_tx_bad_seq_error("tx_bad_seq: expected 1002, got 1001"));
        assert!(!is_tx_bad_seq_error("tx_bad_auth"));

        let bad_seq_xdr = TransactionResult {
            fee_charged: 100,
            result: TransactionResultResult::TxBadSeq,
            ext: stellar_xdr::TransactionResultExt::V0,
        }
        .to_xdr_base64(Limits::none())
        .unwrap();
        assert!(is_tx_bad_seq_error(&bad_seq_xdr));
        assert!(!is_tx_no_account_error(&bad_seq_xdr));

        assert!(is_tx_no_account_error("tx_no_account"));
        let no_acct_xdr = TransactionResult {
            fee_charged: 0,
            result: TransactionResultResult::TxNoAccount,
            ext: stellar_xdr::TransactionResultExt::V0,
        }
        .to_xdr_base64(Limits::none())
        .unwrap();
        assert!(is_tx_no_account_error(&no_acct_xdr));
        assert!(!is_tx_bad_seq_error(&no_acct_xdr));
    }
}
