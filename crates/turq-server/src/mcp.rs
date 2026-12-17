//! Turq MCP Server exposing 8 policy-enforced tools over Streamable HTTP (`/mcp`) and Stdio (`--mcp-stdio`).

use std::sync::Arc;

use chrono::Utc;
use rmcp::{
    handler::server::{
        tool::{IntoCallToolResult, ToolRouter},
        wrapper::{Json, Parameters},
    },
    model::{
        CallToolResponse, CallToolResult, Implementation, ProtocolVersion, ServerCapabilities,
        ServerConfig,
    },
    service::RequestContext,
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, RoleServer, ServerHandler, ServiceExt,
};
use turq_types::{
    AuditClassicAccountInput, ClassicAuditReport, GetApprovalStatusInput, GetApprovalStatusOutput,
    GetPolicyStatusOutput, GetWalletOverviewOutput, ListDappsInput, ListDappsOutput,
    ListRecentActivityInput, ListRecentActivityOutput, McpErrorCode, McpErrorPayload,
    ProposeActionOutput, ProposeContractCallInput, ProposeTransferInput, TokenScope,
};
use zeroize::Zeroizing;

use crate::{dapps::filter_dapps, db::AuthenticatedToken, error::AppError, state::AppState};

/// Structured MCP tool error wrapper implementing `IntoCallToolResult` (`isError: true`).
#[derive(Debug, Clone)]
pub struct McpToolError(pub McpErrorPayload);

impl McpToolError {
    fn new(code: McpErrorCode, message: impl Into<String>) -> Self {
        Self(McpErrorPayload {
            error_code: code,
            message: message.into(),
            details: None,
        })
    }
}

impl IntoCallToolResult for McpToolError {
    fn into_call_tool_result(self) -> Result<CallToolResponse, ErrorData> {
        let value = serde_json::to_value(self.0).map_err(|e| {
            ErrorData::internal_error(format!("failed to serialize MCP error payload: {e}"), None)
        })?;
        Ok(CallToolResult::structured_error(value).into())
    }
}

/// RMCP server exposing Turq Wallet's 8 scoped, non-custodial Stellar tools.
#[derive(Clone)]
pub struct TurqMcpServer {
    state: Arc<AppState>,
    stdio_token: Option<Zeroizing<String>>,
    tool_router: ToolRouter<Self>,
}

impl TurqMcpServer {
    /// Creates an HTTP-session handler authenticating each request via `Authorization: Bearer turq_tok_...`.
    #[must_use]
    pub fn new_http(state: Arc<AppState>) -> Self {
        Self {
            state,
            stdio_token: None,
            tool_router: Self::tool_router(),
        }
    }

    /// Creates a local Stdio handler authenticated by `TURQ_AGENT_TOKEN`.
    #[must_use]
    pub fn new_stdio(state: Arc<AppState>, raw_token: Zeroizing<String>) -> Self {
        Self {
            state,
            stdio_token: Some(raw_token),
            tool_router: Self::tool_router(),
        }
    }

    async fn authenticate(
        &self,
        ctx: &RequestContext<RoleServer>,
        required_scope: TokenScope,
        require_unfrozen: bool,
    ) -> Result<AuthenticatedToken, McpToolError> {
        let raw_bearer =
            extract_bearer_from_context(ctx, self.stdio_token.as_deref().map(String::as_str))
                .ok_or_else(|| {
                    McpToolError::new(
                        McpErrorCode::Unauthorized,
                        "missing Authorization: Bearer turq_tok_... header or TURQ_AGENT_TOKEN",
                    )
                })?;

        let token = self
            .state
            .db
            .authenticate_bearer_token(&raw_bearer)
            .await
            .map_err(|code| {
                McpToolError::new(code, "invalid or unrecognized turq_tok_... agent token")
            })?;

        token
            .check_access(required_scope, require_unfrozen, Utc::now())
            .map_err(|code| {
                let msg = match code {
                    McpErrorCode::TokenRevoked => {
                        "agent token has been revoked by the wallet owner"
                    }
                    McpErrorCode::TokenExpired => "agent token TTL has expired",
                    McpErrorCode::WalletFrozen => {
                        "Emergency Freeze is active; proposals are blocked"
                    }
                    McpErrorCode::InsufficientScope => {
                        "agent token lacks the required permission scope for this tool"
                    }
                    _ => "authorization failed",
                };
                McpToolError::new(code, msg)
            })?;

        Ok(token)
    }
}

