//! Shared application state and orchestration helpers for REST and MCP handlers.

use std::{sync::Arc, time::Duration};

use chrono::{DateTime, Utc};
use futures::stream::{self, StreamExt};
use serde_json::json;
use stellar_xdr::{
    ScVal, SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
    SorobanCredentials,
};
use tokio::sync::broadcast;
use turq_types::{
    validate_transfer_policy, ApprovalKind, ApprovalStatus, BalanceEntry, GetWalletOverviewOutput,
    McpErrorCode, PolicyGuardrails, ProposeActionOutput, ProposeContractCallInput,
    ProposeTransferInput, RiskFlag, StroopAmount, TransferEvaluationInput, NATIVE_XLM_SAC_TESTNET,
    STELLAR_TESTNET_CAIP2, USDC_SAC_TESTNET,
};

use crate::{
    activity::INDEXER_TIMEOUT,
    auditor::{ClassicAuditor, MAX_CONCURRENT_ISSUER_FETCHES},
    config::ServerConfig,
    dapps::is_verified_contract,
    db::{ApprovalRecord, ApprovalSseEvent, AuthenticatedToken, NewApprovalParams, TurqDb},
    error::AppError,
    rate_limit::EndpointRateLimiter,
    relayer::Relayer,
    stellar_rpc::StellarRpcClient,
    tx_builder::{
        encode_contract_call_args, i128_to_scval, sc_address_to_strkey, scval_to_i128,
        scval_to_recipient_strkey, strkey_to_sc_address,
    },
    xdr_guard::find_address_in_credentials,
};

const MAX_AUTH_INVOCATION_DEPTH: usize = 16;

/// Shared thread-safe state passed across Axum REST routes and Turq MCP sessions.
#[derive(Clone)]
pub struct AppState {
    /// Server configuration.
    pub config: ServerConfig,
    /// SQLite persistence layer and per-wallet concurrency locks.
    pub db: TurqDb,
    /// Stellar Soroban JSON-RPC & Friendbot client.
    pub rpc: StellarRpcClient,
    /// Ed25519 Testnet fee-payer relayer and SAC faucet.
    pub relayer: Arc<Relayer>,
    /// Classic `G...` quantum exposure and regulated-asset auditor.
    pub auditor: ClassicAuditor,
    /// Shared HTTP client for StellarExpert activity indexer requests.
    pub stellar_expert_http: reqwest::Client,
    /// Rate limiter for deploy and faucet endpoints.
    pub rate_limiter: Arc<EndpointRateLimiter>,
    /// Real-time SSE broadcast hub for approval events.
    pub sse_tx: broadcast::Sender<ApprovalSseEvent>,
}

impl AppState {
    /// Constructs `AppState` from validated configuration and initializes DB + Relayer.
    pub async fn initialize(config: ServerConfig) -> Result<Arc<Self>, AppError> {
        if config.trust_proxy_headers && config.trusted_proxies.is_empty() {
            tracing::warn!(
                "TURQ_TRUST_PROXY_HEADERS=true is set without TURQ_TRUSTED_PROXIES; \
                 ignoring forwarded client IP headers and falling back to direct peer IP"
            );
        }
        let db = TurqDb::connect(&config.db_path).await?;
        let rpc =
            StellarRpcClient::new(config.stellar_rpc_url.clone(), config.friendbot_url.clone())?;
        let relayer = Arc::new(Relayer::initialize(config.clone(), rpc.clone(), db.clone()).await?);
        let auditor = ClassicAuditor::new(
            config.stellar_horizon_url.clone(),
            config.network_passphrase.clone(),
            rpc.clone(),
        )?;
        let stellar_expert_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(INDEXER_TIMEOUT)
            .build()
            .map_err(|e| {
                AppError::Internal(format!(
                    "failed to initialize StellarExpert HTTP client: {e}"
                ))
            })?;
        let rate_limiter = Arc::new(EndpointRateLimiter::from_config(&config));
        let (sse_tx, _) = broadcast::channel(256);

        let state = Arc::new(Self {
            config,
            db,
            rpc,
            relayer,
            auditor,
            stellar_expert_http,
            rate_limiter,
            sse_tx,
        });
        state.recover_submitting_approvals().await?;
        Ok(state)
    }

    /// Reconciles or safely reverts any approval left in `SUBMITTING` after an unexpected restart.
    pub async fn recover_submitting_approvals(&self) -> Result<usize, AppError> {
        let stuck = self.db.list_submitting_approvals().await?;
        if stuck.is_empty() {
            return Ok(0);
        }

        let mut recovered = 0usize;
        for rec in stuck {
            // Query Soroban RPC outside wallet_lock so no lock guard is ever held across network I/O.
            let rpc_outcome = match rec.tx_hash.as_deref() {
                Some(tx_hash) => {
                    Some((tx_hash.to_owned(), self.rpc.get_transaction(tx_hash).await))
                }
                None => None,
            };

            let lock = self.db.wallet_lock(&rec.c_address).await;
            let _guard = lock.lock().await;

            // Re-read under wallet_lock in case another task already finalized it.
            let Some(current) = self.db.get_approval(&rec.approval_id).await? else {
                continue;
            };
            if current.status != ApprovalStatus::Submitting {
                continue;
            }

            if let Some((tx_hash, tx_lookup)) = rpc_outcome {
                match tx_lookup {
                    Ok(tx_res) if tx_res.status == "SUCCESS" => {
                        let updated = self
                            .db
                            .transition_approval(
                                &current.approval_id,
                                ApprovalStatus::ApprovedSettled,
                                Some(tx_hash.clone()),
                                None,
                                "system",
                            )
                            .await?;
                        self.emit_approval_event(&updated);
                        tracing::info!(
                            approval_id = %current.approval_id,
                            tx_hash = %tx_hash,
                            "startup recovery reconciled SUBMITTING approval to APPROVED_SETTLED"
                        );
                    }
                    Ok(tx_res) if tx_res.status == "FAILED" => {
                        let msg = format!(
                            "recovered failed on-chain transaction {tx_hash} ({})",
                            tx_res
                                .result_xdr
                                .unwrap_or_else(|| "no resultXdr".to_owned())
                        );
                        self.mark_recovery_failed_onchain(&current.approval_id, &tx_hash, msg)
                            .await?;
                        tracing::warn!(
                            approval_id = %current.approval_id,
                            tx_hash = %tx_hash,
                            "startup recovery reconciled SUBMITTING approval to FAILED_ONCHAIN"
                        );
                    }
                    Ok(tx_res) => {
                        // Transaction hash was persisted right before sendTransaction; never revert
                        // to PENDING_APPROVAL to avoid double-spending if the ledger later accepts it.
                        let msg = format!(
                            "submission interrupted by server restart; transaction {tx_hash} status was {}",
                            tx_res.status
                        );
                        self.mark_recovery_failed_onchain(&current.approval_id, &tx_hash, msg)
                            .await?;
                        tracing::warn!(
                            approval_id = %current.approval_id,
                            tx_hash = %tx_hash,
                            status = %tx_res.status,
                            "startup recovery marked interrupted broadcast as FAILED_ONCHAIN"
                        );
                    }
                    Err(err) => {
                        let msg = format!(
                            "submission interrupted by server restart; unable to verify transaction {tx_hash} ({err})"
                        );
                        self.mark_recovery_failed_onchain(&current.approval_id, &tx_hash, msg)
                            .await?;
                        tracing::warn!(
                            approval_id = %current.approval_id,
                            tx_hash = %tx_hash,
                            error = %err,
                            "startup recovery failed closed to FAILED_ONCHAIN after RPC error"
                        );
                    }
                }
            } else {
                // No tx_hash was recorded, so the crash occurred strictly before sendTransaction.
                let reverted = self
                    .db
                    .transition_approval(
                        &current.approval_id,
                        ApprovalStatus::PendingApproval,
                        None,
                        None,
                        "system",
                    )
                    .await?;

                self.finalize_reverted_approval(&reverted, true).await?;
                tracing::info!(
                    approval_id = %current.approval_id,
                    "startup recovery safely reverted pre-broadcast SUBMITTING approval"
                );
            }
            recovered += 1;
        }
        Ok(recovered)
    }

    /// Finalizes an approval that was just reverted from `SUBMITTING` back to `PENDING_APPROVAL`.
    ///
    /// When `check_expiration` is `true` (startup recovery), expired approvals are transitioned to
    /// `EXPIRED` and database lookup errors propagate to the caller. When `check_expiration` is
    /// `false` (best-effort HTTP pre-broadcast cleanup), lookup errors default to `false` so a
    /// failed `get_wallet` call neither skips the revocation check nor prevents emitting the
    /// reverted event.
    pub(crate) async fn finalize_reverted_approval(
        &self,
        reverted: &ApprovalRecord,
        check_expiration: bool,
    ) -> Result<(), AppError> {
        if check_expiration {
            let now = Utc::now();
            let is_expired = DateTime::parse_from_rfc3339(&reverted.expires_at)
                .is_ok_and(|exp| now >= exp.with_timezone(&Utc));
            if is_expired {
                let expired = self
                    .db
                    .transition_approval(
                        &reverted.approval_id,
                        ApprovalStatus::Expired,
                        None,
                        Some("approval request TTL elapsed".to_owned()),
                        "system",
                    )
                    .await?;
                self.emit_approval_event(&expired);
                return Ok(());
            }
        }

        let (wallet_frozen, token_revoked) = if check_expiration {
            let wallet_frozen = self
                .db
                .get_wallet(&reverted.c_address)
                .await?
                .is_some_and(|w| w.is_frozen);
            let token_revoked = self.db.is_token_revoked(&reverted.token_id).await?;
            (wallet_frozen, token_revoked)
        } else {
            let wallet_frozen = self
                .db
                .get_wallet(&reverted.c_address)
                .await
                .ok()
                .flatten()
                .is_some_and(|w| w.is_frozen);
            let token_revoked = self
                .db
                .is_token_revoked(&reverted.token_id)
                .await
                .unwrap_or(false);
            (wallet_frozen, token_revoked)
        };

        if wallet_frozen || token_revoked {
            let reason = if wallet_frozen {
                "cancelled due to emergency wallet freeze"
            } else {
                "scoped agent token was revoked by wallet owner"
            };
            let cancelled = self
                .db
                .transition_approval(
                    &reverted.approval_id,
                    ApprovalStatus::CancelledByFreeze,
                    None,
                    Some(reason.to_owned()),
                    "system",
                )
                .await?;
            self.emit_approval_event(&cancelled);
        } else {
            self.emit_approval_event(reverted);
        }

        Ok(())
    }

    async fn mark_recovery_failed_onchain(
        &self,
        approval_id: &str,
        tx_hash: &str,
        error_message: String,
    ) -> Result<(), AppError> {
        let updated = self
            .db
            .transition_approval(
                approval_id,
                ApprovalStatus::FailedOnchain,
                Some(tx_hash.to_owned()),
                Some(error_message),
                "system",
            )
            .await?;
        self.emit_approval_event(&updated);
        Ok(())
    }

    /// Emits a real-time SSE approval lifecycle event to subscribed browser tabs.
    pub fn emit_approval_event(&self, record: &crate::db::ApprovalRecord) {
        let _ = self.sse_tx.send(ApprovalSseEvent {
            c_address: record.c_address.clone(),
            approval_id: record.approval_id.clone(),
            status: record.status,
            summary: record.summary.clone(),
            tx_hash: record.tx_hash.clone(),
            risk_flags: record.risk_flags.clone(),
            timestamp: record.updated_at.clone(),
        });
    }

    /// Fetches on-chain deployment state, freeze lock, and SAC balances for `c_address`.
    pub async fn fetch_wallet_overview(
        &self,
        c_address: &str,
    ) -> Result<GetWalletOverviewOutput, AppError> {
        let (overview, _, _) = self.fetch_account_snapshot(c_address).await?;
        Ok(overview)
    }

