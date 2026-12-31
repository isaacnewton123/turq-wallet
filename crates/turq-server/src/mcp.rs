//! Turq MCP Server exposing 8 policy-enforced tools over Streamable HTTP (`/mcp`) and Stdio (`--mcp-stdio`).

use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};

use chrono::Utc;
use futures::Stream;
use rmcp::{
    handler::server::{
        tool::{IntoCallToolResult, ToolRouter},
        wrapper::{Json, Parameters},
    },
    model::{
        CallToolResponse, CallToolResult, ClientJsonRpcMessage, Implementation, ProtocolVersion,
        ServerCapabilities, ServerConfig, ServerJsonRpcMessage,
    },
    service::RequestContext,
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        session::{
            local::{LocalSessionManager, LocalSessionManagerError},
            EventStore, RestoreOutcome, ServerSseMessage, SessionId, SessionManager,
        },
        StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, RoleServer, ServerHandler, ServiceExt,
};
use thiserror::Error;
use turq_types::{
    AuditClassicAccountInput, ClassicAuditReport, GetApprovalStatusInput, GetApprovalStatusOutput,
    GetPolicyStatusOutput, GetWalletOverviewOutput, ListDappsInput, ListDappsOutput,
    ListRecentActivityInput, ListRecentActivityOutput, McpErrorCode, McpErrorPayload,
    ProposeActionOutput, ProposeContractCallInput, ProposeTransferInput, TokenScope,
};
use zeroize::Zeroizing;

use crate::{dapps::filter_dapps, db::AuthenticatedToken, error::AppError, state::AppState};

/// Maximum HTTP POST request body size for `/mcp` (256 KiB, matching REST API routes).
pub const MCP_MAX_REQUEST_BODY_BYTES: usize = 256 * 1024;

/// Rejection reason returned when an MCP session cannot be reserved due to capacity limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpSessionCapError {
    /// Global active MCP session ceiling has been reached (`503 Service Unavailable`).
    GlobalFull,
    /// Per-token active MCP session ceiling has been reached (`429 Too Many Requests`).
    TokenFull,
}

#[derive(Debug, Default)]
struct SessionTrackerState {
    active_global: usize,
    active_by_token: HashMap<String, usize>,
    session_owners: HashMap<SessionId, Option<String>>,
}

/// Tracks active and in-flight Streamable HTTP MCP sessions globally and per scoped token.
#[derive(Debug)]
pub struct McpSessionTracker {
    max_global: usize,
    max_per_token: usize,
    state: Mutex<SessionTrackerState>,
}

impl McpSessionTracker {
    /// Creates a new tracker enforcing global and per-token concurrent MCP session ceilings.
    #[must_use]
    pub fn new(max_global: usize, max_per_token: usize) -> Self {
        Self {
            max_global,
            max_per_token,
            state: Mutex::new(SessionTrackerState::default()),
        }
    }

    /// Reserves a global and per-token session slot before `StreamableHttpService` handles a
    /// session-creating request. Dropping the returned [`McpSessionReservation`] without binding
    /// it to a created `SessionId` releases the reserved slot automatically.
    pub fn try_reserve(
        self: &Arc<Self>,
        token_id: &str,
    ) -> Result<McpSessionReservation, McpSessionCapError> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.active_global >= self.max_global {
            return Err(McpSessionCapError::GlobalFull);
        }
        let token_active = guard.active_by_token.get(token_id).copied().unwrap_or(0);
        if token_active >= self.max_per_token {
            return Err(McpSessionCapError::TokenFull);
        }

        guard.active_global = guard.active_global.saturating_add(1);
        *guard
            .active_by_token
            .entry(token_id.to_owned())
            .or_insert(0) += 1;

