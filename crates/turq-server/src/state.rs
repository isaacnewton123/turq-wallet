//! Shared application state and orchestration helpers for REST and MCP handlers.

use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde_json::json;
use tokio::sync::broadcast;
use turq_types::{
    ApprovalKind, ApprovalStatus, BalanceEntry, GetWalletOverviewOutput, McpErrorCode,
    ProposeActionOutput, ProposeContractCallInput, ProposeTransferInput, StroopAmount,
    NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_CAIP2, USDC_SAC_TESTNET,
};

use crate::{
    auditor::ClassicAuditor,
    config::ServerConfig,
    dapps::is_verified_contract,
    db::{ApprovalSseEvent, AuthenticatedToken, NewApprovalParams, TurqDb},
    error::AppError,
    rate_limit::EndpointRateLimiter,
    relayer::Relayer,
    stellar_rpc::StellarRpcClient,
    tx_builder::{encode_contract_call_args, i128_to_scval, scval_to_i128, strkey_to_sc_address},
};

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
        let rate_limiter = Arc::new(EndpointRateLimiter::from_config(&config));
        let (sse_tx, _) = broadcast::channel(256);

        Ok(Arc::new(Self {
            config,
            db,
            rpc,
            relayer,
            auditor,
            rate_limiter,
            sse_tx,
        }))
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
        let (wallet_res, instance_res) = tokio::join!(
            self.db.get_wallet(c_address),
            self.rpc.inspect_contract_instance(c_address),
        );
        let mut wallet = wallet_res?;
        let (deployed, onchain_owner_pk) = instance_res.unwrap_or((false, None));

        if deployed {
            if let (Some(ref mut existing), Some(onchain_pk)) = (&mut wallet, onchain_owner_pk) {
                let onchain_pk_hex = hex::encode(onchain_pk);
                if !existing.ml_dsa_pk_hex.eq_ignore_ascii_case(&onchain_pk_hex) {
                    let sync_lock = self.db.pk_sync_lock(c_address).await;
                    let _sync_guard = sync_lock.lock().await;
                    if let Ok(updated) = self.db.update_wallet_pk(c_address, &onchain_pk_hex).await
                    {
                        *existing = updated;
                    }
                }
            }
        }

        let mut is_frozen = wallet.as_ref().is_some_and(|w| w.is_frozen);
        let mut max_per_tx = None;
        let mut balances = Vec::new();
        if deployed {
            let caller = self.relayer.g_address();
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

        let lock = self.db.wallet_lock(&token.c_address).await;
        let _wallet_guard = lock.lock().await;

        let is_regulated = if input.asset_sac == NATIVE_XLM_SAC_TESTNET {
            false
        } else {
            self.auditor
                .is_sac_regulated_asset(self.relayer.g_address(), &input.asset_sac)
                .await
        };

        let risk_flags = self
            .db
            .evaluate_transfer_under_lock(
                &token.token_id,
                &input.recipient,
                input.amount_stroops,
                is_regulated,
                now,
            )
            .await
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

        let (unsigned_xdr, _latest_ledger) = self
            .relayer
            .prepare_recording_proposal_xdr(&input.asset_sac, "transfer", sc_args)
            .await
            .map_err(|code| {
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

        self.persist_and_emit_proposal(NewApprovalParams {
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

        let encoded_args = encode_contract_call_args(&input.args)
            .map_err(|e| (McpErrorCode::InvalidInput, e.to_string()))?;

        // Bind value for SEP-41 transfer/approve/deposit to max(estimated, arg[2]).
        let mut effective_value = input.estimated_value_stroops;
        if matches!(input.method.as_str(), "transfer" | "approve" | "deposit") {
            if let Some(arg_amt) = encoded_args.get(2).and_then(scval_to_i128) {
                if arg_amt < 0 {
                    return Err((
                        McpErrorCode::InvalidInput,
                        "token operation amount must be non-negative".to_owned(),
                    ));
                }
                if arg_amt > effective_value.as_i128() {
                    effective_value = StroopAmount(arg_amt);
                }
            }
        }

        let lock = self.db.wallet_lock(&token.c_address).await;
        let _wallet_guard = lock.lock().await;

        let pulse_id = self.relayer.current_pulse_id().await.ok().flatten();
        let is_verified = is_verified_contract(pulse_id.as_deref(), &input.contract_id);

        let risk_flags = self
            .db
            .evaluate_contract_call_under_lock(
                &token.token_id,
                &input.contract_id,
                effective_value,
                is_verified,
                now,
            )
            .await
            .map_err(|code| (code, format_policy_rejection(code)))?;

        let (unsigned_xdr, _latest_ledger) = self
            .relayer
            .prepare_recording_proposal_xdr(&input.contract_id, &input.method, encoded_args)
            .await
            .map_err(|code| {
                (
                    code,
                    "Stellar RPC Recording Mode simulation failed".to_owned(),
                )
            })?;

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
        let args_json = json!({
            "contract_id": &input.contract_id,
            "method": &input.method,
            "args": &input.args,
            "estimated_value_stroops": effective_value,
            "reason": &input.reason,
        });

        self.persist_and_emit_proposal(NewApprovalParams {
            c_address: token.c_address.clone(),
            token_id: token.token_id.clone(),
            kind: ApprovalKind::ContractCall,
            asset_or_contract: input.contract_id.clone(),
            method: input.method.clone(),
            recipient: None,
            amount_stroops: effective_value,
            args_json,
            unsigned_xdr,
            risk_flags,
            summary,
            ttl_secs: self.config.approval_ttl_secs,
        })
        .await
    }

    async fn persist_and_emit_proposal(
        &self,
        params: NewApprovalParams,
    ) -> Result<ProposeActionOutput, (McpErrorCode, String)> {
        let record = self.db.insert_approval(params).await.map_err(|_| {
            (
                McpErrorCode::InvalidInput,
                "failed to persist proposal".to_owned(),
            )
        })?;

        self.emit_approval_event(&record);

        Ok(ProposeActionOutput {
            approval_url: self.approval_url(&record.approval_id),
            approval_id: record.approval_id,
            status: ApprovalStatus::PendingApproval,
            risk_flags: record.risk_flags,
            expires_at: record.expires_at,
            summary: record.summary,
        })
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

pub(crate) fn short_addr(addr: &str) -> String {
    if addr.len() <= 12 {
        addr.to_owned()
    } else {
        format!("{}...{}", &addr[..5], &addr[addr.len() - 4..])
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