    /// Fetches wallet overview, local wallet record, and on-chain `max_per_tx` in a single pass.
    pub(crate) async fn fetch_account_snapshot(
        &self,
        c_address: &str,
    ) -> Result<
        (
            GetWalletOverviewOutput,
            Option<crate::db::WalletRecord>,
            Option<StroopAmount>,
        ),
        AppError,
    > {
        let start_gen = self.db.pk_sync_generation(c_address);
        let (wallet_res, instance_res) = tokio::join!(
            self.db.get_wallet(c_address),
            self.rpc.inspect_contract_instance(c_address),
        );
        let mut wallet = wallet_res?;
        let instance = instance_res.unwrap_or_default();
        let deployed = instance.deployed;

        if deployed {
            if let (Some(ref mut existing), Some(onchain_pk)) = (&mut wallet, instance.owner_pk) {
                let onchain_pk_hex = hex::encode(onchain_pk);
                if !existing.ml_dsa_pk_hex.eq_ignore_ascii_case(&onchain_pk_hex) {
                    let sync_lock = self.db.pk_sync_lock(c_address).await;
                    let _sync_guard = sync_lock.lock().await;
                    if self.db.pk_sync_generation(c_address) == start_gen {
                        if let Ok(updated) =
                            self.db.update_wallet_pk(c_address, &onchain_pk_hex).await
                        {
                            *existing = updated;
                        }
                    } else if let Ok(Some(fresh)) = self.db.get_wallet(c_address).await {
                        *existing = fresh;
                    }
                }
            }
        }

        let mut is_frozen = wallet.as_ref().is_some_and(|w| w.is_frozen);
        let mut max_per_tx = None;
        let mut balances = Vec::new();
        if deployed {
            let caller = self.relayer.g_address();
            let (xlm_res, usdc_res) = if let Some(decoded_policy) = instance.policy {
                is_frozen = is_frozen || decoded_policy.is_frozen;
                max_per_tx = decoded_policy.max_per_tx;
                tokio::join!(
                    self.rpc
                        .read_sac_balance(caller, NATIVE_XLM_SAC_TESTNET, c_address),
                    self.rpc
                        .read_sac_balance(caller, USDC_SAC_TESTNET, c_address),
                )
            } else {
                let (policy_res, xlm_res, usdc_res) = tokio::join!(
                    self.rpc.read_turq_account_policy(caller, c_address),
                    self.rpc
                        .read_sac_balance(caller, NATIVE_XLM_SAC_TESTNET, c_address),
                    self.rpc
                        .read_sac_balance(caller, USDC_SAC_TESTNET, c_address),
                );
                if let Ok((chain_frozen, chain_max)) = policy_res {
                    is_frozen = is_frozen || chain_frozen;
                    max_per_tx = chain_max;
                }
                (xlm_res, usdc_res)
            };

            if let Ok(xlm_bal) = xlm_res {
                balances.push(BalanceEntry {
                    asset: "XLM".to_owned(),
                    sac_address: NATIVE_XLM_SAC_TESTNET.to_owned(),
                    amount_stroops: xlm_bal,
                    display: xlm_bal.format_units_7(),
                });
            }

            if let Ok(usdc_bal) = usdc_res {
                if usdc_bal.as_i128() > 0 {
                    balances.push(BalanceEntry {
                        asset: "USDC".to_owned(),
                        sac_address: USDC_SAC_TESTNET.to_owned(),
                        amount_stroops: usdc_bal,
                        display: usdc_bal.format_units_7(),
                    });
                }
            }
        }

        let overview = GetWalletOverviewOutput {
            c_address: c_address.to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            deployed,
            is_frozen,
            balances,
        };
        Ok((overview, wallet, max_per_tx))
    }

    /// Evaluates policy, simulates in Recording Mode, and queues a transfer approval under per-wallet lock.
    pub async fn propose_transfer_action(
        &self,
        token: &AuthenticatedToken,
        input: &ProposeTransferInput,
    ) -> Result<ProposeActionOutput, (McpErrorCode, String)> {
        let now: DateTime<Utc> = Utc::now();
        if let Err(code) = token.check_access(turq_types::TokenScope::ProposeTransfer, true, now) {
            return Err((code, code.to_string()));
        }

        if turq_types::validate_c_address(&input.asset_sac).is_err() {
            return Err((
                McpErrorCode::InvalidInput,
                "asset_sac must be a valid C... Stellar Asset Contract address".to_owned(),
            ));
        }

        if input.asset_sac == token.c_address {
            return Err((
                McpErrorCode::ContractNotAllowlisted,
                "agents cannot propose administrative calls targeting the bound Smart Account contract".to_owned(),
            ));
        }

        if !token.allowed_contracts.is_empty()
            && !token.allowed_contracts.contains(&input.asset_sac)
        {
            return Err((
                McpErrorCode::ContractNotAllowlisted,
                format_policy_rejection(McpErrorCode::ContractNotAllowlisted),
            ));
        }

        // Fast zero-lock preflight against immutable token limits/allowlists before external I/O.
        let preflight_policy = preflight_guardrails(token, now);
        validate_transfer_policy(
            &preflight_policy,
            &TransferEvaluationInput {
                recipient: input.recipient.clone(),
                amount_stroops: input.amount_stroops,
                is_known_recipient: true,
                is_regulated_asset: false,
            },
        )
        .map_err(|code| (code, format_policy_rejection(code)))?;

        let from_sc = strkey_to_sc_address(&token.c_address)
            .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;
        let to_sc = strkey_to_sc_address(&input.recipient)
            .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;
        let sc_args = vec![
            stellar_xdr::ScVal::Address(from_sc),
            stellar_xdr::ScVal::Address(to_sc),
            i128_to_scval(input.amount_stroops.as_i128()),
        ];

        let pulse_id = self.relayer.current_pulse_id().await.ok().flatten();
        let is_verified = is_verified_contract(pulse_id.as_deref(), &input.asset_sac);

        // Perform Horizon asset lookup and Soroban RPC Recording simulation OUTSIDE wallet_lock.
        let (is_regulated, sim_res) = if input.asset_sac == NATIVE_XLM_SAC_TESTNET {
            (
                false,
                self.relayer
                    .prepare_recording_proposal_with_auth(&input.asset_sac, "transfer", sc_args)
                    .await,
            )
        } else {
            tokio::join!(
                self.auditor
                    .is_sac_regulated_asset(self.relayer.g_address(), &input.asset_sac),
                self.relayer.prepare_recording_proposal_with_auth(
                    &input.asset_sac,
                    "transfer",
                    sc_args
                ),
            )
        };

        let (unsigned_xdr, _latest_ledger, recorded_auth) = sim_res.map_err(|code| {
            (
                code,
                "Stellar RPC Recording Mode simulation failed".to_owned(),
            )
        })?;

        let unit_label = if input.asset_sac == NATIVE_XLM_SAC_TESTNET {
            "XLM"
        } else if input.asset_sac == USDC_SAC_TESTNET {
            "USDC"
        } else {
            "SAC"
        };
        let summary = format!(
            "Transfer {} {} from {} to {}",
            input.amount_stroops.format_units_7(),
            unit_label,
            short_addr(&token.c_address),
            short_addr(&input.recipient)
        );
        let args_json = json!({
            "from": &token.c_address,
            "to": &input.recipient,
            "asset_sac": &input.asset_sac,
            "amount_stroops": input.amount_stroops,
            "memo": &input.memo,
        });

        // Acquire wallet_lock ONLY for the authoritative local SQLite policy check,
        // recorded auth tree inspection, and insert.
        let record = {
            let lock = self.db.wallet_lock(&token.c_address).await;
            let _wallet_guard = lock.lock().await;
            let check_now = Utc::now();

            let policy = self
                .db
                .load_policy_guardrails(&token.token_id, check_now)
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

            validate_recorded_transfer_auth_entries(
                &recorded_auth,
                &token.c_address,
                &input.asset_sac,
                &input.recipient,
                input.amount_stroops,
                &policy.allowed_contracts,
            )?;

            let mut risk_flags = self
                .db
                .evaluate_transfer_with_policy(
                    &token.c_address,
                    &policy,
                    &input.recipient,
                    input.amount_stroops,
                    is_regulated,
                )
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

            if !is_verified && !risk_flags.contains(&RiskFlag::UnverifiedContract) {
                risk_flags.push(RiskFlag::UnverifiedContract);
            }

            self.db
                .insert_approval(NewApprovalParams {
                    c_address: token.c_address.clone(),
                    token_id: token.token_id.clone(),
                    kind: ApprovalKind::Transfer,
                    asset_or_contract: input.asset_sac.clone(),
                    method: "transfer".to_owned(),
                    recipient: Some(input.recipient.clone()),
                    amount_stroops: input.amount_stroops,
                    args_json,
                    unsigned_xdr,
                    risk_flags,
                    summary,
                    ttl_secs: self.config.approval_ttl_secs,
                })
                .await
                .map_err(|_| {
                    (
                        McpErrorCode::InvalidInput,
                        "failed to persist proposal".to_owned(),
                    )
                })?
        };

        Ok(self.emit_and_format_proposal(record))
    }