        Ok(McpSessionReservation {
            tracker: Arc::clone(self),
            token_id: token_id.to_owned(),
            bound: false,
        })
    }

    fn bind_reservation(&self, mut reservation: McpSessionReservation, session_id: SessionId) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        reservation.bound = true;
        guard
            .session_owners
            .insert(session_id, Some(reservation.token_id.clone()));
    }

    fn try_claim_unscoped(&self, session_id: SessionId) -> Result<(), McpSessionCapError> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.active_global >= self.max_global {
            return Err(McpSessionCapError::GlobalFull);
        }
        guard.active_global = guard.active_global.saturating_add(1);
        guard.session_owners.insert(session_id, None);
        Ok(())
    }

    fn release_reservation(&self, token_id: &str) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.active_global = guard.active_global.saturating_sub(1);
        Self::decrement_token_locked(&mut guard.active_by_token, token_id);
    }

    /// Idempotently releases the tracked slot for `session_id` when the session closes or expires.
    pub fn release_session(&self, session_id: &SessionId) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(owner) = guard.session_owners.remove(session_id) {
            guard.active_global = guard.active_global.saturating_sub(1);
            if let Some(token_id) = owner {
                Self::decrement_token_locked(&mut guard.active_by_token, &token_id);
            }
        }
    }

    /// Returns the `token_id` that owns an active `session_id`, if tracked.
    #[must_use]
    pub fn session_owner(&self, session_id: &str) -> Option<String> {
        let guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .session_owners
            .get(session_id)
            .and_then(Option::as_ref)
            .cloned()
    }

    /// Returns the current global active + in-flight session count.
    #[must_use]
    pub fn active_global_count(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .active_global
    }

    fn decrement_token_locked(active_by_token: &mut HashMap<String, usize>, token_id: &str) {
        if let Some(count) = active_by_token.get_mut(token_id) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                active_by_token.remove(token_id);
            }
        }
    }
}

/// RAII reservation guard for an in-flight `/mcp` session creation request.
#[derive(Debug)]
pub struct McpSessionReservation {
    tracker: Arc<McpSessionTracker>,
    token_id: String,
    bound: bool,
}

impl Drop for McpSessionReservation {
    fn drop(&mut self) {
        if !self.bound {
            self.tracker.release_reservation(&self.token_id);
        }
    }
}

tokio::task_local! {
    static CURRENT_MCP_RESERVATION: Mutex<Option<McpSessionReservation>>;
}

/// Runs `fut` with `reservation` bound in task-local storage so [`BoundedSessionManager::create_session`]
/// atomically associates the created `SessionId` with the authenticated `token_id`.
pub async fn with_mcp_session_reservation<F, R>(reservation: McpSessionReservation, fut: F) -> R
where
    F: Future<Output = R>,
{
    CURRENT_MCP_RESERVATION
        .scope(Mutex::new(Some(reservation)), fut)
        .await
}

fn take_current_reservation() -> Option<McpSessionReservation> {
    CURRENT_MCP_RESERVATION
        .try_with(|slot| {
            slot.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take()
        })
        .ok()
        .flatten()
}

/// Error returned by [`BoundedSessionManager`].
#[derive(Debug, Error)]
pub enum BoundedSessionManagerError {
    /// Underlying `LocalSessionManager` error.
    #[error(transparent)]
    Local(#[from] LocalSessionManagerError),
    /// Global MCP session limit was reached.
    #[error("maximum concurrent MCP sessions reached")]
    CapacityExceeded,
}

/// Bounded wrapper around `rmcp`'s [`LocalSessionManager`] enforcing concurrent session limits
/// and a tighter idle keep-alive timeout.
#[derive(Debug)]
pub struct BoundedSessionManager {
    inner: LocalSessionManager,
    tracker: Arc<McpSessionTracker>,
}

impl BoundedSessionManager {
    /// Creates a bounded session manager with explicit global/per-token caps and idle keep-alive.
    #[must_use]
    pub fn new(max_global: usize, max_per_token: usize, keep_alive: Duration) -> Self {
        let keep_alive = keep_alive.max(Duration::from_secs(1));
        let mut inner = LocalSessionManager::default();
        inner.session_config.keep_alive = Some(keep_alive);
        inner.session_config.init_timeout = Some(keep_alive.min(Duration::from_secs(30)));
        Self {
            inner,
            tracker: Arc::new(McpSessionTracker::new(max_global, max_per_token)),
        }
    }

