//! Shared application state and orchestration helpers for REST and MCP handlers.

use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde_json::json;
use tokio::sync::broadcast;
use turq_types::{
    validate_contract_call_policy, validate_transfer_policy, ApprovalKind, ApprovalStatus,
    BalanceEntry, ContractCallEvaluationInput, GetWalletOverviewOutput, McpErrorCode,
    PolicyGuardrails, ProposeActionOutput, ProposeContractCallInput, ProposeTransferInput,
    StroopAmount, TransferEvaluationInput, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_CAIP2,
    USDC_SAC_TESTNET,
};

use crate::{
    auditor::ClassicAuditor,
    config::ServerConfig,
    dapps::is_verified_contract,
    db::{ApprovalRecord, ApprovalSseEvent, AuthenticatedToken, NewApprovalParams, TurqDb},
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

        let state = Arc::new(Self {
            config,
            db,
            rpc,
            relayer,
            auditor,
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
                        let updated = self
                            .db
                            .transition_approval(
                                &current.approval_id,
                                ApprovalStatus::FailedOnchain,
                                Some(tx_hash.clone()),
                                Some(msg),
                                "system",
                            )
                            .await?;
                        self.emit_approval_event(&updated);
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
                        let updated = self
                            .db
                            .transition_approval(
                                &current.approval_id,
                                ApprovalStatus::FailedOnchain,
                                Some(tx_hash.clone()),
                                Some(msg),
                                "system",
                            )
                            .await?;
                        self.emit_approval_event(&updated);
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
                        let updated = self
                            .db
                            .transition_approval(
                                &current.approval_id,
                                ApprovalStatus::FailedOnchain,
                                Some(tx_hash.clone()),
                                Some(msg),
                                "system",
                            )
                            .await?;
                        self.emit_approval_event(&updated);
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

                let now = Utc::now();
                let is_expired = DateTime::parse_from_rfc3339(&reverted.expires_at)
                    .is_ok_and(|exp| now >= exp.with_timezone(&Utc));
                let wallet_frozen = self
                    .db
                    .get_wallet(&reverted.c_address)
                    .await?
                    .is_some_and(|w| w.is_frozen);
                let token_revoked = self.db.is_token_revoked(&reverted.token_id).await?;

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
                } else if wallet_frozen || token_revoked {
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
                    self.emit_approval_event(&reverted);
                }
                tracing::info!(
                    approval_id = %current.approval_id,
                    "startup recovery safely reverted pre-broadcast SUBMITTING approval"
                );
            }
            recovered += 1;
        }
        Ok(recovered)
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
        let (wallet_res, deployed_res) = tokio::join!(
            self.db.get_wallet(c_address),
            self.rpc.is_contract_deployed(c_address),
        );
        let wallet = wallet_res?;
        let deployed = deployed_res.unwrap_or(false);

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

        // Perform Horizon asset lookup and Soroban RPC Recording simulation OUTSIDE wallet_lock.
        let is_regulated = if input.asset_sac == NATIVE_XLM_SAC_TESTNET {
            false
        } else {
            self.auditor
                .is_sac_regulated_asset(self.relayer.g_address(), &input.asset_sac)
                .await
        };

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

        // Acquire wallet_lock ONLY for the authoritative local SQLite policy check and insert.
        let record = {
            let lock = self.db.wallet_lock(&token.c_address).await;
            let _wallet_guard = lock.lock().await;
            let check_now = Utc::now();

            let risk_flags = self
                .db
                .evaluate_transfer_under_lock(
                    &token.token_id,
                    &input.recipient,
                    input.amount_stroops,
                    is_regulated,
                    check_now,
                )
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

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

        // Fast zero-lock preflight against immutable token limits/allowlists before external I/O.
        let preflight_policy = preflight_guardrails(token, now);
        validate_contract_call_policy(
            &preflight_policy,
            &ContractCallEvaluationInput {
                contract_id: input.contract_id.clone(),
                estimated_value_stroops: effective_value,
                is_verified_dapp: true,
            },
        )
        .map_err(|code| (code, format_policy_rejection(code)))?;

        // Perform pulse ID lookup and Soroban RPC Recording simulation OUTSIDE wallet_lock.
        let pulse_id = self.relayer.current_pulse_id().await.ok().flatten();
        let is_verified = is_verified_contract(pulse_id.as_deref(), &input.contract_id);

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

        // Acquire wallet_lock ONLY for the authoritative local SQLite policy check and insert.
        let record = {
            let lock = self.db.wallet_lock(&token.c_address).await;
            let _wallet_guard = lock.lock().await;
            let check_now = Utc::now();

            let risk_flags = self
                .db
                .evaluate_contract_call_under_lock(
                    &token.token_id,
                    &input.contract_id,
                    effective_value,
                    is_verified,
                    check_now,
                )
                .await
                .map_err(|code| (code, format_policy_rejection(code)))?;

            self.db
                .insert_approval(NewApprovalParams {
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