    /// Evaluates policy, simulates in Recording Mode, and queues a Soroban contract-call approval.
    pub async fn propose_contract_call_action(
        &self,
        token: &AuthenticatedToken,
        input: &ProposeContractCallInput,
    ) -> Result<ProposeActionOutput, (McpErrorCode, String)> {
        let now: DateTime<Utc> = Utc::now();
        if let Err(code) =
            token.check_access(turq_types::TokenScope::ProposeContractCall, true, now)
        {
            return Err((code, code.to_string()));
        }

        if turq_types::validate_c_address(&input.contract_id).is_err() {
            return Err((
                McpErrorCode::InvalidInput,
                "contract_id must be a valid C... Soroban contract ID".to_owned(),
            ));
        }

        if input.contract_id == token.c_address {
            return Err((
                McpErrorCode::ContractNotAllowlisted,
                "agents cannot propose administrative calls targeting the bound Smart Account contract".to_owned(),
            ));
        }

        if input.method.trim().is_empty() || input.method.len() > 32 {
            return Err((
                McpErrorCode::InvalidInput,
                "method symbol must be 1..=32 ASCII characters".to_owned(),
            ));
        }

        if input.estimated_value_stroops.as_i128() < 0 {
            return Err((
                McpErrorCode::InvalidInput,
                "estimated_value_stroops must be non-negative".to_owned(),
            ));
        }

        // Preliminary non-budget allowlist check before invoking Soroban RPC simulation.
        if !token.allowed_contracts.is_empty()
            && !token.allowed_contracts.contains(&input.contract_id)
        {
            return Err((
                McpErrorCode::ContractNotAllowlisted,
                format_policy_rejection(McpErrorCode::ContractNotAllowlisted),
            ));
        }

        let encoded_args = encode_contract_call_args(&input.args)
            .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;

        // Extract top-level amount and recipient for SEP-41 value-moving methods and vault deposits.
        let top_level_amount = extract_sep41_amount(&input.method, &encoded_args)?.unwrap_or(0);
        let top_level_recipient = extract_sep41_recipient(&input.method, &encoded_args)?;
        if let Some(ref recipient) = top_level_recipient {
            if !token.allowed_recipients.is_empty() && !token.allowed_recipients.contains(recipient)
            {
                return Err((
                    McpErrorCode::RecipientNotAllowlisted,
                    format_policy_rejection(McpErrorCode::RecipientNotAllowlisted),
                ));
            }
        }
        let preliminary_value = StroopAmount(
            input
                .estimated_value_stroops
                .as_i128()
                .max(top_level_amount),
        );

        let pulse_id = self.relayer.current_pulse_id().await.ok().flatten();
        let is_verified = is_verified_contract(pulse_id.as_deref(), &input.contract_id);

        // Fast zero-lock preflight against immutable token limits/allowlists before external I/O.
        let top_level_recipients: Vec<String> = top_level_recipient.iter().cloned().collect();
        let preflight_policy = preflight_guardrails(token, now);
        let _ = TurqDb::evaluate_contract_call_with_policy(
            &preflight_policy,
            &input.contract_id,
            preliminary_value,
            is_verified,
            &top_level_recipients,
            false,
            false,
        )
        .map_err(|code| (code, format_policy_rejection(code)))?;

        let check_top_level_regulated = is_sep41_value_moving_method(&input.method)
            && input.contract_id != NATIVE_XLM_SAC_TESTNET;

        // Simulate in Recording Mode (overlapped with top-level regulated-asset lookup when
        // applicable) OUTSIDE wallet_lock before final budget evaluation so we can inspect the
        // full authorization tree (root_invocation and all nested sub_invocations).
        let (top_level_regulated, sim_res) = if check_top_level_regulated {
            tokio::join!(
                self.auditor
                    .is_sac_regulated_asset(self.relayer.g_address(), &input.contract_id),
                self.relayer.prepare_recording_proposal_with_auth(
                    &input.contract_id,
                    &input.method,
                    encoded_args,
                ),
            )
        } else {
            (
                false,
                self.relayer
                    .prepare_recording_proposal_with_auth(
                        &input.contract_id,
                        &input.method,
                        encoded_args,
                    )
                    .await,
            )
        };

        let (unsigned_xdr, _latest_ledger, recorded_auth) = sim_res.map_err(|code| {
            (
                code,
                "Stellar RPC Recording Mode simulation failed".to_owned(),
            )
        })?;

        // Preliminary recorded auth tree inspection OUTSIDE wallet_lock to fail fast on
        // disallowed nested contracts/recipients and discover non-native SEP-41 SAC contracts
        // for regulated-asset checks before acquiring wallet_lock.
        let pre_lock_inspection = inspect_recorded_auth_entries(
            &recorded_auth,
            &token.c_address,
            &token.allowed_contracts,
            &token.allowed_recipients,
        )?;

        let mut is_regulated = top_level_regulated;
        if !is_regulated {
            let mut regulated_candidates = Vec::new();
            for contract_id in &pre_lock_inspection.sep41_value_contracts {
                if contract_id == NATIVE_XLM_SAC_TESTNET {
                    continue;
                }
                if check_top_level_regulated && contract_id == &input.contract_id {
                    continue;
                }
                push_unique(&mut regulated_candidates, contract_id.clone());
            }

            if !regulated_candidates.is_empty() {
                let caller_g = self.relayer.g_address();
                let mut probe_stream = stream::iter(regulated_candidates)
                    .map(|contract_id| async move {
                        self.auditor
                            .is_sac_regulated_asset(caller_g, &contract_id)
                            .await
                    })
                    .buffer_unordered(MAX_CONCURRENT_ISSUER_FETCHES);

                while let Some(candidate_regulated) = probe_stream.next().await {
                    if candidate_regulated {
                        is_regulated = true;
                        break;
                    }
                }
            }
        }

        let summary = format!(
            "Invoke {}.{}() from {}{}",
            short_addr(&input.contract_id),
            input.method,
            short_addr(&token.c_address),
            input
                .reason
                .as_deref()
                .map(str::trim)
                .filter(|r| !r.is_empty())
                .map(|r| format!(" ({r})"))
                .unwrap_or_default()
        );

        // Acquire wallet_lock ONLY for the authoritative local SQLite policy check,
        // recorded auth tree inspection, and insert.
        let record = {
            let lock = self.db.wallet_lock(&token.c_address).await;
            let _wallet_guard = lock.lock().await;
            let check_now = Utc::now();

            let policy = self
                .db
                .load_policy_guardrails(&token.token_id, check_now)
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

            let recorded_inspection = inspect_recorded_auth_entries(
                &recorded_auth,
                &token.c_address,
                &policy.allowed_contracts,
                &policy.allowed_recipients,
            )?;

            let mut unique_recipients = Vec::new();
            if let Some(ref recipient) = top_level_recipient {
                push_unique(&mut unique_recipients, recipient.clone());
            }
            for (_, recipient) in &recorded_inspection.sep41_recipients {
                push_unique(&mut unique_recipients, recipient.clone());
            }

            let has_unknown_recipient = self
                .db
                .has_unknown_recipient(&token.c_address, &unique_recipients)
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

            let effective_value = StroopAmount(
                preliminary_value
                    .as_i128()
                    .max(recorded_inspection.total_amount),
            );

            let risk_flags = TurqDb::evaluate_contract_call_with_policy(
                &policy,
                &input.contract_id,
                effective_value,
                is_verified,
                &unique_recipients,
                has_unknown_recipient,
                is_regulated,
            )
            .map_err(|code| (code, format_policy_rejection(code)))?;

            let approval_recipient = if unique_recipients.len() == 1 {
                Some(unique_recipients[0].clone())
            } else {
                None
            };

            let args_json = json!({
                "contract_id": &input.contract_id,
                "method": &input.method,
                "args": &input.args,
                "estimated_value_stroops": effective_value,
                "reason": &input.reason,
            });

            self.db
                .insert_approval(NewApprovalParams {
                    c_address: token.c_address.clone(),
                    token_id: token.token_id.clone(),
                    kind: ApprovalKind::ContractCall,
                    asset_or_contract: input.contract_id.clone(),
                    method: input.method.clone(),
                    recipient: approval_recipient,
                    amount_stroops: effective_value,
                    args_json,
                    unsigned_xdr,
                    risk_flags,
                    summary,
                    ttl_secs: self.config.approval_ttl_secs,
                })
                .await
                .map_err(|_| {
                    (
                        McpErrorCode::InvalidInput,
                        "failed to persist proposal".to_owned(),
                    )
                })?
        };

        Ok(self.emit_and_format_proposal(record))
    }

    fn emit_and_format_proposal(&self, record: ApprovalRecord) -> ProposeActionOutput {
        self.emit_approval_event(&record);

        ProposeActionOutput {
            approval_url: self.approval_url(&record.approval_id),
            approval_id: record.approval_id,
            status: ApprovalStatus::PendingApproval,
            risk_flags: record.risk_flags,
            expires_at: record.expires_at,
            summary: record.summary,
        }
    }

    /// Formats the browser approval link for an `approval_id`.
    #[must_use]
    pub fn approval_url(&self, approval_id: &str) -> String {
        format!(
            "{}/approve/{approval_id}",
            self.config.wallet_web_url.trim_end_matches('/')
        )
    }
}

pub(crate) fn stellar_lab_tx_url(tx_hash: &str) -> String {
    format!("https://stellar.expert/explorer/testnet/tx/{tx_hash}")
}

fn preflight_guardrails(token: &AuthenticatedToken, now: DateTime<Utc>) -> PolicyGuardrails {
    PolicyGuardrails {
        is_frozen: token.wallet_is_frozen,
        is_revoked: token.revoked_at.is_some(),
        is_expired: token.is_expired_at(now),
        scopes: token.scopes.clone(),
        per_tx_limit_stroops: token.per_tx_limit_stroops,
        daily_limit_stroops: token.daily_limit_stroops,
        daily_spent_or_pending_stroops: StroopAmount::ZERO,
        allowed_recipients: token.allowed_recipients.clone(),
        allowed_contracts: token.allowed_contracts.clone(),
    }
}

pub(crate) fn short_addr(addr: &str) -> String {
    if addr.len() <= 12 {
        addr.to_owned()
    } else {
        format!("{}...{}", &addr[..5], &addr[addr.len() - 4..])
    }
}

fn push_unique(items: &mut Vec<String>, item: String) {
    if !items.contains(&item) {
        items.push(item);
    }
}

fn is_sep41_value_moving_method(method: &str) -> bool {
    matches!(
        method,
        "transfer" | "transfer_muxed" | "transfer_from" | "approve" | "burn" | "burn_from"
    )
}

fn sep41_amount_arg_index(method: &str) -> Option<usize> {
    match method {
        "transfer" | "transfer_muxed" | "approve" | "deposit" | "burn_from" => Some(2),
        "transfer_from" => Some(3),
        "burn" => Some(1),
        _ => None,
    }
}

fn sep41_recipient_arg_index(method: &str) -> Option<usize> {
    match method {
        "transfer" | "transfer_muxed" | "approve" => Some(1),
        "transfer_from" => Some(2),
        _ => None,
    }
}

fn extract_sep41_amount(
    method: &str,
    args: &[ScVal],
) -> Result<Option<i128>, (McpErrorCode, String)> {
    let Some(idx) = sep41_amount_arg_index(method) else {
        return Ok(None);
    };
    let Some(amount) = args.get(idx).and_then(scval_to_i128) else {
        return Err((
            McpErrorCode::InvalidInput,
            format!("token operation '{method}' requires an i128 amount argument at index {idx}"),
        ));
    };
    if amount < 0 {
        return Err((
            McpErrorCode::InvalidInput,
            "token operation amount must be non-negative".to_owned(),
        ));
    }
    Ok(Some(amount))
}

fn extract_sep41_recipient(
    method: &str,
    args: &[ScVal],
) -> Result<Option<String>, (McpErrorCode, String)> {
    let Some(idx) = sep41_recipient_arg_index(method) else {
        return Ok(None);
    };
    let Some(recipient) = args.get(idx).and_then(scval_to_recipient_strkey) else {
        return Err((
            McpErrorCode::InvalidInput,
            format!("token operation '{method}' requires a valid address argument at index {idx}"),
        ));
    };
    Ok(Some(recipient))
}

fn validate_recorded_transfer_auth_entries(
    entries: &[SorobanAuthorizationEntry],
    wallet_c_address: &str,
    asset_sac: &str,
    recipient: &str,
    amount_stroops: StroopAmount,
    allowed_contracts: &[String],
) -> Result<(), (McpErrorCode, String)> {
    if asset_sac == wallet_c_address {
        return Err((
            McpErrorCode::ContractNotAllowlisted,
            "agents cannot propose administrative calls targeting the bound Smart Account contract"
                .to_owned(),
        ));
    }

    if !allowed_contracts.is_empty() && !allowed_contracts.iter().any(|c| c == asset_sac) {
        return Err((
            McpErrorCode::ContractNotAllowlisted,
            format_policy_rejection(McpErrorCode::ContractNotAllowlisted),
        ));
    }

    // First run the shared authorization tree inspector so any nested self-calls or
    // non-allowlisted contracts surface as CONTRACT_NOT_ALLOWLISTED.
    let _ = inspect_recorded_auth_entries(entries, wallet_c_address, allowed_contracts, &[])?;

    if entries.len() != 1 {
        return Err((
            McpErrorCode::InvalidInput,
            format!(
                "transfer simulation must record exactly one leaf transfer authorization entry (found {})",
                entries.len()
            ),
        ));
    }

    let wallet_sc = strkey_to_sc_address(wallet_c_address)
        .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;
    let asset_sc =
        strkey_to_sc_address(asset_sac).map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;
    let recipient_sc =
        strkey_to_sc_address(recipient).map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;
    let expected_amount = i128_to_scval(amount_stroops.as_i128());

    let entry = &entries[0];
    match &entry.credentials {
        SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c)
            if c.address == wallet_sc => {}
        _ => {
            return Err((
                McpErrorCode::InvalidInput,
                "transfer simulation must authorize only the bound Smart Account via direct address credentials".to_owned(),
            ));
        }
    }

    if !entry.root_invocation.sub_invocations.is_empty() {
        return Err((
            McpErrorCode::InvalidInput,
            "transfer proposals cannot authorize nested sub-invocations".to_owned(),
        ));
    }

    let SorobanAuthorizedFunction::ContractFn(ref invoke_args) = entry.root_invocation.function
    else {
        return Err((
            McpErrorCode::InvalidInput,
            "transfer simulation must authorize a contract transfer invocation".to_owned(),
        ));
    };

    if invoke_args.contract_address != asset_sc {
        return Err((
            McpErrorCode::ContractNotAllowlisted,
            "recorded transfer authorization contract does not match requested asset_sac"
                .to_owned(),
        ));
    }

    if invoke_args.function_name.0.as_slice() != b"transfer" {
        return Err((
            McpErrorCode::InvalidInput,
            "recorded transfer authorization must invoke the 'transfer' method".to_owned(),
        ));
    }

    let args = invoke_args.args.as_slice();
    if args.len() != 3
        || args[0] != ScVal::Address(wallet_sc)
        || args[1] != ScVal::Address(recipient_sc)
        || args[2] != expected_amount
    {
        return Err((
            McpErrorCode::InvalidInput,
            "recorded transfer authorization arguments do not match requested wallet, recipient, and amount".to_owned(),
        ));
    }

    Ok(())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct RecordedAuthInspection {
    total_amount: i128,
    sep41_recipients: Vec<(String, String)>,
    sep41_value_contracts: Vec<String>,
}

fn inspect_recorded_auth_entries(
    entries: &[SorobanAuthorizationEntry],
    wallet_c_address: &str,
    allowed_contracts: &[String],
    allowed_recipients: &[String],
) -> Result<RecordedAuthInspection, (McpErrorCode, String)> {
    let wallet_sc = strkey_to_sc_address(wallet_c_address)
        .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;

    let mut result = RecordedAuthInspection::default();
    for entry in entries {
        let matched =
            find_address_in_credentials(&entry.credentials, &wallet_sc).map_err(|_| {
                (
                    McpErrorCode::InvalidInput,
                    "authorization delegate nesting exceeds maximum allowed depth".to_owned(),
                )
            })?;
        if matched.is_none() {
            continue;
        }
        let entry_total = inspect_authorized_invocation(
            &entry.root_invocation,
            wallet_c_address,
            allowed_contracts,
            allowed_recipients,
            0,
            &mut result.sep41_recipients,
            &mut result.sep41_value_contracts,
        )?;
        result.total_amount = result.total_amount.saturating_add(entry_total);
    }
    Ok(result)
}