    /// Returns the shared [`McpSessionTracker`] used by the HTTP middleware and session manager.
    #[must_use]
    pub fn tracker(&self) -> &Arc<McpSessionTracker> {
        &self.tracker
    }
}

impl SessionManager for BoundedSessionManager {
    type Error = BoundedSessionManagerError;
    type Transport = <LocalSessionManager as SessionManager>::Transport;

    async fn create_session(&self) -> Result<(SessionId, Self::Transport), Self::Error> {
        let reservation = take_current_reservation();
        if reservation.is_none() && self.tracker.active_global_count() >= self.tracker.max_global {
            return Err(BoundedSessionManagerError::CapacityExceeded);
        }

        let (id, transport) = self.inner.create_session().await?;
        if let Some(res) = reservation {
            self.tracker.bind_reservation(res, id.clone());
        } else if self.tracker.try_claim_unscoped(id.clone()).is_err() {
            let _ = self.inner.close_session(&id).await;
            return Err(BoundedSessionManagerError::CapacityExceeded);
        }
        Ok((id, transport))
    }

    async fn initialize_session(
        &self,
        id: &SessionId,
        message: ClientJsonRpcMessage,
    ) -> Result<ServerJsonRpcMessage, Self::Error> {
        Ok(self.inner.initialize_session(id, message).await?)
    }

    async fn has_session(&self, id: &SessionId) -> Result<bool, Self::Error> {
        Ok(self.inner.has_session(id).await?)
    }

    fn is_session_gone(&self, error: &Self::Error) -> bool {
        match error {
            BoundedSessionManagerError::Local(err) => self.inner.is_session_gone(err),
            BoundedSessionManagerError::CapacityExceeded => false,
        }
    }

    async fn close_session(&self, id: &SessionId) -> Result<(), Self::Error> {
        let res = self.inner.close_session(id).await;
        self.tracker.release_session(id);
        Ok(res?)
    }

    async fn create_stream(
        &self,
        id: &SessionId,
        message: ClientJsonRpcMessage,
    ) -> Result<impl Stream<Item = ServerSseMessage> + Send + Sync + 'static, Self::Error> {
        Ok(self.inner.create_stream(id, message).await?)
    }

    async fn accept_message(
        &self,
        id: &SessionId,
        message: ClientJsonRpcMessage,
    ) -> Result<(), Self::Error> {
        Ok(self.inner.accept_message(id, message).await?)
    }

    async fn create_standalone_stream(
        &self,
        id: &SessionId,
    ) -> Result<impl Stream<Item = ServerSseMessage> + Send + Sync + 'static, Self::Error> {
        Ok(self.inner.create_standalone_stream(id).await?)
    }

    async fn resume(
        &self,
        id: &SessionId,
        last_event_id: String,
    ) -> Result<impl Stream<Item = ServerSseMessage> + Send + Sync + 'static, Self::Error> {
        Ok(self.inner.resume(id, last_event_id).await?)
    }

    async fn restore_session(
        &self,
        id: SessionId,
    ) -> Result<RestoreOutcome<Self::Transport>, Self::Error> {
        Ok(self.inner.restore_session(id).await?)
    }

    fn event_store(&self) -> Option<Arc<dyn EventStore>> {
        self.inner.event_store()
    }
}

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

    /// Queue a SEP-41 token transfer for owner ML-DSA-65 approval (never broadcasts automatically).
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

    /// Queue a Soroban contract call for owner ML-DSA-65 approval.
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

        let stellar_lab_url = approval
            .tx_hash
            .as_deref()
            .map(crate::state::stellar_lab_tx_url);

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
            .map_err(|e| {
                tracing::error!(error = %e, c_address = %token.c_address, "failed to list recent activity");
                McpToolError::new(
                    McpErrorCode::SimulationFailed,
                    "failed to load recent wallet activity",
                )
            })?;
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
                "Turq MCP provides read-only Stellar Smart Account inspection, classic G... quantum audits, and policy-bounded transaction proposals. Propose tools queue PENDING_APPROVAL actions and never broadcast without the human owner signing with ML-DSA-65 at approval_url.",
            )
    }
}