#[tool_router]
impl TurqMcpServer {
    /// Returns the bound post-quantum C... Smart Account address, deployment status, freeze state, and SAC balances.
    #[tool(
        name = "turq_get_wallet_overview",
        annotations(
            title = "Get Turq Wallet Overview",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    pub async fn turq_get_wallet_overview(
        &self,
        ctx: RequestContext<RoleServer>,
    ) -> Result<Json<GetWalletOverviewOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ReadBalances, false)
            .await?;
        let overview = self
            .state
            .fetch_wallet_overview(&token.c_address)
            .await
            .map_err(|e| McpToolError::new(McpErrorCode::SimulationFailed, e.to_string()))?;
        Ok(Json(overview))
    }

    /// Returns scoped token permissions, per-tx cap, rolling 24h budget consumption, allowlists, and token expiry.
    #[tool(
        name = "turq_get_policy_status",
        annotations(
            title = "Get Agent Policy Guardrails",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    pub async fn turq_get_policy_status(
        &self,
        ctx: RequestContext<RoleServer>,
    ) -> Result<Json<GetPolicyStatusOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ReadPolicy, false)
            .await?;
        let policy = self
            .state
            .db
            .load_policy_guardrails(&token.token_id, Utc::now())
            .await
            .map_err(|code| McpToolError::new(code, code.to_string()))?;

        let remaining = policy
            .daily_limit_stroops
            .as_i128()
            .saturating_sub(policy.daily_spent_or_pending_stroops.as_i128())
            .max(0);

        Ok(Json(GetPolicyStatusOutput {
            token_id: token.token_id,
            label: token.label,
            scopes: policy.scopes,
            per_tx_limit_stroops: policy.per_tx_limit_stroops,
            daily_limit_stroops: policy.daily_limit_stroops,
            daily_spent_or_pending_stroops: policy.daily_spent_or_pending_stroops,
            daily_remaining_stroops: turq_types::StroopAmount(remaining),
            allowed_recipients: policy.allowed_recipients,
            allowed_contracts: policy.allowed_contracts,
            is_frozen: policy.is_frozen,
            expires_at: token.expires_at,
        }))
    }

    /// Audits any classic Stellar G... account for Ed25519 exposure tier, reserve requirements, and asset compliance flags.
    #[tool(
        name = "turq_audit_classic_account",
        annotations(
            title = "Audit Classic Account Quantum Exposure",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    pub async fn turq_audit_classic_account(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<AuditClassicAccountInput>,
    ) -> Result<Json<ClassicAuditReport>, McpToolError> {
        self.authenticate(&ctx, TokenScope::ReadAudit, false)
            .await?;
        let report = self
            .state
            .auditor
            .audit(&input.g_address)
            .await
            .map_err(|e| match e {
                AppError::BadRequest { message, .. } => {
                    McpToolError::new(McpErrorCode::InvalidInput, message)
                }
                other => McpToolError::new(McpErrorCode::SimulationFailed, other.to_string()),
            })?;
        Ok(Json(report))
    }

    /// Lists curated Stellar ecosystem and live Testnet Soroban dApps with contract IDs and method schemas.
    #[tool(
        name = "turq_list_dapps",
        annotations(
            title = "List Curated Stellar dApps",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    pub async fn turq_list_dapps(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<ListDappsInput>,
    ) -> Result<Json<ListDappsOutput>, McpToolError> {
        self.authenticate(&ctx, TokenScope::ReadDapps, false)
            .await?;
        let pulse_id = self.state.relayer.current_pulse_id().await.ok().flatten();
        let dapps = filter_dapps(pulse_id.as_deref(), input.category.as_deref())
            .map_err(|code| McpToolError::new(code, "unsupported dApp category filter"))?;
        Ok(Json(ListDappsOutput { dapps }))
    }

    /// Proposes a SEP-41 XLM or SAC token transfer into the human owner's ML-DSA-65 approval queue (never auto-broadcasts).
    #[tool(
        name = "turq_propose_transfer",
        annotations(
            title = "Propose Token Transfer (Requires ML-DSA Approval)",
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    pub async fn turq_propose_transfer(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<ProposeTransferInput>,
    ) -> Result<Json<ProposeActionOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ProposeTransfer, true)
            .await?;
        let out = self
            .state
            .propose_transfer_action(&token, &input)
            .await
            .map_err(|(code, msg)| McpToolError::new(code, msg))?;
        Ok(Json(out))
    }

    /// Proposes an external Soroban smart contract invocation into the human owner's ML-DSA-65 approval queue.
    #[tool(
        name = "turq_propose_contract_call",
        annotations(
            title = "Propose Soroban Contract Call (Requires ML-DSA Approval)",
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    pub async fn turq_propose_contract_call(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<ProposeContractCallInput>,
    ) -> Result<Json<ProposeActionOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ProposeContractCall, true)
            .await?;
        let out = self
            .state
            .propose_contract_call_action(&token, &input)
            .await
            .map_err(|(code, msg)| McpToolError::new(code, msg))?;
        Ok(Json(out))
    }

    /// Polls an approval request ID for human ML-DSA-65 approval, rejection, expiry, freeze cancellation, or Testnet tx_hash.
    #[tool(
        name = "turq_get_approval_status",
        annotations(
            title = "Get Approval Request Status",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    pub async fn turq_get_approval_status(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<GetApprovalStatusInput>,
    ) -> Result<Json<GetApprovalStatusOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ReadActivity, false)
            .await?;
        let approval = self
            .state
            .db
            .get_approval(&input.approval_id)
            .await
            .map_err(|_| McpToolError::new(McpErrorCode::NotFound, "approval lookup failed"))?
            .ok_or_else(|| {
                McpToolError::new(McpErrorCode::NotFound, "approval_id does not exist")
            })?;

        if approval.c_address != token.c_address {
            return Err(McpToolError::new(
                McpErrorCode::NotFound,
                "approval_id not found for bound Smart Account",
            ));
        }

        let stellar_lab_url = approval.tx_hash.as_deref().map(|h| {
            format!("https://lab.stellar.org/transactions-dashboard?txHash={h}&network=testnet")
        });

        Ok(Json(GetApprovalStatusOutput {
            approval_id: approval.approval_id,
            status: approval.status,
            tx_hash: approval.tx_hash,
            stellar_lab_url,
            error_message: approval.error_message,
        }))
    }

    /// Lists recent proposals, owner approvals, rejections, and settled Testnet transactions for the bound Smart Account.
    #[tool(
        name = "turq_list_recent_activity",
        annotations(
            title = "List Recent Wallet Activity",
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    pub async fn turq_list_recent_activity(
        &self,
        ctx: RequestContext<RoleServer>,
        Parameters(input): Parameters<ListRecentActivityInput>,
    ) -> Result<Json<ListRecentActivityOutput>, McpToolError> {
        let token = self
            .authenticate(&ctx, TokenScope::ReadActivity, false)
            .await?;
        let limit = input.limit.unwrap_or(20).clamp(1, 100);
        let items = self
            .state
            .db
            .list_recent_activity(&token.c_address, limit)
            .await
            .map_err(|e| McpToolError::new(McpErrorCode::InvalidInput, e.to_string()))?;
        Ok(Json(ListRecentActivityOutput { items }))
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for TurqMcpServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_protocol_version(ProtocolVersion::V_2025_06_18)
            .with_server_info(Implementation::new(
                "turq-mcp",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(
                "Turq MCP provides read-only Stellar Smart Account inspection, classic G... quantum audits, and policy-bounded transaction proposals. Propose tools queue PENDING_APPROVAL actions and NEVER broadcast without the human owner signing with ML-DSA-65 at approval_url.",
            )
    }
}

/// Builds the Axum-compatible `StreamableHttpService` for `/mcp`.
#[must_use]
pub fn build_mcp_http_service(
    state: Arc<AppState>,
) -> StreamableHttpService<TurqMcpServer, LocalSessionManager> {
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(state.config.mcp_allowed_hosts.clone());
    StreamableHttpService::new(
        move || Ok(TurqMcpServer::new_http(state.clone())),
        Arc::new(LocalSessionManager::default()),
        config,
    )
}

/// Runs the Turq MCP server over stdin/stdout (`--mcp-stdio`) authenticated by `TURQ_AGENT_TOKEN`.
pub async fn run_mcp_stdio(
    state: Arc<AppState>,
    raw_token: Zeroizing<String>,
) -> Result<(), AppError> {
    let server = TurqMcpServer::new_stdio(state, raw_token);
    let service = server
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|e| AppError::Internal(format!("MCP stdio handshake failed: {e}")))?;
    service
        .waiting()
        .await
        .map_err(|e| AppError::Internal(format!("MCP stdio task failed: {e}")))?;
    Ok(())
}

fn extract_bearer_from_context(
    ctx: &RequestContext<RoleServer>,
    stdio_fallback: Option<&str>,
) -> Option<Zeroizing<String>> {
    if let Some(parts) = ctx.extensions.get::<http::request::Parts>() {
        if let Some(header_val) = parts.headers.get(http::header::AUTHORIZATION) {
            if let Ok(raw) = header_val.to_str() {
                let trimmed = raw.trim();
                if let Some(rest) = trimmed
                    .strip_prefix("Bearer ")
                    .or_else(|| trimmed.strip_prefix("bearer "))
                {
                    let token = rest.trim();
                    if !token.is_empty() {
                        return Some(Zeroizing::new(token.to_owned()));
                    }
                }
            }
        }
        return None;
    }

    stdio_fallback
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| Zeroizing::new(s.to_owned()))
}