fn inspect_authorized_invocation(
    invocation: &SorobanAuthorizedInvocation,
    wallet_c_address: &str,
    allowed_contracts: &[String],
    allowed_recipients: &[String],
    depth: usize,
    sep41_recipients: &mut Vec<(String, String)>,
    sep41_value_contracts: &mut Vec<String>,
) -> Result<i128, (McpErrorCode, String)> {
    if depth >= MAX_AUTH_INVOCATION_DEPTH {
        return Err((
            McpErrorCode::InvalidInput,
            "recorded authorization invocation tree exceeds maximum allowed depth".to_owned(),
        ));
    }

    let mut sub_total: i128 = 0;
    for sub in invocation.sub_invocations.iter() {
        let sub_amt = inspect_authorized_invocation(
            sub,
            wallet_c_address,
            allowed_contracts,
            allowed_recipients,
            depth + 1,
            sep41_recipients,
            sep41_value_contracts,
        )?;
        sub_total = sub_total.saturating_add(sub_amt);
    }

    match &invocation.function {
        SorobanAuthorizedFunction::ContractFn(invoke_args) => {
            let Some(contract_str) = sc_address_to_strkey(&invoke_args.contract_address) else {
                return Err((
                    McpErrorCode::InvalidInput,
                    "recorded authorization contains invalid contract address".to_owned(),
                ));
            };
            if contract_str == wallet_c_address {
                return Err((
                    McpErrorCode::ContractNotAllowlisted,
                    "agents cannot propose administrative calls targeting the bound Smart Account contract".to_owned(),
                ));
            }
            if !allowed_contracts.is_empty() && !allowed_contracts.contains(&contract_str) {
                return Err((
                    McpErrorCode::ContractNotAllowlisted,
                    format_policy_rejection(McpErrorCode::ContractNotAllowlisted),
                ));
            }
            let method =
                std::str::from_utf8(invoke_args.function_name.0.as_slice()).map_err(|_| {
                    (
                        McpErrorCode::InvalidInput,
                        "recorded authorization contains non-UTF-8 method symbol".to_owned(),
                    )
                })?;
            let self_amount =
                extract_sep41_amount(method, invoke_args.args.as_slice())?.unwrap_or(0);
            if let Some(recipient) = extract_sep41_recipient(method, invoke_args.args.as_slice())? {
                if !allowed_recipients.is_empty() && !allowed_recipients.contains(&recipient) {
                    return Err((
                        McpErrorCode::RecipientNotAllowlisted,
                        format_policy_rejection(McpErrorCode::RecipientNotAllowlisted),
                    ));
                }
                sep41_recipients.push((contract_str.clone(), recipient));
            }
            if is_sep41_value_moving_method(method) {
                push_unique(sep41_value_contracts, contract_str);
            }
            if method == "deposit" {
                Ok(self_amount.max(sub_total))
            } else {
                Ok(self_amount.saturating_add(sub_total))
            }
        }
        SorobanAuthorizedFunction::CreateContractHostFn(_)
        | SorobanAuthorizedFunction::CreateContractV2HostFn(_) => {
            if !allowed_contracts.is_empty() {
                return Err((
                    McpErrorCode::ContractNotAllowlisted,
                    format_policy_rejection(McpErrorCode::ContractNotAllowlisted),
                ));
            }
            Ok(sub_total)
        }
    }
}