/// Builds the Axum-compatible `StreamableHttpService` and its [`BoundedSessionManager`] for `/mcp`.
#[must_use]
pub fn build_mcp_http_service_with_session_manager(
    state: Arc<AppState>,
) -> (
    StreamableHttpService<TurqMcpServer, BoundedSessionManager>,
    Arc<BoundedSessionManager>,
) {
    let session_manager = Arc::new(BoundedSessionManager::new(
        state.config.mcp_max_sessions_global,
        state.config.mcp_max_sessions_per_token,
        Duration::from_secs(state.config.mcp_session_keep_alive_secs),
    ));
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(state.config.mcp_allowed_hosts.clone())
        .with_max_request_body_bytes(MCP_MAX_REQUEST_BODY_BYTES);
    let service = StreamableHttpService::new(
        move || Ok(TurqMcpServer::new_http(state.clone())),
        Arc::clone(&session_manager),
        config,
    );
    (service, session_manager)
}

/// Builds the Axum-compatible `StreamableHttpService` for `/mcp`.
#[must_use]
pub fn build_mcp_http_service(
    state: Arc<AppState>,
) -> StreamableHttpService<TurqMcpServer, BoundedSessionManager> {
    build_mcp_http_service_with_session_manager(state).0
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

/// Extracts a `Bearer <token>` credential from HTTP headers, if present and non-empty.
#[must_use]
pub fn extract_bearer_token(headers: &http::HeaderMap) -> Option<Zeroizing<String>> {
    let raw = headers.get(http::header::AUTHORIZATION)?.to_str().ok()?;
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("Bearer ")
        .or_else(|| trimmed.strip_prefix("bearer "))?;
    let token = rest.trim();
    (!token.is_empty()).then(|| Zeroizing::new(token.to_owned()))
}

fn extract_bearer_from_context(
    ctx: &RequestContext<RoleServer>,
    stdio_fallback: Option<&str>,
) -> Option<Zeroizing<String>> {
    if let Some(parts) = ctx.extensions.get::<http::request::Parts>() {
        return extract_bearer_token(&parts.headers);
    }

    stdio_fallback
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| Zeroizing::new(s.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_tracker_releases_unbound_reservations_and_deduplicates_session_release() {
        let tracker = Arc::new(McpSessionTracker::new(2, 1));

        // Dropping an unbound reservation immediately returns the slot.
        {
            let _res = tracker.try_reserve("tok_a").expect("first reservation");
            assert_eq!(tracker.active_global_count(), 1);
            assert_eq!(
                tracker.try_reserve("tok_a").unwrap_err(),
                McpSessionCapError::TokenFull
            );
        }
        assert_eq!(tracker.active_global_count(), 0);

        // Binding a reservation transfers ownership to the session ID.
        let res_a = tracker.try_reserve("tok_a").expect("tok_a slot");
        let sid_a: SessionId = Arc::from("sess_a");
        tracker.bind_reservation(res_a, sid_a.clone());
        assert_eq!(tracker.session_owner("sess_a").as_deref(), Some("tok_a"));

        let res_b = tracker.try_reserve("tok_b").expect("tok_b slot");
        let sid_b: SessionId = Arc::from("sess_b");
        tracker.bind_reservation(res_b, sid_b.clone());
        assert_eq!(tracker.active_global_count(), 2);

        // Global cap is now full.
        assert_eq!(
            tracker.try_reserve("tok_c").unwrap_err(),
            McpSessionCapError::GlobalFull
        );

        // Releasing the same session twice only decrements once.
        tracker.release_session(&sid_a);
        tracker.release_session(&sid_a);
        assert_eq!(tracker.active_global_count(), 1);
        assert_eq!(tracker.session_owner("sess_a"), None);

        // tok_a can reserve again now.
        let _res_a2 = tracker.try_reserve("tok_a").expect("tok_a slot freed");
        assert_eq!(tracker.active_global_count(), 2);

        tracker.release_session(&sid_b);
        assert_eq!(tracker.active_global_count(), 1);
    }
}