fn format_policy_rejection(code: McpErrorCode) -> String {
    match code {
        McpErrorCode::TokenRevoked => "scoped agent token has been revoked by owner".to_owned(),
        McpErrorCode::TokenExpired => "scoped agent token has expired".to_owned(),
        McpErrorCode::WalletFrozen => "Emergency Freeze is active on this wallet".to_owned(),
        McpErrorCode::InsufficientScope => {
            "scoped agent token lacks required permission scope".to_owned()
        }
        McpErrorCode::PolicyLimitExceeded => {
            "proposal exceeds per-transaction cap or rolling 24h daily budget".to_owned()
        }
        McpErrorCode::RecipientNotAllowlisted => {
            "recipient address is not in strict allowed_recipients allowlist".to_owned()
        }
        McpErrorCode::ContractNotAllowlisted => {
            "contract address is not in strict allowed_contracts allowlist".to_owned()
        }
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use stellar_xdr::ScAddress;

    use super::*;
    use crate::{
        test_fixtures::{
            address_v2_auth_entry, contract_invocation, delegate_signature, invocation_from_args,
            sc_addr, AuthEntryBuilder,
        },
        xdr_guard::MAX_DELEGATE_DEPTH,
    };

    fn c_addr(seed: u8) -> String {
        stellar_strkey::Contract([seed; 32])
            .to_string()
            .as_str()
            .to_owned()
    }

    #[test]
    fn extract_sep41_amount_covers_all_methods_and_rejects_invalid_args() {
        let wallet = c_addr(1);
        let other = c_addr(2);

        assert_eq!(
            extract_sep41_amount(
                "transfer",
                &[sc_addr(&wallet), sc_addr(&other), i128_to_scval(100)]
            )
            .unwrap(),
            Some(100)
        );
        assert_eq!(
            extract_sep41_amount(
                "transfer_muxed",
                &[sc_addr(&wallet), sc_addr(&other), i128_to_scval(150)]
            )
            .unwrap(),
            Some(150)
        );
        assert_eq!(
            extract_sep41_amount(
                "approve",
                &[
                    sc_addr(&wallet),
                    sc_addr(&other),
                    i128_to_scval(200),
                    ScVal::U32(999)
                ]
            )
            .unwrap(),
            Some(200)
        );
        assert_eq!(
            extract_sep41_amount(
                "deposit",
                &[sc_addr(&wallet), sc_addr(&other), i128_to_scval(300)]
            )
            .unwrap(),
            Some(300)
        );
        assert_eq!(
            extract_sep41_amount(
                "transfer_from",
                &[
                    sc_addr(&other),
                    sc_addr(&wallet),
                    sc_addr(&other),
                    i128_to_scval(400)
                ]
            )
            .unwrap(),
            Some(400)
        );
        assert_eq!(
            extract_sep41_amount("burn", &[sc_addr(&wallet), i128_to_scval(500)]).unwrap(),
            Some(500)
        );
        assert_eq!(
            extract_sep41_amount(
                "burn_from",
                &[sc_addr(&other), sc_addr(&wallet), i128_to_scval(600)]
            )
            .unwrap(),
            Some(600)
        );
        assert_eq!(
            extract_sep41_amount("attest", &[sc_addr(&wallet)]).unwrap(),
            None
        );

        // Reject negative amount.
        let neg = extract_sep41_amount("burn", &[sc_addr(&wallet), i128_to_scval(-1)]);
        assert_eq!(neg.unwrap_err().0, McpErrorCode::InvalidInput);

        // Reject non-i128 amount.
        let non_i128 = extract_sep41_amount("burn", &[sc_addr(&wallet), ScVal::U64(500)]);
        assert_eq!(non_i128.unwrap_err().0, McpErrorCode::InvalidInput);

        // Reject missing amount argument.
        let missing = extract_sep41_amount("transfer_from", &[sc_addr(&other), sc_addr(&wallet)]);
        assert_eq!(missing.unwrap_err().0, McpErrorCode::InvalidInput);

        // Reject invalid transfer_muxed amount arguments (negative, non-i128, missing).
        let muxed_neg = extract_sep41_amount(
            "transfer_muxed",
            &[sc_addr(&wallet), sc_addr(&other), i128_to_scval(-1)],
        );
        assert_eq!(muxed_neg.unwrap_err().0, McpErrorCode::InvalidInput);

        let muxed_non_i128 = extract_sep41_amount(
            "transfer_muxed",
            &[sc_addr(&wallet), sc_addr(&other), ScVal::U64(150)],
        );
        assert_eq!(muxed_non_i128.unwrap_err().0, McpErrorCode::InvalidInput);

        let muxed_missing =
            extract_sep41_amount("transfer_muxed", &[sc_addr(&wallet), sc_addr(&other)]);
        assert_eq!(muxed_missing.unwrap_err().0, McpErrorCode::InvalidInput);
    }

    #[test]
    fn inspect_recorded_auth_counts_top_level_and_nested_transfer_muxed() {
        let wallet = c_addr(15);
        let other = c_addr(16);
        let router = c_addr(17);
        let token_a = c_addr(18);
        let token_b = c_addr(19);

        // Top-level transfer_muxed is counted.
        let top_level = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &token_a,
                "transfer_muxed",
                vec![sc_addr(&wallet), sc_addr(&other), i128_to_scval(12_000_000)],
                vec![],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[top_level], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            12_000_000
        );

        // Nested transfer_muxed sub-invocations under a router are summed.
        let nested_router = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &router,
                "route_muxed",
                vec![sc_addr(&wallet)],
                vec![
                    contract_invocation(
                        &token_a,
                        "transfer_muxed",
                        vec![sc_addr(&wallet), sc_addr(&other), i128_to_scval(4_000_000)],
                        vec![],
                    ),
                    contract_invocation(
                        &token_b,
                        "transfer_muxed",
                        vec![sc_addr(&wallet), sc_addr(&other), i128_to_scval(9_000_000)],
                        vec![],
                    ),
                ],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[nested_router], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            13_000_000
        );

        // Nested transfer_muxed under a deceptive deposit wrapper takes the larger child amount.
        let deceptive_deposit_muxed = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &router,
                "deposit",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&token_a),
                    i128_to_scval(1_000_000),
                ],
                vec![contract_invocation(
                    &token_a,
                    "transfer_muxed",
                    vec![
                        sc_addr(&wallet),
                        sc_addr(&router),
                        i128_to_scval(50_000_000),
                    ],
                    vec![],
                )],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[deceptive_deposit_muxed], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            50_000_000
        );

        // Saturating addition prevents i128 overflow across nested transfer_muxed sub-invocations.
        let overflow_muxed = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &router,
                "overflow_muxed_bundle",
                vec![],
                vec![
                    contract_invocation(
                        &token_a,
                        "transfer_muxed",
                        vec![sc_addr(&wallet), sc_addr(&other), i128_to_scval(i128::MAX)],
                        vec![],
                    ),
                    contract_invocation(
                        &token_b,
                        "transfer_muxed",
                        vec![sc_addr(&wallet), sc_addr(&other), i128_to_scval(10_000_000)],
                        vec![],
                    ),
                ],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[overflow_muxed], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            i128::MAX
        );
    }

    #[test]
    fn inspect_recorded_auth_sums_nested_sep41_sub_invocations_with_saturation() {
        let wallet = c_addr(10);
        let other = c_addr(11);
        let router = c_addr(12);
        let token_a = c_addr(13);
        let token_b = c_addr(14);

        let burn_sub = contract_invocation(
            &token_a,
            "burn",
            vec![sc_addr(&wallet), i128_to_scval(4_000_000)],
            vec![],
        );
        let transfer_from_sub = contract_invocation(
            &token_b,
            "transfer_from",
            vec![
                sc_addr(&router),
                sc_addr(&wallet),
                sc_addr(&other),
                i128_to_scval(7_000_000),
            ],
            vec![],
        );
        let root = contract_invocation(
            &router,
            "swap_bundle",
            vec![sc_addr(&wallet)],
            vec![burn_sub, transfer_from_sub],
        );
        let entry = address_v2_auth_entry(&wallet, root);

        // Also include an unrelated signer entry that must be ignored.
        let other_entry = address_v2_auth_entry(
            &other,
            contract_invocation(
                &token_a,
                "burn",
                vec![sc_addr(&other), i128_to_scval(999_000_000)],
                vec![],
            ),
        );

        let total = inspect_recorded_auth_entries(&[entry, other_entry], &wallet, &[], &[])
            .unwrap()
            .total_amount;
        assert_eq!(total, 11_000_000);

        // Verify saturating addition prevents i128 overflow wrap-around.
        let overflow_entry = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &router,
                "overflow_bundle",
                vec![],
                vec![
                    contract_invocation(
                        &token_a,
                        "burn",
                        vec![sc_addr(&wallet), i128_to_scval(i128::MAX)],
                        vec![],
                    ),
                    contract_invocation(
                        &token_b,
                        "burn",
                        vec![sc_addr(&wallet), i128_to_scval(10_000_000)],
                        vec![],
                    ),
                ],
            ),
        );
        let saturated = inspect_recorded_auth_entries(&[overflow_entry], &wallet, &[], &[])
            .unwrap()
            .total_amount;
        assert_eq!(saturated, i128::MAX);
    }

    #[test]
    fn inspect_recorded_auth_rejects_self_target_allowlist_violation_and_deep_trees() {
        let wallet = c_addr(20);
        let router = c_addr(21);
        let token = c_addr(22);

        // 1. Nested sub-invocation targeting the bound Smart Account itself must be rejected.
        let self_sub = contract_invocation(&wallet, "set_frozen", vec![ScVal::Bool(false)], vec![]);
        let self_entry = address_v2_auth_entry(
            &wallet,
            contract_invocation(&router, "wrapper", vec![], vec![self_sub]),
        );
        let err = inspect_recorded_auth_entries(&[self_entry], &wallet, &[], &[]).unwrap_err();
        assert_eq!(err.0, McpErrorCode::ContractNotAllowlisted);

        // 2. Nested sub-invocation targeting a contract outside allowed_contracts must be rejected.
        let token_sub = contract_invocation(
            &token,
            "burn",
            vec![sc_addr(&wallet), i128_to_scval(1_000)],
            vec![],
        );
        let allowlist_entry = address_v2_auth_entry(
            &wallet,
            contract_invocation(&router, "wrapper", vec![], vec![token_sub]),
        );
        let err = inspect_recorded_auth_entries(
            std::slice::from_ref(&allowlist_entry),
            &wallet,
            std::slice::from_ref(&router),
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::ContractNotAllowlisted);

        // Allowing both router and token succeeds and returns the nested burn amount.
        let ok = inspect_recorded_auth_entries(
            &[allowlist_entry],
            &wallet,
            &[router.clone(), token.clone()],
            &[],
        )
        .unwrap()
        .total_amount;
        assert_eq!(ok, 1_000);

        // 3. Deeply nested invocation tree (> MAX_AUTH_INVOCATION_DEPTH) must be rejected.
        let mut node = contract_invocation(&router, "leaf", vec![], vec![]);
        for _ in 0..=MAX_AUTH_INVOCATION_DEPTH {
            node = contract_invocation(&router, "wrap", vec![], vec![node]);
        }
        let deep_entry = address_v2_auth_entry(&wallet, node);
        let err = inspect_recorded_auth_entries(&[deep_entry], &wallet, &[], &[]).unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);
    }

    #[test]
    fn inspect_recorded_auth_handles_deposit_wrapper_without_double_counting_and_checks_delegates()
    {
        let wallet = c_addr(30);
        let other = c_addr(31);
        let pulse = c_addr(32);
        let token = c_addr(33);

        // Legitimate deposit(10M) with child transfer(10M) must count as 10M, not 20M.
        let legit_deposit = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &pulse,
                "deposit",
                vec![sc_addr(&wallet), sc_addr(&token), i128_to_scval(10_000_000)],
                vec![contract_invocation(
                    &token,
                    "transfer",
                    vec![sc_addr(&wallet), sc_addr(&pulse), i128_to_scval(10_000_000)],
                    vec![],
                )],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[legit_deposit], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            10_000_000
        );

        // Deceptive deposit(1M) with child transfer(50M) must count as 50M.
        let deceptive_deposit = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &pulse,
                "deposit",
                vec![sc_addr(&wallet), sc_addr(&token), i128_to_scval(1_000_000)],
                vec![contract_invocation(
                    &token,
                    "transfer",
                    vec![sc_addr(&wallet), sc_addr(&pulse), i128_to_scval(50_000_000)],
                    vec![],
                )],
            ),
        );
        assert_eq!(
            inspect_recorded_auth_entries(&[deceptive_deposit], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            50_000_000
        );

        // Delegated credential referencing wallet as delegate must also be inspected.
        let delegated_entry = AuthEntryBuilder::address_with_delegates(
            &other,
            vec![delegate_signature(&wallet, vec![])],
            contract_invocation(
                &token,
                "burn",
                vec![sc_addr(&wallet), i128_to_scval(8_000_000)],
                vec![],
            ),
        )
        .with_nonce(7)
        .build();
        assert_eq!(
            inspect_recorded_auth_entries(&[delegated_entry], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            8_000_000
        );
    }

    #[test]
    fn inspect_recorded_auth_enforces_shared_max_delegate_depth() {
        let wallet = c_addr(34);
        let other = c_addr(35);
        let token = c_addr(36);
        let burn_invocation = contract_invocation(
            &token,
            "burn",
            vec![sc_addr(&wallet), i128_to_scval(4_000_000)],
            vec![],
        );

        // Exactly MAX_DELEGATE_DEPTH levels (depths 0..=7) referencing wallet at the leaf succeeds.
        let mut allowed_delegate = delegate_signature(&wallet, vec![]);
        for _ in 1..MAX_DELEGATE_DEPTH {
            allowed_delegate = delegate_signature(&other, vec![allowed_delegate]);
        }
        let allowed_entry = AuthEntryBuilder::address_with_delegates(
            &other,
            vec![allowed_delegate],
            burn_invocation.clone(),
        )
        .build();
        assert_eq!(
            inspect_recorded_auth_entries(&[allowed_entry], &wallet, &[], &[])
                .unwrap()
                .total_amount,
            4_000_000
        );

        // MAX_DELEGATE_DEPTH + 1 levels (reaches depth 8) must be rejected even though
        // MAX_AUTH_INVOCATION_DEPTH is 16.
        let mut too_deep_delegate = delegate_signature(&wallet, vec![]);
        for _ in 0..MAX_DELEGATE_DEPTH {
            too_deep_delegate = delegate_signature(&other, vec![too_deep_delegate]);
        }
        let too_deep_entry = AuthEntryBuilder::address_with_delegates(
            &other,
            vec![too_deep_delegate],
            burn_invocation,
        )
        .build();
        let err = inspect_recorded_auth_entries(&[too_deep_entry], &wallet, &[], &[]).unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);
        assert_eq!(
            err.1,
            "authorization delegate nesting exceeds maximum allowed depth"
        );
    }

    #[test]
    fn validate_recorded_transfer_auth_enforces_strict_single_leaf_sac_transfer() {
        let wallet = c_addr(40);
        let recipient = c_addr(41);
        let custom_sac = c_addr(42);
        let other_contract = c_addr(43);
        let amount = StroopAmount(25_000_000);

        let valid_leaf = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &custom_sac,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(amount.as_i128()),
                ],
                vec![],
            ),
        );

        // 1. Valid arbitrary custom SAC leaf transfer succeeds (no hardcoded XLM/USDC list).
        validate_recorded_transfer_auth_entries(
            std::slice::from_ref(&valid_leaf),
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .expect("valid custom SAC leaf transfer must pass");

        // 2. Valid leaf transfer with explicit contract allowlist containing custom_sac succeeds.
        validate_recorded_transfer_auth_entries(
            std::slice::from_ref(&valid_leaf),
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            std::slice::from_ref(&custom_sac),
        )
        .expect("allowlisted custom SAC leaf transfer must pass");

        // 3. Rejects contract outside active allowlist.
        let err = validate_recorded_transfer_auth_entries(
            std::slice::from_ref(&valid_leaf),
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            std::slice::from_ref(&other_contract),
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::ContractNotAllowlisted);

        // 4. Rejects wallet self-target.
        let self_leaf = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &wallet,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(amount.as_i128()),
                ],
                vec![],
            ),
        );
        let err = validate_recorded_transfer_auth_entries(
            &[self_leaf],
            &wallet,
            &wallet,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::ContractNotAllowlisted);

        // 5. Rejects nested sub-invocation (benign token call).
        let nested_benign = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &custom_sac,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(amount.as_i128()),
                ],
                vec![contract_invocation(
                    &other_contract,
                    "transfer",
                    vec![
                        sc_addr(&wallet),
                        sc_addr(&recipient),
                        i128_to_scval(1_000_000),
                    ],
                    vec![],
                )],
            ),
        );
        let err = validate_recorded_transfer_auth_entries(
            &[nested_benign],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);

        // 6. Rejects nested self-call (e.g. rotate_signer) as ContractNotAllowlisted.
        let nested_self = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &custom_sac,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(amount.as_i128()),
                ],
                vec![contract_invocation(
                    &wallet,
                    "set_frozen",
                    vec![ScVal::Bool(false)],
                    vec![],
                )],
            ),
        );
        let err = validate_recorded_transfer_auth_entries(
            &[nested_self],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::ContractNotAllowlisted);

        // 7. Rejects zero auth entries or multiple auth entries.
        let err = validate_recorded_transfer_auth_entries(
            &[],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);

        let err = validate_recorded_transfer_auth_entries(
            &[valid_leaf.clone(), valid_leaf.clone()],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);

        // 8. Rejects mismatched recipient or amount.
        let wrong_amt = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &custom_sac,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(999_000_000),
                ],
                vec![],
            ),
        );
        let err = validate_recorded_transfer_auth_entries(
            &[wrong_amt],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);

        // 9. Rejects wrong method name.
        let wrong_method = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &custom_sac,
                "approve",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(amount.as_i128()),
                ],
                vec![],
            ),
        );
        let err = validate_recorded_transfer_auth_entries(
            &[wrong_method],
            &wallet,
            &custom_sac,
            &recipient,
            amount,
            &[],
        )
        .unwrap_err();
        assert_eq!(err.0, McpErrorCode::InvalidInput);
    }

    async fn spawn_mock_get_tx_rpc(
        handler: impl Fn(String) -> serde_json::Value + Send + Sync + 'static,
    ) -> (String, tokio::task::JoinHandle<()>) {
        use axum::{routing::post, Json, Router};

        let handler = Arc::new(handler);
        let app = Router::new().route(
            "/",
            post(move |Json(req): Json<serde_json::Value>| {
                let handler = Arc::clone(&handler);
                async move {
                    let hash = req["params"]["hash"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned();
                    Json(handler(hash))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock rpc");
        let addr = listener.local_addr().expect("mock rpc addr");
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve mock rpc");
        });
        (format!("http://{addr}"), task)
    }

    async fn make_recovery_test_state(rpc_url: String) -> (Arc<AppState>, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let config = ServerConfig {
            db_path: ":memory:".to_owned(),
            relayer_key_path: dir.path().join("relayer.key"),
            stellar_rpc_url: rpc_url,
            friendbot_url: None,
            ..ServerConfig::default()
        };
        let state = AppState::initialize(config)
            .await
            .expect("init test AppState");
        (state, dir)
    }

    async fn seed_submitting_approval(
        state: &AppState,
        wallet: &str,
        token_id: &str,
        tx_hash: &str,
    ) -> String {
        let rec = state
            .db
            .insert_approval(NewApprovalParams {
                c_address: wallet.to_owned(),
                token_id: token_id.to_owned(),
                kind: ApprovalKind::Transfer,
                asset_or_contract: NATIVE_XLM_SAC_TESTNET.to_owned(),
                method: "transfer".to_owned(),
                recipient: Some(c_addr(99)),
                amount_stroops: StroopAmount(10_000_000),
                args_json: json!({}),
                unsigned_xdr: "AAAA".to_owned(),
                risk_flags: Vec::new(),
                summary: "Transfer 1 XLM".to_owned(),
                ttl_secs: 600,
            })
            .await
            .expect("insert approval");
        state
            .db
            .transition_approval(
                &rec.approval_id,
                ApprovalStatus::Submitting,
                Some(tx_hash.to_owned()),
                None,
                "owner",
            )
            .await
            .expect("transition to submitting");
        rec.approval_id
    }

    #[tokio::test]
    async fn recover_submitting_approvals_handles_all_failed_onchain_branches() {
        use std::collections::HashMap;
        use turq_types::TokenScope;

        use crate::db::NewScopedTokenParams;

        let (rpc_url, rpc_task) = spawn_mock_get_tx_rpc(|hash| match hash.as_str() {
            "tx_failed_with_xdr" => json!({
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "status": "FAILED",
                    "resultXdr": "AAAA/////w=="
                }
            }),
            "tx_failed_no_xdr" => json!({
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "status": "FAILED"
                }
            }),
            "tx_not_found" => json!({
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "status": "NOT_FOUND"
                }
            }),
            "tx_rpc_err" => json!({
                "jsonrpc": "2.0",
                "id": 1,
                "error": {
                    "code": -32000,
                    "message": "rpc backend unavailable"
                }
            }),
            other => panic!("unexpected tx hash queried: {other}"),
        })
        .await;

        let (state, _dir) = make_recovery_test_state(rpc_url).await;
        let wallet = c_addr(55);
        state
            .db
            .upsert_wallet(&wallet, &"ab".repeat(turq_crypto::ML_DSA_65_PK_LEN))
            .await
            .expect("upsert wallet");
        let token = state
            .db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: wallet.clone(),
                    label: "recovery-test".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer],
                    per_tx_limit_stroops: StroopAmount(50_000_000),
                    daily_limit_stroops: StroopAmount(100_000_000),
                    allowed_recipients: Vec::new(),
                    allowed_contracts: Vec::new(),
                    ttl_seconds: 3600,
                },
                &"11".repeat(32),
            )
            .await
            .expect("create scoped token");

        let id_failed_xdr =
            seed_submitting_approval(&state, &wallet, &token.token_id, "tx_failed_with_xdr").await;
        let id_failed_no_xdr =
            seed_submitting_approval(&state, &wallet, &token.token_id, "tx_failed_no_xdr").await;
        let id_not_found =
            seed_submitting_approval(&state, &wallet, &token.token_id, "tx_not_found").await;
        let id_rpc_err =
            seed_submitting_approval(&state, &wallet, &token.token_id, "tx_rpc_err").await;

        let mut sse_rx = state.sse_tx.subscribe();
        let recovered = state
            .recover_submitting_approvals()
            .await
            .expect("recover submitting approvals");
        assert_eq!(recovered, 4);

        let mut events = HashMap::new();
        for _ in 0..4 {
            let ev = sse_rx.try_recv().expect("expected SSE event");
            events.insert(ev.approval_id.clone(), ev);
        }

        // 1a. FAILED with resultXdr
        let rec = state
            .db
            .get_approval(&id_failed_xdr)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::FailedOnchain);
        assert_eq!(rec.tx_hash.as_deref(), Some("tx_failed_with_xdr"));
        assert_eq!(
            rec.error_message.as_deref(),
            Some("recovered failed on-chain transaction tx_failed_with_xdr (AAAA/////w==)")
        );
        let ev = events.get(&id_failed_xdr).expect("sse for failed_xdr");
        assert_eq!(ev.status, ApprovalStatus::FailedOnchain);
        assert_eq!(ev.tx_hash.as_deref(), Some("tx_failed_with_xdr"));

        // 1b. FAILED without resultXdr
        let rec = state
            .db
            .get_approval(&id_failed_no_xdr)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::FailedOnchain);
        assert_eq!(rec.tx_hash.as_deref(), Some("tx_failed_no_xdr"));
        assert_eq!(
            rec.error_message.as_deref(),
            Some("recovered failed on-chain transaction tx_failed_no_xdr (no resultXdr)")
        );
        let ev = events
            .get(&id_failed_no_xdr)
            .expect("sse for failed_no_xdr");
        assert_eq!(ev.status, ApprovalStatus::FailedOnchain);
        assert_eq!(ev.tx_hash.as_deref(), Some("tx_failed_no_xdr"));

        // 2. Non-terminal status (NOT_FOUND)
        let rec = state.db.get_approval(&id_not_found).await.unwrap().unwrap();
        assert_eq!(rec.status, ApprovalStatus::FailedOnchain);
        assert_eq!(rec.tx_hash.as_deref(), Some("tx_not_found"));
        assert_eq!(
            rec.error_message.as_deref(),
            Some("submission interrupted by server restart; transaction tx_not_found status was NOT_FOUND")
        );
        let ev = events.get(&id_not_found).expect("sse for not_found");
        assert_eq!(ev.status, ApprovalStatus::FailedOnchain);
        assert_eq!(ev.tx_hash.as_deref(), Some("tx_not_found"));

        // 3. RPC error
        let rec = state.db.get_approval(&id_rpc_err).await.unwrap().unwrap();
        assert_eq!(rec.status, ApprovalStatus::FailedOnchain);
        assert_eq!(rec.tx_hash.as_deref(), Some("tx_rpc_err"));
        let err_msg = rec.error_message.as_deref().expect("rpc error message");
        assert!(
            err_msg.starts_with(
                "submission interrupted by server restart; unable to verify transaction tx_rpc_err ("
            ),
            "unexpected error_message: {err_msg}"
        );
        assert!(
            err_msg.contains("rpc backend unavailable"),
            "unexpected error_message: {err_msg}"
        );
        let ev = events.get(&id_rpc_err).expect("sse for rpc_err");
        assert_eq!(ev.status, ApprovalStatus::FailedOnchain);
        assert_eq!(ev.tx_hash.as_deref(), Some("tx_rpc_err"));

        rpc_task.abort();
    }

    fn g_addr(seed: u8) -> String {
        stellar_strkey::ed25519::PublicKey([seed; 32])
            .to_string()
            .as_str()
            .to_owned()
    }

    #[test]
    fn extract_sep41_recipient_covers_all_methods_muxed_and_invalid_args() {
        use stellar_xdr::{
            ClaimableBalanceId, ContractId, Hash, MuxedContract, MuxedEd25519Account, PoolId,
            Uint256,
        };

        let wallet = c_addr(60);
        let recip_g = g_addr(61);
        let recip_c = c_addr(62);
        let spender = c_addr(63);

        // transfer: index 1 (G... and C...)
        assert_eq!(
            extract_sep41_recipient(
                "transfer",
                &[sc_addr(&wallet), sc_addr(&recip_g), i128_to_scval(100)]
            )
            .unwrap(),
            Some(recip_g.clone())
        );
        assert_eq!(
            extract_sep41_recipient(
                "transfer",
                &[sc_addr(&wallet), sc_addr(&recip_c), i128_to_scval(100)]
            )
            .unwrap(),
            Some(recip_c.clone())
        );

        // transfer_muxed: index 1, normalizes MuxedAccount -> G... and MuxedContract -> C...
        let muxed_g = ScVal::Address(ScAddress::MuxedAccount(MuxedEd25519Account {
            id: 42,
            ed25519: Uint256([61; 32]),
        }));
        assert_eq!(
            extract_sep41_recipient(
                "transfer_muxed",
                &[sc_addr(&wallet), muxed_g, i128_to_scval(150)]
            )
            .unwrap(),
            Some(recip_g.clone())
        );
        let muxed_c = ScVal::Address(ScAddress::MuxedContract(MuxedContract {
            id: 99,
            contract_id: ContractId(Hash([62; 32])),
        }));
        assert_eq!(
            extract_sep41_recipient(
                "transfer_muxed",
                &[sc_addr(&wallet), muxed_c, i128_to_scval(150)]
            )
            .unwrap(),
            Some(recip_c.clone())
        );

        // approve: index 1 (spender)
        assert_eq!(
            extract_sep41_recipient(
                "approve",
                &[
                    sc_addr(&wallet),
                    sc_addr(&spender),
                    i128_to_scval(200),
                    ScVal::U32(999)
                ]
            )
            .unwrap(),
            Some(spender.clone())
        );

        // transfer_from: index 2 (to)
        assert_eq!(
            extract_sep41_recipient(
                "transfer_from",
                &[
                    sc_addr(&spender),
                    sc_addr(&wallet),
                    sc_addr(&recip_g),
                    i128_to_scval(300)
                ]
            )
            .unwrap(),
            Some(recip_g.clone())
        );

        // Non-recipient methods return Ok(None).
        for method in ["burn", "burn_from", "deposit", "attest"] {
            assert_eq!(
                extract_sep41_recipient(method, &[sc_addr(&wallet)]).unwrap(),
                None
            );
        }

        // Fail closed on missing or non-address recipient argument.
        assert_eq!(
            extract_sep41_recipient("transfer", &[sc_addr(&wallet)])
                .unwrap_err()
                .0,
            McpErrorCode::InvalidInput
        );
        assert_eq!(
            extract_sep41_recipient(
                "transfer",
                &[sc_addr(&wallet), ScVal::U64(1), i128_to_scval(10)]
            )
            .unwrap_err()
            .0,
            McpErrorCode::InvalidInput
        );
        assert_eq!(
            extract_sep41_recipient("transfer_from", &[sc_addr(&spender), sc_addr(&wallet)])
                .unwrap_err()
                .0,
            McpErrorCode::InvalidInput
        );

        // Fail closed on unsupported ScAddress variants (ClaimableBalance, LiquidityPool).
        let cb = ScVal::Address(ScAddress::ClaimableBalance(
            ClaimableBalanceId::ClaimableBalanceIdTypeV0(Hash([7; 32])),
        ));
        assert_eq!(
            extract_sep41_recipient("transfer", &[sc_addr(&wallet), cb, i128_to_scval(10)])
                .unwrap_err()
                .0,
            McpErrorCode::InvalidInput
        );
        let lp = ScVal::Address(ScAddress::LiquidityPool(PoolId(Hash([8; 32]))));
        assert_eq!(
            extract_sep41_recipient("approve", &[sc_addr(&wallet), lp, i128_to_scval(10)])
                .unwrap_err()
                .0,
            McpErrorCode::InvalidInput
        );
    }

    #[test]
    fn inspect_recorded_auth_enforces_allowed_recipients_on_top_level_and_nested_sep41() {
        use stellar_xdr::{MuxedEd25519Account, Uint256};

        let wallet = c_addr(70);
        let router = c_addr(71);
        let token = c_addr(72);
        let allowed_g = g_addr(73);
        let disallowed_g = g_addr(74);
        let allowlist = vec![allowed_g.clone()];

        let muxed_disallowed = ScVal::Address(ScAddress::MuxedAccount(MuxedEd25519Account {
            id: 7,
            ed25519: Uint256([74; 32]),
        }));
        let muxed_allowed = ScVal::Address(ScAddress::MuxedAccount(MuxedEd25519Account {
            id: 7,
            ed25519: Uint256([73; 32]),
        }));

        // 1. Top-level transfer, transfer_muxed (muxed), transfer_from, and approve to disallowed
        //    recipient/spender must be rejected with RecipientNotAllowlisted.
        for (method, args) in [
            (
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(1_000),
                ],
            ),
            (
                "transfer_muxed",
                vec![
                    sc_addr(&wallet),
                    muxed_disallowed.clone(),
                    i128_to_scval(1_000),
                ],
            ),
            (
                "transfer_from",
                vec![
                    sc_addr(&router),
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(1_000),
                ],
            ),
            (
                "approve",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(1_000),
                    ScVal::U32(500),
                ],
            ),
        ] {
            let entry =
                address_v2_auth_entry(&wallet, contract_invocation(&token, method, args, vec![]));
            let err =
                inspect_recorded_auth_entries(&[entry], &wallet, &[], &allowlist).unwrap_err();
            assert_eq!(
                err.0,
                McpErrorCode::RecipientNotAllowlisted,
                "top-level {method} must reject disallowed recipient"
            );
        }

        // 2. Nested SEP-41 sub-invocations under a router must also enforce allowed_recipients.
        for (method, args) in [
            (
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(2_000),
                ],
            ),
            (
                "transfer_muxed",
                vec![sc_addr(&wallet), muxed_disallowed, i128_to_scval(2_000)],
            ),
            (
                "transfer_from",
                vec![
                    sc_addr(&router),
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(2_000),
                ],
            ),
            (
                "approve",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&disallowed_g),
                    i128_to_scval(2_000),
                    ScVal::U32(500),
                ],
            ),
        ] {
            let entry = address_v2_auth_entry(
                &wallet,
                contract_invocation(
                    &router,
                    "route",
                    vec![sc_addr(&wallet)],
                    vec![contract_invocation(&token, method, args, vec![])],
                ),
            );
            let err =
                inspect_recorded_auth_entries(&[entry], &wallet, &[], &allowlist).unwrap_err();
            assert_eq!(
                err.0,
                McpErrorCode::RecipientNotAllowlisted,
                "nested {method} must reject disallowed recipient"
            );
        }

        // 3. Nested allowlisted muxed transfer succeeds and records normalized G... recipient.
        let allowed_entry = address_v2_auth_entry(
            &wallet,
            contract_invocation(
                &router,
                "route",
                vec![sc_addr(&wallet)],
                vec![contract_invocation(
                    &token,
                    "transfer_muxed",
                    vec![sc_addr(&wallet), muxed_allowed, i128_to_scval(5_000)],
                    vec![],
                )],
            ),
        );
        let inspected =
            inspect_recorded_auth_entries(&[allowed_entry], &wallet, &[], &allowlist).unwrap();
        assert_eq!(inspected.total_amount, 5_000);
        assert_eq!(
            inspected.sep41_recipients,
            vec![(token.clone(), allowed_g.clone())]
        );
        assert_eq!(inspected.sep41_value_contracts, vec![token]);

        // 4. Non-SEP-41 contract call without nested SEP-41 calls succeeds with non-empty allowlist.
        let non_sep41 = address_v2_auth_entry(
            &wallet,
            contract_invocation(&router, "attest", vec![sc_addr(&wallet)], vec![]),
        );
        let non_sep41_res =
            inspect_recorded_auth_entries(&[non_sep41], &wallet, &[], &allowlist).unwrap();
        assert_eq!(non_sep41_res.total_amount, 0);
        assert!(non_sep41_res.sep41_recipients.is_empty());
        assert!(non_sep41_res.sep41_value_contracts.is_empty());
    }

    #[tokio::test]
    async fn propose_contract_call_enforces_recipient_allowlist_and_risk_flags() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        use axum::{
            extract::Path,
            routing::{get, post},
            Json, Router,
        };
        use stellar_xdr::{
            AccountEntry, AccountEntryExt, HostFunction, LedgerEntryData, Limits,
            MuxedEd25519Account, OperationBody, ReadXdr, SequenceNumber, SorobanTransactionData,
            Thresholds, TransactionEnvelope, Uint256, WriteXdr,
        };
        use turq_types::{ContractCallArg, TokenScope};

        use crate::db::NewScopedTokenParams;

        let wallet = c_addr(80);
        let router_c = c_addr(81);
        let regulated_sac = c_addr(82);
        let regulated_issuer_g = g_addr(83);
        let allowed_g = g_addr(84);
        let allowed_c = c_addr(85);
        let disallowed_g = g_addr(86);

        let wallet_for_rpc = wallet.clone();
        let router_for_rpc = router_c.clone();
        let regulated_sac_for_rpc = regulated_sac.clone();
        let regulated_issuer_for_rpc = regulated_issuer_g.clone();
        let allowed_g_for_rpc = allowed_g.clone();
        let allowed_c_for_rpc = allowed_c.clone();
        let disallowed_g_for_rpc = disallowed_g.clone();
        let sim_calls = Arc::new(AtomicUsize::new(0));
        let sim_calls_for_rpc = Arc::clone(&sim_calls);

        // Mock Soroban RPC supporting getLatestLedger, getLedgerEntries (relayer account),
        // and simulateTransaction (Recording Mode + SAC admin() lookup).
        let rpc_app = Router::new().route(
            "/",
            post(move |Json(req): Json<serde_json::Value>| {
                let wallet = wallet_for_rpc.clone();
                let router_c = router_for_rpc.clone();
                let regulated_sac = regulated_sac_for_rpc.clone();
                let regulated_issuer_g = regulated_issuer_for_rpc.clone();
                let allowed_g = allowed_g_for_rpc.clone();
                let allowed_c = allowed_c_for_rpc.clone();
                let disallowed_g = disallowed_g_for_rpc.clone();
                let sim_calls = Arc::clone(&sim_calls_for_rpc);
                async move {
                    let id = req["id"].clone();
                    let method = req["method"].as_str().unwrap_or_default();
                    match method {
                        "getLatestLedger" => Json(json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "sequence": 1000 }
                        })),
                        "getLedgerEntries" => {
                            let key_b64 = req["params"]["keys"][0].as_str().unwrap_or_default();
                            let key = stellar_xdr::LedgerKey::from_xdr_base64(
                                key_b64,
                                Limits::none(),
                            )
                            .expect("ledger key");
                            let stellar_xdr::LedgerKey::Account(acct_key) = key else {
                                return Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": { "entries": [], "latestLedger": 1000 }
                                }));
                            };
                            let entry = LedgerEntryData::Account(AccountEntry {
                                account_id: acct_key.account_id,
                                balance: 100_000_000_000,
                                seq_num: SequenceNumber(10),
                                num_sub_entries: 0,
                                inflation_dest: None,
                                flags: 0,
                                home_domain: Default::default(),
                                thresholds: Thresholds([1, 0, 0, 0]),
                                signers: Default::default(),
                                ext: AccountEntryExt::V0,
                            });
                            Json(json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "entries": [{
                                        "key": key_b64,
                                        "xdr": entry.to_xdr_base64(Limits::none()).unwrap(),
                                        "lastModifiedLedgerSeq": 999
                                    }],
                                    "latestLedger": 1000
                                }
                            }))
                        }
                        "simulateTransaction" => {
                            sim_calls.fetch_add(1, Ordering::SeqCst);
                            let tx_b64 = req["params"]["transaction"].as_str().unwrap();
                            let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
                                .expect("tx env");
                            let TransactionEnvelope::Tx(v1) = env else {
                                panic!("expected v1 tx");
                            };
                            let OperationBody::InvokeHostFunction(ref ihf) =
                                v1.tx.operations[0].body
                            else {
                                panic!("expected InvokeHostFunction");
                            };
                            let HostFunction::InvokeContract(ref invoke) = ihf.host_function else {
                                panic!("expected InvokeContract");
                            };
                            let contract = sc_address_to_strkey(&invoke.contract_address).unwrap();
                            let fn_name =
                                std::str::from_utf8(invoke.function_name.0.as_slice()).unwrap();

                            // SAC admin() query from ClassicAuditor::is_sac_regulated_asset
                            if fn_name == "admin" {
                                let res_xdr = if contract == regulated_sac {
                                    sc_addr(&regulated_issuer_g)
                                        .to_xdr_base64(Limits::none())
                                        .unwrap()
                                } else {
                                    ScVal::Void.to_xdr_base64(Limits::none()).unwrap()
                                };
                                return Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "results": [{ "xdr": res_xdr, "auth": [] }],
                                        "transactionData": SorobanTransactionData::default().to_xdr_base64(Limits::none()).unwrap(),
                                        "minResourceFee": "1000",
                                        "latestLedger": 1000
                                    }
                                }));
                            }

                            let auth_entries: Vec<SorobanAuthorizationEntry> = match fn_name {
                                "route_disallowed_transfer" => vec![address_v2_auth_entry(
                                    &wallet,
                                    contract_invocation(
                                        &router_c,
                                        "route_disallowed_transfer",
                                        vec![sc_addr(&wallet)],
                                        vec![contract_invocation(
                                            NATIVE_XLM_SAC_TESTNET,
                                            "transfer",
                                            vec![
                                                sc_addr(&wallet),
                                                sc_addr(&disallowed_g),
                                                i128_to_scval(1_000_000),
                                            ],
                                            vec![],
                                        )],
                                    ),
                                )],
                                "route_disallowed_muxed" => vec![address_v2_auth_entry(
                                    &wallet,
                                    contract_invocation(
                                        &router_c,
                                        "route_disallowed_muxed",
                                        vec![sc_addr(&wallet)],
                                        vec![contract_invocation(
                                            NATIVE_XLM_SAC_TESTNET,
                                            "transfer_muxed",
                                            vec![
                                                sc_addr(&wallet),
                                                ScVal::Address(ScAddress::MuxedAccount(
                                                    MuxedEd25519Account {
                                                        id: 9,
                                                        ed25519: Uint256([86; 32]),
                                                    },
                                                )),
                                                i128_to_scval(1_000_000),
                                            ],
                                            vec![],
                                        )],
                                    ),
                                )],
                                "route_two_allowed" => vec![address_v2_auth_entry(
                                    &wallet,
                                    contract_invocation(
                                        &router_c,
                                        "route_two_allowed",
                                        vec![sc_addr(&wallet)],
                                        vec![
                                            contract_invocation(
                                                NATIVE_XLM_SAC_TESTNET,
                                                "transfer",
                                                vec![
                                                    sc_addr(&wallet),
                                                    sc_addr(&allowed_g),
                                                    i128_to_scval(1_000_000),
                                                ],
                                                vec![],
                                            ),
                                            contract_invocation(
                                                NATIVE_XLM_SAC_TESTNET,
                                                "transfer",
                                                vec![
                                                    sc_addr(&wallet),
                                                    sc_addr(&allowed_c),
                                                    i128_to_scval(1_000_000),
                                                ],
                                                vec![],
                                            ),
                                        ],
                                    ),
                                )],
                                _ => vec![address_v2_auth_entry(
                                    &wallet,
                                    invocation_from_args(invoke.clone(), vec![]),
                                )],
                            };

                            let auth_b64: Vec<String> = auth_entries
                                .iter()
                                .map(|e| e.to_xdr_base64(Limits::none()).unwrap())
                                .collect();
                            Json(json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "results": [{
                                        "xdr": ScVal::Void.to_xdr_base64(Limits::none()).unwrap(),
                                        "auth": auth_b64
                                    }],
                                    "transactionData": SorobanTransactionData::default().to_xdr_base64(Limits::none()).unwrap(),
                                    "minResourceFee": "1000",
                                    "latestLedger": 1000
                                }
                            }))
                        }
                        other => panic!("unexpected RPC method: {other}"),
                    }
                }
            }),
        );
        let rpc_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock rpc");
        let rpc_addr = rpc_listener.local_addr().unwrap();
        let rpc_task = tokio::spawn(async move {
            axum::serve(rpc_listener, rpc_app).await.unwrap();
        });

        // Mock Horizon server returning regulated issuer flags for `regulated_issuer_g`.
        let regulated_issuer_for_horizon = regulated_issuer_g.clone();
        let horizon_app = Router::new().route(
            "/accounts/{id}",
            get(move |Path(acct): Path<String>| {
                let regulated_issuer = regulated_issuer_for_horizon.clone();
                async move {
                    let flags = if acct == regulated_issuer {
                        json!({
                            "auth_required": false,
                            "auth_revocable": true,
                            "auth_immutable": false,
                            "auth_clawback_enabled": false
                        })
                    } else {
                        json!({})
                    };
                    Json(json!({
                        "subentry_count": 0,
                        "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                        "flags": flags,
                        "signers": [],
                        "balances": []
                    }))
                }
            }),
        );
        let horizon_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock horizon");
        let horizon_addr = horizon_listener.local_addr().unwrap();
        let horizon_task = tokio::spawn(async move {
            axum::serve(horizon_listener, horizon_app).await.unwrap();
        });

        let dir = tempfile::tempdir().expect("tempdir");
        let config = ServerConfig {
            db_path: ":memory:".to_owned(),
            relayer_key_path: dir.path().join("relayer.key"),
            stellar_rpc_url: format!("http://{rpc_addr}"),
            stellar_horizon_url: format!("http://{horizon_addr}"),
            friendbot_url: None,
            ..ServerConfig::default()
        };
        let state = AppState::initialize(config).await.expect("init state");
        state
            .db
            .upsert_wallet(&wallet, &"cd".repeat(turq_crypto::ML_DSA_65_PK_LEN))
            .await
            .expect("upsert wallet");

        let raw_token = "turq_tok_sep41_recipient_allowlist_test_token_0001";
        let token_hash = hex::encode(turq_crypto::hash_scoped_token(raw_token));
        let _summary = state
            .db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: wallet.clone(),
                    label: "sep41-allowlist-test".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer, TokenScope::ProposeContractCall],
                    per_tx_limit_stroops: StroopAmount(100_000_000),
                    daily_limit_stroops: StroopAmount(500_000_000),
                    allowed_recipients: vec![allowed_g.clone(), allowed_c.clone()],
                    allowed_contracts: Vec::new(),
                    ttl_seconds: 3600,
                },
                &token_hash,
            )
            .await
            .expect("create token");
        let auth_token = state
            .db
            .authenticate_bearer_token(raw_token)
            .await
            .expect("authenticate bearer token");

        // 1. Baseline: propose_transfer_action rejects disallowed_g with RECIPIENT_NOT_ALLOWLISTED.
        let transfer_err = state
            .propose_transfer_action(
                &auth_token,
                &ProposeTransferInput {
                    recipient: disallowed_g.clone(),
                    asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                    amount_stroops: StroopAmount(10_000_000),
                    memo: None,
                },
            )
            .await
            .unwrap_err();
        assert_eq!(transfer_err.0, McpErrorCode::RecipientNotAllowlisted);

        // 2. Top-level SEP-41 contract calls (transfer, transfer_muxed, transfer_from, approve)
        //    to disallowed_g must all be rejected BEFORE Soroban RPC simulation.
        let calls_before = sim_calls.load(Ordering::SeqCst);
        let disallowed_cases: Vec<(&str, Vec<ContractCallArg>)> = vec![
            (
                "transfer",
                vec![
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&disallowed_g),
                    },
                    ContractCallArg {
                        arg_type: "i128".to_owned(),
                        value: json!("10000000"),
                    },
                ],
            ),
            (
                "transfer_muxed",
                vec![
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&disallowed_g),
                    },
                    ContractCallArg {
                        arg_type: "i128".to_owned(),
                        value: json!("10000000"),
                    },
                ],
            ),
            (
                "transfer_from",
                vec![
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&router_c),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&disallowed_g),
                    },
                    ContractCallArg {
                        arg_type: "i128".to_owned(),
                        value: json!("10000000"),
                    },
                ],
            ),
            (
                "approve",
                vec![
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&disallowed_g),
                    },
                    ContractCallArg {
                        arg_type: "i128".to_owned(),
                        value: json!("10000000"),
                    },
                    ContractCallArg {
                        arg_type: "u32".to_owned(),
                        value: json!(5000),
                    },
                ],
            ),
        ];
        for (method, args) in disallowed_cases {
            let err = state
                .propose_contract_call_action(
                    &auth_token,
                    &ProposeContractCallInput {
                        contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
                        method: method.to_owned(),
                        args,
                        estimated_value_stroops: StroopAmount(10_000_000),
                        reason: None,
                    },
                )
                .await
                .unwrap_err();
            assert_eq!(
                err.0,
                McpErrorCode::RecipientNotAllowlisted,
                "top-level {method} must reject disallowed recipient"
            );
        }
        assert_eq!(
            sim_calls.load(Ordering::SeqCst),
            calls_before,
            "preflight allowlist rejection must happen before RPC simulation"
        );

        // 3. Nested SEP-41 transfer and muxed transfer to disallowed_g under a router must be rejected.
        for route_method in ["route_disallowed_transfer", "route_disallowed_muxed"] {
            let err = state
                .propose_contract_call_action(
                    &auth_token,
                    &ProposeContractCallInput {
                        contract_id: router_c.clone(),
                        method: route_method.to_owned(),
                        args: vec![ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(&wallet),
                        }],
                        estimated_value_stroops: StroopAmount::ZERO,
                        reason: None,
                    },
                )
                .await
                .unwrap_err();
            assert_eq!(
                err.0,
                McpErrorCode::RecipientNotAllowlisted,
                "nested {route_method} must reject disallowed recipient"
            );
        }

        // 4. Non-SEP-41 contract method (`attest`) succeeds even with non-empty allowed_recipients.
        let attest_out = state
            .propose_contract_call_action(
                &auth_token,
                &ProposeContractCallInput {
                    contract_id: router_c.clone(),
                    method: "attest".to_owned(),
                    args: vec![ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    }],
                    estimated_value_stroops: StroopAmount::ZERO,
                    reason: None,
                },
            )
            .await
            .expect("non-SEP-41 attest must be allowed");
        assert!(!attest_out.risk_flags.contains(&RiskFlag::NewRecipient));
        assert!(!attest_out
            .risk_flags
            .contains(&RiskFlag::RegulatedAssetFlag));
        let attest_rec = state
            .db
            .get_approval(&attest_out.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(attest_rec.recipient, None);

        // 5. Allowlisted top-level XLM SAC transfer emits NEW_RECIPIENT and populates recipient.
        let first_ok = state
            .propose_contract_call_action(
                &auth_token,
                &ProposeContractCallInput {
                    contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
                    method: "transfer".to_owned(),
                    args: vec![
                        ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(&wallet),
                        },
                        ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(&allowed_g),
                        },
                        ContractCallArg {
                            arg_type: "i128".to_owned(),
                            value: json!("10000000"),
                        },
                    ],
                    estimated_value_stroops: StroopAmount(10_000_000),
                    reason: None,
                },
            )
            .await
            .expect("allowlisted transfer must succeed");
        assert!(first_ok.risk_flags.contains(&RiskFlag::NewRecipient));
        assert!(!first_ok.risk_flags.contains(&RiskFlag::RegulatedAssetFlag));
        let first_rec = state
            .db
            .get_approval(&first_ok.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(first_rec.recipient.as_deref(), Some(allowed_g.as_str()));

        // Settle the first approval so `allowed_g` becomes a known recipient.
        state
            .db
            .transition_approval(
                &first_ok.approval_id,
                ApprovalStatus::ApprovedSettled,
                Some("tx_settled_1".to_owned()),
                None,
                "owner",
            )
            .await
            .expect("settle first approval");

        // 6. Second transfer to now-known `allowed_g` on a regulated non-native SAC:
        //    no NEW_RECIPIENT, but emits REGULATED_ASSET_FLAG.
        let regulated_out = state
            .propose_contract_call_action(
                &auth_token,
                &ProposeContractCallInput {
                    contract_id: regulated_sac.clone(),
                    method: "transfer".to_owned(),
                    args: vec![
                        ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(&wallet),
                        },
                        ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(&allowed_g),
                        },
                        ContractCallArg {
                            arg_type: "i128".to_owned(),
                            value: json!("10000000"),
                        },
                    ],
                    estimated_value_stroops: StroopAmount(10_000_000),
                    reason: None,
                },
            )
            .await
            .expect("regulated SAC transfer to known allowlisted recipient must succeed");
        assert!(!regulated_out.risk_flags.contains(&RiskFlag::NewRecipient));
        assert!(regulated_out
            .risk_flags
            .contains(&RiskFlag::RegulatedAssetFlag));
        let regulated_rec = state
            .db
            .get_approval(&regulated_out.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(regulated_rec.recipient.as_deref(), Some(allowed_g.as_str()));

        // 7. Router with two distinct allowlisted nested recipients (one known, one unknown):
        //    emits NEW_RECIPIENT and leaves approval.recipient = None.
        let multi_out = state
            .propose_contract_call_action(
                &auth_token,
                &ProposeContractCallInput {
                    contract_id: router_c.clone(),
                    method: "route_two_allowed".to_owned(),
                    args: vec![ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    }],
                    estimated_value_stroops: StroopAmount::ZERO,
                    reason: None,
                },
            )
            .await
            .expect("multi-recipient allowlisted route must succeed");
        assert!(multi_out.risk_flags.contains(&RiskFlag::NewRecipient));
        let multi_rec = state
            .db
            .get_approval(&multi_out.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(multi_rec.recipient, None);

        rpc_task.abort();
        horizon_task.abort();
    }

    #[tokio::test]
    async fn finalize_reverted_approval_covers_expiration_freeze_revocation_and_normal_revert() {
        use turq_types::TokenScope;

        use crate::db::NewScopedTokenParams;

        let (state, _dir) = make_recovery_test_state("http://127.0.0.1:1".to_owned()).await;
        let wallet = c_addr(90);
        state
            .db
            .upsert_wallet(&wallet, &"ef".repeat(turq_crypto::ML_DSA_65_PK_LEN))
            .await
            .expect("upsert wallet");

        let token_active = state
            .db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: wallet.clone(),
                    label: "finalize-active".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer],
                    per_tx_limit_stroops: StroopAmount(50_000_000),
                    daily_limit_stroops: StroopAmount(100_000_000),
                    allowed_recipients: Vec::new(),
                    allowed_contracts: Vec::new(),
                    ttl_seconds: 3600,
                },
                &"22".repeat(32),
            )
            .await
            .expect("create active token");

        let token_revoked = state
            .db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: wallet.clone(),
                    label: "finalize-revoked".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer],
                    per_tx_limit_stroops: StroopAmount(50_000_000),
                    daily_limit_stroops: StroopAmount(100_000_000),
                    allowed_recipients: Vec::new(),
                    allowed_contracts: Vec::new(),
                    ttl_seconds: 3600,
                },
                &"33".repeat(32),
            )
            .await
            .expect("create revoked token");

        let seed_pending = |token_id: String, ttl_secs: u64| {
            let state = Arc::clone(&state);
            let wallet = wallet.clone();
            async move {
                state
                    .db
                    .insert_approval(NewApprovalParams {
                        c_address: wallet,
                        token_id,
                        kind: ApprovalKind::Transfer,
                        asset_or_contract: NATIVE_XLM_SAC_TESTNET.to_owned(),
                        method: "transfer".to_owned(),
                        recipient: Some(c_addr(99)),
                        amount_stroops: StroopAmount(10_000_000),
                        args_json: json!({}),
                        unsigned_xdr: "AAAA".to_owned(),
                        risk_flags: Vec::new(),
                        summary: "Transfer 1 XLM".to_owned(),
                        ttl_secs,
                    })
                    .await
                    .expect("insert approval")
            }
        };

        let mut sse_rx = state.sse_tx.subscribe();

        // 1. Normal revert: unfrozen wallet, active token -> remains PENDING_APPROVAL and emits SSE.
        let normal = seed_pending(token_active.token_id.clone(), 600).await;
        state
            .finalize_reverted_approval(&normal, false)
            .await
            .expect("normal revert finalize");
        let rec = state
            .db
            .get_approval(&normal.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::PendingApproval);
        assert_eq!(rec.error_message, None);
        let ev = sse_rx.try_recv().expect("sse for normal revert");
        assert_eq!(ev.approval_id, normal.approval_id);
        assert_eq!(ev.status, ApprovalStatus::PendingApproval);

        // 2. Expiration with check_expiration = false does NOT expire; with check_expiration = true
        //    transitions to EXPIRED with "approval request TTL elapsed" and emits SSE.
        let mut expired = seed_pending(token_active.token_id.clone(), 600).await;
        expired.expires_at = (Utc::now() - chrono::Duration::seconds(60)).to_rfc3339();
        state
            .finalize_reverted_approval(&expired, false)
            .await
            .expect("check_expiration=false should not expire");
        let rec = state
            .db
            .get_approval(&expired.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::PendingApproval);
        let ev = sse_rx.try_recv().expect("sse for non-checked expiry");
        assert_eq!(ev.approval_id, expired.approval_id);
        assert_eq!(ev.status, ApprovalStatus::PendingApproval);

        state
            .finalize_reverted_approval(&expired, true)
            .await
            .expect("check_expiration=true should expire");
        let rec = state
            .db
            .get_approval(&expired.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::Expired);
        assert_eq!(
            rec.error_message.as_deref(),
            Some("approval request TTL elapsed")
        );
        let ev = sse_rx.try_recv().expect("sse for expired");
        assert_eq!(ev.approval_id, expired.approval_id);
        assert_eq!(ev.status, ApprovalStatus::Expired);

        // 3. Token revocation: transitions to CANCELLED_BY_FREEZE with token revocation reason.
        let revoked_rec = seed_pending(token_revoked.token_id.clone(), 600).await;
        state
            .db
            .transition_approval(
                &revoked_rec.approval_id,
                ApprovalStatus::Submitting,
                None,
                None,
                "owner",
            )
            .await
            .expect("move to submitting");
        state
            .db
            .revoke_token(&wallet, &token_revoked.token_id)
            .await
            .expect("revoke token");
        let reverted_revoked = state
            .db
            .transition_approval(
                &revoked_rec.approval_id,
                ApprovalStatus::PendingApproval,
                None,
                None,
                "system",
            )
            .await
            .expect("revert to pending");
        state
            .finalize_reverted_approval(&reverted_revoked, false)
            .await
            .expect("finalize revoked approval");
        let rec = state
            .db
            .get_approval(&revoked_rec.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::CancelledByFreeze);
        assert_eq!(
            rec.error_message.as_deref(),
            Some("scoped agent token was revoked by wallet owner")
        );
        let ev = sse_rx.try_recv().expect("sse for revoked cancellation");
        assert_eq!(ev.approval_id, revoked_rec.approval_id);
        assert_eq!(ev.status, ApprovalStatus::CancelledByFreeze);

        // 4. Emergency wallet freeze: transitions to CANCELLED_BY_FREEZE with freeze reason
        //    (and freeze reason takes precedence over token revocation).
        let frozen_rec = seed_pending(token_active.token_id.clone(), 600).await;
        state
            .db
            .transition_approval(
                &frozen_rec.approval_id,
                ApprovalStatus::Submitting,
                None,
                None,
                "owner",
            )
            .await
            .expect("move to submitting");
        state
            .db
            .set_wallet_frozen(&wallet, true, None)
            .await
            .expect("freeze wallet");
        let reverted_frozen = state
            .db
            .transition_approval(
                &frozen_rec.approval_id,
                ApprovalStatus::PendingApproval,
                None,
                None,
                "system",
            )
            .await
            .expect("revert to pending");
        state
            .finalize_reverted_approval(&reverted_frozen, true)
            .await
            .expect("finalize frozen approval");
        let rec = state
            .db
            .get_approval(&frozen_rec.approval_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, ApprovalStatus::CancelledByFreeze);
        assert_eq!(
            rec.error_message.as_deref(),
            Some("cancelled due to emergency wallet freeze")
        );
        let ev = sse_rx.try_recv().expect("sse for freeze cancellation");
        assert_eq!(ev.approval_id, frozen_rec.approval_id);
        assert_eq!(ev.status, ApprovalStatus::CancelledByFreeze);
    }
}
