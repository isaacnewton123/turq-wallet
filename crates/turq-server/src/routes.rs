//! Axum REST API, SSE approval stream, HTTP security headers, and `/mcp` router.

use std::{
    convert::Infallible,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{
        ConnectInfo, DefaultBodyLimit, Extension, FromRequestParts, OriginalUri, Path, Query,
        Request, State,
    },
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use futures::stream::Stream;
use rmcp::transport::streamable_http_server::session::SessionManager;
use serde::{Deserialize, Serialize};
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    limit::RequestBodyLimitLayer,
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use turq_crypto::hash_scoped_token;
use turq_types::{
    validate_c_address, validate_g_address, validate_recipient_address, ApprovalStatus,
    BalanceEntry, ClassicAuditReport, DappEntry, McpErrorCode, StroopAmount, TokenScope,
    NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_CAIP2,
};
use zeroize::Zeroizing;

use crate::{
    auth::{
        decode_user_ml_dsa_pk_hex, resolve_active_wallet_pk, sync_deployed_wallet_pk_from_onchain,
        verify_admin_request, verify_admin_request_with_pk, HEADER_ADDRESS, HEADER_NONCE,
        HEADER_SIGNATURE, HEADER_TIMESTAMP,
    },
    config::{ProxyHeaderMode, ServerConfig},
    dapps::filter_dapps,
    db::{
        str_to_approval_status, ApprovalRecord, ApprovalSummary, NewPairingSessionParams,
        NewScopedTokenParams, PairingClaimOutcome, PairingSessionPublic, PairingStatus,
        ScopedTokenSummary, TurqDb,
    },
    error::AppError,
    mcp::{
        build_mcp_http_service_with_session_manager, extract_bearer_token,
        with_mcp_session_reservation, BoundedSessionManager, McpSessionCapError,
        MCP_MAX_REQUEST_BODY_BYTES,
    },
    state::{stellar_lab_tx_url, AppState},
    xdr_guard::{
        extract_self_rotate_signer_pk, validate_sponsored_xdr, verify_approval_submission_xdr,
        verify_sponsored_wallet_transaction,
    },
};

struct ClientIp(IpAddr);

impl FromRequestParts<Arc<AppState>> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self(resolve_client_ip(
            &parts.headers,
            parts.extensions.get::<ConnectInfo<SocketAddr>>(),
            &state.config,
        )))
    }
}

fn resolve_client_ip(
    headers: &HeaderMap,
    connect_info: Option<&ConnectInfo<SocketAddr>>,
    config: &ServerConfig,
) -> IpAddr {
    let Some(peer_ip) = connect_info.map(|ci| ci.0.ip().to_canonical()) else {
        return IpAddr::V4(Ipv4Addr::LOCALHOST);
    };

    if !config.trust_proxy_headers
        || config.trusted_proxies.is_empty()
        || !config.is_trusted_proxy(peer_ip)
    {
        return peer_ip;
    }

    match config.proxy_header_mode {
        ProxyHeaderMode::CfConnectingIp => {
            let mut values = headers.get_all("cf-connecting-ip").iter();
            let Some(first) = values.next() else {
                return peer_ip;
            };
            if values.next().is_some() {
                return peer_ip;
            }
            first
                .to_str()
                .ok()
                .and_then(|raw| raw.trim().parse::<IpAddr>().ok())
                .map_or(peer_ip, |ip| ip.to_canonical())
        }
        ProxyHeaderMode::XForwardedFor => {
            let header_values: Vec<&str> = match headers
                .get_all("x-forwarded-for")
                .iter()
                .map(|v| v.to_str())
                .collect::<Result<Vec<_>, _>>()
            {
                Ok(values) => values,
                Err(_) => return peer_ip,
            };

            for raw in header_values.into_iter().rev() {
                for entry in raw.rsplit(',') {
                    let trimmed = entry.trim();
                    let Ok(ip) = trimmed.parse::<IpAddr>() else {
                        // Fail closed on malformed or empty entries rather than skipping past untrusted garbage.
                        return peer_ip;
                    };
                    let canonical = ip.to_canonical();
                    if !config.is_trusted_proxy(canonical) {
                        return canonical;
                    }
                }
            }

            peer_ip
        }
    }
}

const HEADER_MCP_SESSION_ID: &str = "mcp-session-id";

#[derive(Clone)]
struct McpHttpGuardState {
    app: Arc<AppState>,
    session_manager: Arc<BoundedSessionManager>,
}

fn mcp_service_unavailable_response(retry_after_secs: u64, message: &str) -> Response {
    let mut resp = (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": {
                "code": "MCP_SESSION_CAPACITY_EXCEEDED",
                "message": message,
            }
        })),
    )
        .into_response();
    if let Ok(val) = HeaderValue::from_str(&retry_after_secs.max(1).to_string()) {
        resp.headers_mut().insert(header::RETRY_AFTER, val);
    }
    resp
}

async fn mcp_http_guard_middleware(
    State(guard_state): State<McpHttpGuardState>,
    req: Request,
    next: Next,
) -> Response {
    let client_ip = resolve_client_ip(
        req.headers(),
        req.extensions().get::<ConnectInfo<SocketAddr>>(),
        &guard_state.app.config,
    );
    if let Err(err) = guard_state.app.rate_limiter.check_mcp(client_ip) {
        return err.into_response();
    }

    let Some(raw_bearer) = extract_bearer_token(req.headers()) else {
        return AppError::from_mcp(
            McpErrorCode::Unauthorized,
            "missing Authorization: Bearer turq_tok_... header",
        )
        .into_response();
    };

    let token = match guard_state
        .app
        .db
        .authenticate_bearer_token(&raw_bearer)
        .await
    {
        Ok(tok) => tok,
        Err(code) => {
            return AppError::from_mcp(code, "invalid or unrecognized turq_tok_... agent token")
                .into_response();
        }
    };

    let session_id_header = req
        .headers()
        .get(HEADER_MCP_SESSION_ID)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if token.revoked_at.is_some() {
        if let Some(ref sid) = session_id_header {
            if guard_state
                .session_manager
                .tracker()
                .session_owner(sid)
                .as_deref()
                == Some(token.token_id.as_str())
            {
                let sid_arc: Arc<str> = Arc::from(sid.as_str());
                let _ = guard_state.session_manager.close_session(&sid_arc).await;
            }
        }
        return AppError::from_mcp(
            McpErrorCode::TokenRevoked,
            "agent token has been revoked by the wallet owner",
        )
        .into_response();
    }

    if token.is_expired_at(Utc::now()) {
        if let Some(ref sid) = session_id_header {
            if guard_state
                .session_manager
                .tracker()
                .session_owner(sid)
                .as_deref()
                == Some(token.token_id.as_str())
            {
                let sid_arc: Arc<str> = Arc::from(sid.as_str());
                let _ = guard_state.session_manager.close_session(&sid_arc).await;
            }
        }
        return AppError::from_mcp(McpErrorCode::TokenExpired, "agent token TTL has expired")
            .into_response();
    }

    if let Some(ref sid) = session_id_header {
        if let Some(owner_token_id) = guard_state.session_manager.tracker().session_owner(sid) {
            if owner_token_id != token.token_id {
                return AppError::from_mcp(
                    McpErrorCode::Unauthorized,
                    "MCP session does not belong to the authenticated agent token",
                )
                .into_response();
            }
        }
        return next.run(req).await;
    }

    if req.method() == Method::POST {
        let reservation = match guard_state
            .session_manager
            .tracker()
            .try_reserve(&token.token_id)
        {
            Ok(res) => res,
            Err(McpSessionCapError::GlobalFull) => {
                return mcp_service_unavailable_response(
                    guard_state.app.config.mcp_session_keep_alive_secs.min(30),
                    "server concurrent MCP session capacity reached; retry shortly",
                );
            }
            Err(McpSessionCapError::TokenFull) => {
                return AppError::RateLimited {
                    retry_after_secs: guard_state
                        .app
                        .config
                        .mcp_session_keep_alive_secs
                        .clamp(1, 30),
                    message: "per-token concurrent MCP session limit exceeded".to_owned(),
                }
                .into_response();
            }
        };

        return with_mcp_session_reservation(reservation, next.run(req)).await;
    }

    next.run(req).await
}

async fn verify_admin(
    state: &AppState,
    headers: &HeaderMap,
    method: &Method,
    uri: &Uri,
    raw_body: &[u8],
    expected_c_address: Option<&str>,
) -> Result<String, AppError> {
    verify_admin_request(
        &state.db,
        &state.rpc,
        headers,
        method,
        uri,
        raw_body,
        expected_c_address,
    )
    .await
}

async fn verify_wallet_read_admin(
    state: &AppState,
    headers: &HeaderMap,
    method: &Method,
    uri: &Uri,
    c_address: &str,
) -> Result<(), AppError> {
    validate_c_address(c_address)?;
    verify_admin(state, headers, method, uri, &[], Some(c_address)).await?;
    Ok(())
}

/// Builds the Axum router serving the REST/SSE API and `/mcp`.
pub fn build_router(state: Arc<AppState>) -> Router {
    let (mcp_service, mcp_session_manager) =
        build_mcp_http_service_with_session_manager(state.clone());

    let cors = build_cors_layer(&state.config);
    let mcp_guard_state = McpHttpGuardState {
        app: state.clone(),
        session_manager: mcp_session_manager,
    };

    let mcp_router = Router::new()
        .route_service("/mcp", mcp_service)
        .layer(middleware::from_fn_with_state(
            mcp_guard_state,
            mcp_http_guard_middleware,
        ))
        .layer(RequestBodyLimitLayer::new(MCP_MAX_REQUEST_BODY_BYTES))
        .layer(DefaultBodyLimit::max(MCP_MAX_REQUEST_BODY_BYTES));

    let health_cache: HealthCache = Arc::new(tokio::sync::Mutex::new(None));

    let api = Router::new()
        .route(
            "/api/v1/health",
            get(health_handler).layer(Extension(health_cache)),
        )
        .route("/api/v1/accounts/deploy", post(deploy_account_handler))
        .route(
            "/api/v1/accounts/{c_address}/fund",
            post(fund_account_handler),
        )
        .route("/api/v1/accounts/{c_address}", get(get_account_handler))
        .route(
            "/api/v1/accounts/{c_address}/activity",
            get(get_account_activity_handler),
        )
        .route("/api/v1/tx/prepare", post(prepare_tx_handler))
        .route("/api/v1/tx/sponsor", post(sponsor_tx_handler))
        .route("/api/v1/audit/{g_address}", get(audit_account_handler))
        .route("/api/v1/dapps", get(list_dapps_handler))
        .route("/api/v1/tokens", post(create_token_handler))
        .route(
            "/api/v1/tokens/{target}",
            get(list_tokens_handler).delete(revoke_token_handler),
        )
        .route("/api/v1/approvals/{target}", get(list_approvals_handler))
        .route(
            "/api/v1/approvals/{target}/stream",
            get(approval_stream_handler),
        )
        .route(
            "/api/v1/approvals/item/{approval_id}",
            get(get_approval_item_handler),
        )
        .route(
            "/api/v1/approvals/{target}/submit",
            post(submit_approval_handler),
        )
        .route(
            "/api/v1/approvals/{target}/reject",
            post(reject_approval_handler),
        )
        .route(
            "/api/v1/wallets/{c_address}/freeze",
            post(freeze_wallet_handler),
        )
        .route("/api/v1/pairing/start", post(start_pairing_handler))
        .route("/api/v1/pairing/{pairing_id}", get(get_pairing_handler))
        .route(
            "/api/v1/pairing/{pairing_id}/approve",
            post(approve_pairing_handler),
        )
        .route(
            "/api/v1/pairing/{pairing_id}/reject",
            post(reject_pairing_handler),
        )
        .route(
            "/api/v1/pairing/{pairing_id}/poll",
            post(poll_pairing_handler),
        )
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(state);

    Router::new()
        .merge(api)
        .merge(mcp_router)
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'none'"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
}

fn is_allowed_cors_origin(origin: &str, config: &crate::config::ServerConfig) -> bool {
    let normalized = origin.trim_end_matches('/');
    let wallet_origin = config.wallet_web_url.trim_end_matches('/');

    if normalized == wallet_origin
        || matches!(
            normalized,
            "https://app.turqwallet.xyz"
                | "https://pulse.turqwallet.xyz"
                | "https://docs.turqwallet.xyz"
                | "https://turqwallet.xyz"
                | "https://www.turqwallet.xyz"
                | "http://localhost"
                | "http://127.0.0.1"
        )
        || config
            .cors_origins
            .iter()
            .any(|allowed| allowed.trim_end_matches('/') == normalized)
    {
        return true;
    }

    if normalized.starts_with("http://localhost:") || normalized.starts_with("http://127.0.0.1:") {
        return true;
    }

    if let Some(ext_id) = normalized.strip_prefix("chrome-extension://") {
        return !ext_id.is_empty() && !ext_id.contains('/');
    }
    if let Some(ext_id) = normalized.strip_prefix("moz-extension://") {
        return !ext_id.is_empty() && !ext_id.contains('/');
    }

    false
}

fn build_cors_layer(config: &crate::config::ServerConfig) -> CorsLayer {
    let cfg = config.clone();

    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin: &HeaderValue, _| {
            origin
                .to_str()
                .ok()
                .is_some_and(|raw| is_allowed_cors_origin(raw, &cfg))
        }))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::HeaderName::from_static(HEADER_ADDRESS),
            header::HeaderName::from_static(HEADER_TIMESTAMP),
            header::HeaderName::from_static(HEADER_NONCE),
            header::HeaderName::from_static(HEADER_SIGNATURE),
        ])
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    network: &'static str,
    rpc_healthy: bool,
    protocol_version: Option<u32>,
    latest_ledger: Option<u32>,
    relayer_address: String,
    relayer_balance_stroops: Option<StroopAmount>,
    factory_contract_id: Option<String>,
    pulse_contract_id: Option<String>,
}

#[derive(Debug, Clone)]
struct CachedHealthSnapshot {
    fetched_at: Instant,
    rpc_healthy: bool,
    protocol_version: Option<u32>,
    latest_ledger: Option<u32>,
    relayer_balance_stroops: Option<StroopAmount>,
}

type HealthCache = Arc<tokio::sync::Mutex<Option<CachedHealthSnapshot>>>;

async fn fetch_upstream_health_snapshot(state: &AppState) -> CachedHealthSnapshot {
    let (rpc_health_res, latest_res, relayer_status_res) = tokio::join!(
        state.rpc.get_health(),
        state.rpc.get_latest_ledger(),
        state.relayer.relayer_status(),
    );

    let rpc_health = rpc_health_res.ok();
    let latest = latest_res.ok();
    let relayer_bal = relayer_status_res.ok().flatten().map(|(_, bal)| bal);

    CachedHealthSnapshot {
        fetched_at: Instant::now(),
        rpc_healthy: rpc_health
            .as_ref()
            .is_some_and(|h| h.status.eq_ignore_ascii_case("healthy")),
        protocol_version: latest.as_ref().map(|l| l.protocol_version),
        latest_ledger: latest
            .map(|l| l.sequence)
            .or_else(|| rpc_health.and_then(|h| h.latest_ledger)),
        relayer_balance_stroops: relayer_bal,
    }
}

async fn health_handler(
    State(state): State<Arc<AppState>>,
    Extension(health_cache): Extension<HealthCache>,
    ClientIp(ip): ClientIp,
) -> Result<Json<HealthResponse>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;

    let cache_ttl = Duration::from_secs(state.config.health_cache_ttl_secs);
    let snapshot = if cache_ttl.is_zero() {
        fetch_upstream_health_snapshot(&state).await
    } else {
        let mut cache_guard = health_cache.lock().await;
        if let Some(cached) = cache_guard
            .as_ref()
            .filter(|snap| snap.fetched_at.elapsed() < cache_ttl)
        {
            cached.clone()
        } else {
            let fresh = fetch_upstream_health_snapshot(&state).await;
            *cache_guard = Some(fresh.clone());
            fresh
        }
    };

    let (factory_id_res, pulse_id_res) = tokio::join!(
        state.relayer.current_factory_id(),
        state.relayer.current_pulse_id(),
    );
    let factory_contract_id = factory_id_res.ok().flatten();
    let pulse_contract_id = pulse_id_res.ok().flatten();

    Ok(Json(HealthResponse {
        status: "ok",
        network: STELLAR_TESTNET_CAIP2,
        rpc_healthy: snapshot.rpc_healthy,
        protocol_version: snapshot.protocol_version,
        latest_ledger: snapshot.latest_ledger,
        relayer_address: state.relayer.g_address().to_owned(),
        relayer_balance_stroops: snapshot.relayer_balance_stroops,
        factory_contract_id,
        pulse_contract_id,
    }))
}

#[derive(Deserialize)]
struct DeployAccountRequest {
    ml_dsa_public_key_hex: String,
}

#[derive(Serialize)]
struct DeployAccountResponse {
    c_address: String,
    deployed: bool,
    already_deployed: bool,
    tx_hash: Option<String>,
    factory_contract_id: String,
}

async fn deploy_account_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Json(req): Json<DeployAccountRequest>,
) -> Result<Json<DeployAccountResponse>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;
    let pk_arr = decode_user_ml_dsa_pk_hex(&req.ml_dsa_public_key_hex)?;

    // Reject deploy-rate-limited callers before issuing any outbound Soroban RPC preflight
    // unless this account is already registered locally (preserving idempotent retries).
    if let Err(rate_limit_err) = state.rate_limiter.peek_deploy(ip) {
        if !state.relayer.is_account_locally_registered(&pk_arr).await? {
            return Err(rate_limit_err);
        }
    }

    let preflight = state.relayer.preflight_deploy_account(&pk_arr).await?;

    if let Some(prefetched) = preflight.already_deployed {
        sync_deployed_wallet_pk_from_onchain(
            &state.db,
            &preflight.c_address,
            &prefetched.owner_pk,
            prefetched.pk_sync_generation,
        )
        .await?;
        return Ok(Json(DeployAccountResponse {
            c_address: preflight.c_address,
            deployed: true,
            already_deployed: true,
            tx_hash: None,
            factory_contract_id: preflight.factory_contract_id,
        }));
    }

    // Only enforce rate limits when a fresh on-chain Testnet deployment fee will be paid.
    state.rate_limiter.check_deploy(ip)?;
    let outcome = state
        .relayer
        .deploy_resolved_account(&pk_arr, preflight.c_address, preflight.factory_contract_id)
        .await?;
    if let Some(ref tx_hash) = outcome.tx_hash {
        let meta = serde_json::json!({
            "factory_contract_id": outcome.factory_contract_id,
        })
        .to_string();
        if let Err(err) = state
            .db
            .insert_activity_log(
                &outcome.c_address,
                "owner",
                "deploy",
                Some(tx_hash),
                Some("0"),
                &meta,
            )
            .await
        {
            tracing::warn!(error = %err, c_address = %outcome.c_address, "failed recording deploy activity_log");
        }
    }
    Ok(Json(DeployAccountResponse {
        c_address: outcome.c_address,
        deployed: outcome.deployed,
        already_deployed: outcome.already_deployed,
        tx_hash: outcome.tx_hash,
        factory_contract_id: outcome.factory_contract_id,
    }))
}

#[derive(Serialize)]
struct FundAccountResponse {
    c_address: String,
    asset_sac: &'static str,
    amount_stroops: StroopAmount,
    tx_hash: String,
    ledger: u32,
}

async fn fund_account_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Path(c_address): Path<String>,
) -> Result<Json<FundAccountResponse>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;
    validate_c_address(&c_address)?;
    if state.db.get_wallet(&c_address).await?.is_none() {
        return Err(AppError::not_found(
            "ACCOUNT_NOT_DEPLOYED",
            "smart account must be deployed via Turq before requesting Testnet XLM faucet funding",
        ));
    }
    state.rate_limiter.peek_fund(ip, &c_address)?;
    if !state.rpc.is_contract_deployed(&c_address).await? {
        return Err(AppError::not_found(
            "ACCOUNT_NOT_DEPLOYED",
            "smart account must be deployed via Turq before requesting Testnet XLM faucet funding",
        ));
    }
    state.rate_limiter.check_fund(ip, &c_address)?;
    let (receipt, amount) = state.relayer.fund_smart_account_faucet(&c_address).await?;
    let meta = serde_json::json!({
        "asset_sac": NATIVE_XLM_SAC_TESTNET,
        "symbol": "XLM",
        "ledger": receipt.ledger,
        "counterparty": state.relayer.g_address(),
    })
    .to_string();
    if let Err(err) = state
        .db
        .insert_activity_log(
            &c_address,
            "faucet",
            "faucet",
            Some(&receipt.tx_hash),
            Some(&amount.to_string()),
            &meta,
        )
        .await
    {
        tracing::warn!(error = %err, c_address = %c_address, "failed recording faucet activity_log");
    }
    Ok(Json(FundAccountResponse {
        c_address,
        asset_sac: NATIVE_XLM_SAC_TESTNET,
        amount_stroops: amount,
        tx_hash: receipt.tx_hash,
        ledger: receipt.ledger,
    }))
}

#[derive(Serialize)]
struct AccountInfoResponse {
    c_address: String,
    network: &'static str,
    deployed: bool,
    is_frozen: bool,
    ml_dsa_public_key_hex: Option<String>,
    max_per_tx_stroops: Option<StroopAmount>,
    balances: Vec<BalanceEntry>,
}

async fn get_account_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Path(c_address): Path<String>,
) -> Result<Json<AccountInfoResponse>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;
    validate_c_address(&c_address)?;
    let (overview, wallet, max_per_tx_stroops) = state.fetch_account_snapshot(&c_address).await?;

    Ok(Json(AccountInfoResponse {
        c_address: overview.c_address,
        network: STELLAR_TESTNET_CAIP2,
        deployed: overview.deployed,
        is_frozen: overview.is_frozen,
        ml_dsa_public_key_hex: wallet.map(|w| w.ml_dsa_pk_hex),
        max_per_tx_stroops,
        balances: overview.balances,
    }))
}

#[derive(Deserialize)]
struct AccountActivityQuery {
    limit: Option<usize>,
}

#[derive(Serialize)]
struct AccountActivityResponse {
    c_address: String,
    items: Vec<turq_types::WalletActivityItem>,
}

async fn get_account_activity_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Path(c_address): Path<String>,
    Query(query): Query<AccountActivityQuery>,
) -> Result<Json<AccountActivityResponse>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;
    validate_c_address(&c_address)?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let items = crate::activity::fetch_wallet_activity(&state, &c_address, limit).await?;
    Ok(Json(AccountActivityResponse { c_address, items }))
}

#[derive(Deserialize)]
struct PrepareTxRequest {
    contract_id: String,
    method: String,
    #[serde(default)]
    args: Vec<turq_types::ContractCallArg>,
}

#[derive(Serialize)]
struct PrepareTxResponse {
    unsigned_tx_xdr: String,
    latest_ledger: u32,
}

async fn prepare_tx_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Json(req): Json<PrepareTxRequest>,
) -> Result<Json<PrepareTxResponse>, AppError> {
    state.rate_limiter.check_prepare(ip)?;
    validate_c_address(&req.contract_id)?;
    let method = req.method.trim();
    if method.is_empty() || method.len() > 32 {
        return Err(AppError::invalid_input(
            "method must be 1 to 32 ASCII characters",
        ));
    }
    let encoded_args = crate::tx_builder::encode_contract_call_args(&req.args)?;
    let (unsigned_tx_xdr, latest_ledger) = state
        .relayer
        .prepare_recording_proposal_xdr(&req.contract_id, method, encoded_args)
        .await
        .map_err(|code| AppError::from_mcp(code, "Soroban Recording Mode simulation failed"))?;
    crate::xdr_guard::validate_sponsored_xdr(&unsigned_tx_xdr, &state.relayer.public_key_bytes())?;
    Ok(Json(PrepareTxResponse {
        unsigned_tx_xdr,
        latest_ledger,
    }))
}

#[derive(Deserialize)]
struct SponsorTxRequest {
    #[serde(alias = "signed_xdr")]
    signed_tx_xdr: String,
}

#[derive(Serialize)]
struct SponsorTxResponse {
    tx_hash: String,
    status: &'static str,
    ledger: u32,
    fee_stroops: u32,
    stellar_lab_url: String,
}

async fn sponsor_tx_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    raw_body: Bytes,
) -> Result<Json<SponsorTxResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;

    let req: SponsorTxRequest = serde_json::from_slice(&raw_body)
        .map_err(|e| AppError::invalid_input(format!("invalid sponsor tx JSON: {e}")))?;

    let verified = verify_sponsored_wallet_transaction(
        &state.db,
        &state.rpc,
        &req.signed_tx_xdr,
        &state.config.network_passphrase,
        &state.relayer.public_key_bytes(),
    )
    .await?;

    if verified.requires_admin_proof {
        verify_admin(
            &state,
            &headers,
            &method,
            &uri,
            &raw_body,
            Some(&verified.c_address),
        )
        .await?;

        if verified.is_frozen {
            return Err(AppError::forbidden(
                "WALLET_FROZEN",
                "cannot sponsor footprint operation while Emergency Freeze is active",
            ));
        }
    }

    let c_address = verified.c_address;
    state.rate_limiter.check_sponsor(ip, &c_address)?;
    let receipt = state.relayer.sponsor_and_submit(&req.signed_tx_xdr).await?;

    if let Some(rotated_pk) = extract_self_rotate_signer_pk(&req.signed_tx_xdr, &c_address) {
        let effective_pk = match state.rpc.get_account_owner_pk(&c_address).await {
            Ok(Some(onchain_pk)) => onchain_pk,
            Ok(None) => {
                tracing::warn!(
                    c_address = %c_address,
                    tx_hash = %receipt.tx_hash,
                    "on-chain OwnerPk absent immediately after settled rotate_signer; using settled tx arg"
                );
                rotated_pk
            }
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    c_address = %c_address,
                    tx_hash = %receipt.tx_hash,
                    "RPC read failed immediately after settled rotate_signer; using settled tx arg"
                );
                rotated_pk
            }
        };
        let sync_lock = state.db.pk_sync_lock(&c_address).await;
        let _sync_guard = sync_lock.lock().await;
        state
            .db
            .update_wallet_pk(&c_address, &hex::encode(effective_pk))
            .await?;
    }
    let factory_id = state.relayer.current_factory_id().await.ok().flatten();
    let pulse_id = state.relayer.current_pulse_id().await.ok().flatten();
    if let Some(parsed) = crate::activity::parse_signed_tx_activity(
        &req.signed_tx_xdr,
        &c_address,
        state.relayer.g_address(),
        factory_id.as_deref(),
        pulse_id.as_deref(),
    ) {
        let meta = serde_json::json!({
            "kind": parsed.kind,
            "direction": parsed.direction,
            "summary": parsed.summary,
            "asset_sac": parsed.asset_sac,
            "symbol": parsed.symbol,
            "contract_id": parsed.contract_id,
            "method": parsed.method,
            "counterparty": parsed.counterparty,
            "ledger": receipt.ledger,
        })
        .to_string();
        if let Err(err) = state
            .db
            .insert_activity_log(
                &c_address,
                "owner",
                "sponsored_tx",
                Some(&receipt.tx_hash),
                Some(&parsed.amount_stroops.to_string()),
                &meta,
            )
            .await
        {
            tracing::warn!(error = %err, c_address = %c_address, "failed recording sponsored_tx activity_log");
        }
    }
    let stellar_lab_url = stellar_lab_tx_url(&receipt.tx_hash);
    Ok(Json(SponsorTxResponse {
        tx_hash: receipt.tx_hash,
        status: "SUCCESS",
        ledger: receipt.ledger,
        fee_stroops: receipt.fee_stroops,
        stellar_lab_url,
    }))
}

async fn audit_account_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Path(g_address): Path<String>,
) -> Result<Json<ClassicAuditReport>, AppError> {
    state.rate_limiter.check_public_rpc(ip)?;
    validate_g_address(&g_address)?;
    let report = state.auditor.audit(&g_address).await?;
    Ok(Json(report))
}

#[derive(Deserialize)]
struct DappsQuery {
    category: Option<String>,
}

#[derive(Serialize)]
struct DappsResponse {
    dapps: Vec<DappEntry>,
}

async fn list_dapps_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<DappsQuery>,
) -> Result<Json<DappsResponse>, AppError> {
    let pulse_id = state.relayer.current_pulse_id().await.ok().flatten();
    let dapps = filter_dapps(pulse_id.as_deref(), query.category.as_deref())
        .map_err(|code| AppError::from_mcp(code, "unsupported dApp category filter"))?;
    Ok(Json(DappsResponse { dapps }))
}

#[derive(Deserialize)]
struct ScopedTokenPolicyRequest {
    c_address: String,
    scopes: Vec<TokenScope>,
    per_tx_limit_stroops: StroopAmount,
    daily_limit_stroops: StroopAmount,
    #[serde(default)]
    allowed_recipients: Vec<String>,
    #[serde(default)]
    allowed_contracts: Vec<String>,
    ttl_seconds: u64,
}

impl ScopedTokenPolicyRequest {
    fn validate(&self) -> Result<(), AppError> {
        validate_c_address(&self.c_address)?;
        validate_allowlists(&self.allowed_recipients, &self.allowed_contracts)?;
        Ok(())
    }

    fn into_new_token_params(self, label: String) -> NewScopedTokenParams {
        NewScopedTokenParams {
            c_address: self.c_address,
            label,
            scopes: self.scopes,
            per_tx_limit_stroops: self.per_tx_limit_stroops,
            daily_limit_stroops: self.daily_limit_stroops,
            allowed_recipients: self.allowed_recipients,
            allowed_contracts: self.allowed_contracts,
            ttl_seconds: self.ttl_seconds,
        }
    }
}

#[derive(Deserialize)]
struct CreateTokenRequest {
    label: String,
    #[serde(flatten)]
    policy: ScopedTokenPolicyRequest,
}

#[derive(Serialize)]
struct CreateTokenResponse {
    token: ScopedTokenSummary,
    raw_token: String,
}

async fn create_token_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    raw_body: Bytes,
) -> Result<Json<CreateTokenResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;

    let req: CreateTokenRequest = serde_json::from_slice(&raw_body)
        .map_err(|e| AppError::invalid_input(format!("invalid create token JSON: {e}")))?;

    req.policy.validate()?;

    verify_admin(
        &state,
        &headers,
        &method,
        &uri,
        &raw_body,
        Some(&req.policy.c_address),
    )
    .await?;

    let (raw_token, token_hash_hex) = generate_scoped_bearer_token()?;
    let summary = state
        .db
        .create_scoped_token(req.policy.into_new_token_params(req.label), &token_hash_hex)
        .await?;

    Ok(Json(CreateTokenResponse {
        token: summary,
        raw_token: (*raw_token).clone(),
    }))
}

#[derive(Serialize)]
struct ListTokensResponse {
    tokens: Vec<ScopedTokenSummary>,
}

async fn list_tokens_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(c_address): Path<String>,
) -> Result<Json<ListTokensResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    verify_wallet_read_admin(&state, &headers, &method, &uri, &c_address).await?;
    let tokens = state.db.list_tokens_for_wallet(&c_address).await?;
    Ok(Json(ListTokensResponse { tokens }))
}

#[derive(Serialize)]
struct RevokeTokenResponse {
    token_id: String,
    revoked: bool,
    cancelled_approvals: usize,
}

async fn revoke_token_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(token_id): Path<String>,
) -> Result<Json<RevokeTokenResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    let owner_c_address = verify_admin(&state, &headers, &method, &uri, &[], None).await?;
    let cancelled = state.db.revoke_token(&owner_c_address, &token_id).await?;
    let count = cancelled.len();
    for rec in cancelled {
        state.emit_approval_event(&rec);
    }
    Ok(Json(RevokeTokenResponse {
        token_id,
        revoked: true,
        cancelled_approvals: count,
    }))
}

#[derive(Deserialize)]
struct ApprovalsQuery {
    status: Option<String>,
    limit: Option<u32>,
}

#[derive(Serialize)]
struct ListApprovalsResponse {
    approvals: Vec<ApprovalSummary>,
}

async fn list_approvals_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(c_address): Path<String>,
    Query(query): Query<ApprovalsQuery>,
) -> Result<Json<ListApprovalsResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    verify_wallet_read_admin(&state, &headers, &method, &uri, &c_address).await?;
    let status_filter = match query.status.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(str_to_approval_status(raw.trim())?),
        _ => None,
    };
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let approvals = state
        .db
        .list_approval_summaries_for_wallet(&c_address, status_filter, limit)
        .await?;
    Ok(Json(ListApprovalsResponse { approvals }))
}

async fn approval_stream_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(c_address): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    verify_wallet_read_admin(&state, &headers, &method, &uri, &c_address).await?;
    let rx = state.sse_tx.subscribe();

    let initial = tokio_stream::once(Ok(Event::default()
        .event("connected")
        .data(serde_json::json!({ "c_address": c_address }).to_string())));

    let updates = BroadcastStream::new(rx).filter_map(move |item| match item {
        Ok(ev) if ev.c_address == c_address => {
            let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_owned());
            Some(Ok(Event::default().event("approval").data(data)))
        }
        _ => None,
    });

    let stream = initial.chain(updates);
    Ok(Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    ))
}

#[derive(Serialize)]
struct ApprovalItemResponse {
    #[serde(flatten)]
    approval: ApprovalRecord,
    ml_dsa_pk_hex: String,
    network_passphrase: String,
}

async fn get_approval_item_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(approval_id): Path<String>,
) -> Result<Json<ApprovalItemResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    let verified =
        verify_admin_request_with_pk(&state.db, &state.rpc, &headers, &method, &uri, &[], None)
            .await?;

    let rec = state
        .db
        .get_approval(&approval_id)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "approval request not found"))?;

    if rec.c_address != verified.c_address {
        return Err(AppError::not_found(
            "NOT_FOUND",
            "approval request not found",
        ));
    }

    let ml_dsa_pk_hex = hex::encode(verified.owner_pk);

    Ok(Json(ApprovalItemResponse {
        approval: rec,
        ml_dsa_pk_hex,
        network_passphrase: state.config.network_passphrase.clone(),
    }))
}

#[derive(Deserialize)]
struct SubmitApprovalRequest {
    signed_tx_xdr: String,
}

#[derive(Serialize)]
struct SubmitApprovalResponse {
    approval: ApprovalRecord,
    stellar_lab_url: String,
}

async fn load_submittable_approval(
    db: &TurqDb,
    approval_id: &str,
) -> Result<ApprovalRecord, AppError> {
    let rec = db
        .get_approval(approval_id)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "approval request not found"))?;

    if rec.status != ApprovalStatus::PendingApproval {
        return Err(AppError::conflict(
            "APPROVAL_NOT_PENDING",
            format!("approval request is in non-pending status {:?}", rec.status),
        ));
    }

    let wallet = db
        .get_wallet(&rec.c_address)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "wallet not found"))?;
    if wallet.is_frozen {
        return Err(AppError::forbidden(
            "WALLET_FROZEN",
            "cannot submit approval while Emergency Freeze is active",
        ));
    }
    if db.is_token_revoked(&rec.token_id).await? {
        return Err(AppError::forbidden(
            "TOKEN_REVOKED",
            "cannot submit approval created by a revoked agent token",
        ));
    }

    Ok(rec)
}

async fn submit_approval_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Path(approval_id): Path<String>,
    Json(req): Json<SubmitApprovalRequest>,
) -> Result<Json<SubmitApprovalResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    let _in_flight = state.db.try_claim_approval_in_flight(&approval_id)?;

    let initial_rec = load_submittable_approval(&state.db, &approval_id).await?;

    // Validate XDR structure and resolve live on-chain OwnerPk before acquiring wallet_lock
    // so wallet_lock is never held across Soroban RPC I/O and malformed XDRs never query RPC.
    validate_sponsored_xdr(&req.signed_tx_xdr, &state.relayer.public_key_bytes())?;
    let pk_arr = resolve_active_wallet_pk(&state.db, &state.rpc, &initial_rec.c_address)
        .await?
        .ok_or_else(|| {
            AppError::unauthorized(
                "WALLET_NOT_DEPLOYED",
                "smart account is not deployed on-chain",
            )
        })?;

    let wallet_lock = state.db.wallet_lock(&initial_rec.c_address).await;
    {
        let _wallet_guard = wallet_lock.lock().await;

        // Re-read after acquiring wallet_lock to observe concurrent freeze/revoke/submit.
        let rec = load_submittable_approval(&state.db, &approval_id).await?;

        verify_approval_submission_xdr(
            &rec.unsigned_xdr,
            &req.signed_tx_xdr,
            &rec.c_address,
            &pk_arr,
            &state.config.network_passphrase,
            &state.relayer.public_key_bytes(),
        )?;

        state.rate_limiter.check_sponsor(ip, &rec.c_address)?;

        // Claim the approval durably under wallet_lock, then release the lock before network I/O.
        let submitting = state
            .db
            .transition_approval(
                &approval_id,
                ApprovalStatus::Submitting,
                None,
                None,
                "owner",
            )
            .await?;
        state.emit_approval_event(&submitting);
    }

    let submit_result = state
        .relayer
        .sponsor_and_submit_for_approval(&req.signed_tx_xdr, &approval_id)
        .await;

    let _wallet_guard = wallet_lock.lock().await;
    match submit_result {
        Ok(receipt) => {
            let stellar_lab_url = stellar_lab_tx_url(&receipt.tx_hash);
            let updated = state
                .db
                .transition_approval(
                    &approval_id,
                    ApprovalStatus::ApprovedSettled,
                    Some(receipt.tx_hash),
                    None,
                    "owner",
                )
                .await?;
            state.emit_approval_event(&updated);
            Ok(Json(SubmitApprovalResponse {
                approval: updated,
                stellar_lab_url,
            }))
        }
        Err(err) => {
            // Only mark FAILED_ONCHAIN for on-chain/simulation rejections or post-broadcast errors
            // (where tx_hash was already persisted before sendTransaction). Retryable pre-broadcast
            // errors safely revert SUBMITTING -> PENDING_APPROVAL.
            let was_broadcast = state
                .db
                .get_approval(&approval_id)
                .await
                .ok()
                .flatten()
                .is_some_and(|r| r.tx_hash.is_some());

            if matches!(err, AppError::Unprocessable { .. }) || was_broadcast {
                if let Ok(updated) = state
                    .db
                    .transition_approval(
                        &approval_id,
                        ApprovalStatus::FailedOnchain,
                        None,
                        Some(err.to_string()),
                        "owner",
                    )
                    .await
                {
                    state.emit_approval_event(&updated);
                }
            } else if let Ok(reverted) = state
                .db
                .transition_approval(
                    &approval_id,
                    ApprovalStatus::PendingApproval,
                    None,
                    None,
                    "system",
                )
                .await
            {
                // If the wallet was frozen or the token was revoked while the pre-broadcast call
                // was in flight, immediately cancel the reverted approval instead of leaving it pending.
                let wallet_frozen = state
                    .db
                    .get_wallet(&reverted.c_address)
                    .await
                    .ok()
                    .flatten()
                    .is_some_and(|w| w.is_frozen);
                let token_revoked = state
                    .db
                    .is_token_revoked(&reverted.token_id)
                    .await
                    .unwrap_or(false);
                if wallet_frozen || token_revoked {
                    let cancel_reason = if wallet_frozen {
                        "cancelled due to emergency wallet freeze"
                    } else {
                        "scoped agent token was revoked by wallet owner"
                    };
                    if let Ok(cancelled) = state
                        .db
                        .transition_approval(
                            &approval_id,
                            ApprovalStatus::CancelledByFreeze,
                            None,
                            Some(cancel_reason.to_owned()),
                            "system",
                        )
                        .await
                    {
                        state.emit_approval_event(&cancelled);
                    }
                } else {
                    state.emit_approval_event(&reverted);
                }
            }
            Err(err)
        }
    }
}

#[derive(Deserialize, Default)]
struct RejectApprovalRequest {
    #[serde(default)]
    reason: Option<String>,
}

async fn reject_approval_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(approval_id): Path<String>,
    raw_body: Bytes,
) -> Result<Json<ApprovalRecord>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;

    let req: RejectApprovalRequest = if raw_body.is_empty() {
        RejectApprovalRequest::default()
    } else {
        serde_json::from_slice(&raw_body)
            .map_err(|e| AppError::invalid_input(format!("invalid reject JSON: {e}")))?
    };

    let existing = state
        .db
        .get_approval(&approval_id)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "approval request not found"))?;

    verify_admin(
        &state,
        &headers,
        &method,
        &uri,
        &raw_body,
        Some(&existing.c_address),
    )
    .await?;

    let reason = req
        .reason
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "rejected by wallet owner".to_owned());

    let wallet_lock = state.db.wallet_lock(&existing.c_address).await;
    let _wallet_guard = wallet_lock.lock().await;

    let updated = state
        .db
        .transition_approval(
            &approval_id,
            ApprovalStatus::Rejected,
            None,
            Some(reason),
            "owner",
        )
        .await?;
    state.emit_approval_event(&updated);
    Ok(Json(updated))
}

#[derive(Deserialize)]
struct FreezeWalletRequest {
    is_frozen: bool,
    #[serde(default)]
    tx_hash: Option<String>,
}

#[derive(Serialize)]
struct FreezeWalletResponse {
    c_address: String,
    is_frozen: bool,
    cancelled_approvals: usize,
}

async fn freeze_wallet_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(c_address): Path<String>,
    raw_body: Bytes,
) -> Result<Json<FreezeWalletResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;
    validate_c_address(&c_address)?;
    let req: FreezeWalletRequest = serde_json::from_slice(&raw_body)
        .map_err(|e| AppError::invalid_input(format!("invalid freeze wallet JSON: {e}")))?;

    verify_admin(&state, &headers, &method, &uri, &raw_body, Some(&c_address)).await?;

    let cancelled = state
        .db
        .set_wallet_frozen(&c_address, req.is_frozen, req.tx_hash.as_deref())
        .await?;
    let count = cancelled.len();
    for rec in cancelled {
        state.emit_approval_event(&rec);
    }

    Ok(Json(FreezeWalletResponse {
        c_address,
        is_frozen: req.is_frozen,
        cancelled_approvals: count,
    }))
}

const DEFAULT_PAIRING_TTL_SECS: u64 = 600;
const DEFAULT_PAIRING_TOKEN_TTL_SECS: u64 = 86_400;
const DEFAULT_PAIRING_PER_TX_STROOPS: i128 = 250_000_000; // 25 XLM
const DEFAULT_PAIRING_DAILY_STROOPS: i128 = 1_000_000_000; // 100 XLM

fn default_pairing_scopes() -> Vec<TokenScope> {
    vec![
        TokenScope::ReadBalances,
        TokenScope::ReadPolicy,
        TokenScope::ReadAudit,
        TokenScope::ReadDapps,
        TokenScope::ReadActivity,
        TokenScope::ProposeTransfer,
        TokenScope::ProposeContractCall,
    ]
}

fn validate_allowlists(
    allowed_recipients: &[String],
    allowed_contracts: &[String],
) -> Result<(), AppError> {
    for r in allowed_recipients {
        validate_recipient_address(r)?;
    }
    for c in allowed_contracts {
        validate_c_address(c)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct StartPairingRequest {
    client_name: String,
    #[serde(default)]
    client_type: Option<String>,
    #[serde(default)]
    requested_scopes: Option<Vec<TokenScope>>,
    #[serde(default)]
    requested_per_tx_limit_stroops: Option<StroopAmount>,
    #[serde(default)]
    requested_daily_limit_stroops: Option<StroopAmount>,
    #[serde(default)]
    requested_ttl_seconds: Option<u64>,
}

#[derive(Serialize)]
struct StartPairingResponse {
    pairing_id: String,
    user_code: String,
    poll_secret: String,
    verification_url: String,
    poll_interval_secs: u64,
    expires_at: String,
}

async fn start_pairing_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    Json(req): Json<StartPairingRequest>,
) -> Result<Json<StartPairingResponse>, AppError> {
    state.rate_limiter.check_pairing(ip)?;

    let client_name = req.client_name.trim().to_owned();
    if client_name.is_empty() || client_name.len() > 80 {
        return Err(AppError::invalid_input(
            "client_name must be between 1 and 80 characters",
        ));
    }
    let client_type = req
        .client_type
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.len() > 40 {
                Err(AppError::invalid_input(
                    "client_type must be at most 40 characters",
                ))
            } else {
                Ok(s)
            }
        })
        .transpose()?;

    let scopes = req.requested_scopes.unwrap_or_else(default_pairing_scopes);
    let per_tx = req
        .requested_per_tx_limit_stroops
        .unwrap_or(StroopAmount(DEFAULT_PAIRING_PER_TX_STROOPS));
    let daily = req
        .requested_daily_limit_stroops
        .unwrap_or(StroopAmount(DEFAULT_PAIRING_DAILY_STROOPS));
    let token_ttl = req
        .requested_ttl_seconds
        .unwrap_or(DEFAULT_PAIRING_TOKEN_TTL_SECS);
    if !(60..=2_592_000).contains(&token_ttl) {
        return Err(AppError::invalid_input(
            "requested_ttl_seconds must be between 60 and 2592000",
        ));
    }

    let (user_code, poll_secret, poll_secret_hash) = generate_pairing_secrets()?;
    let pairing = state
        .db
        .create_pairing_session(
            NewPairingSessionParams {
                user_code,
                client_name,
                client_type,
                requested_scopes: scopes,
                requested_per_tx_limit_stroops: per_tx,
                requested_daily_limit_stroops: daily,
                requested_ttl_seconds: token_ttl,
                pairing_ttl_seconds: DEFAULT_PAIRING_TTL_SECS,
            },
            &poll_secret_hash,
        )
        .await?;

    let verification_url = format!(
        "{}/pair/{}?code={}",
        state.config.wallet_web_url.trim_end_matches('/'),
        pairing.pairing_id,
        pairing.user_code
    );

    Ok(Json(StartPairingResponse {
        pairing_id: pairing.pairing_id,
        user_code: pairing.user_code,
        poll_secret: (*poll_secret).clone(),
        verification_url,
        poll_interval_secs: 2,
        expires_at: pairing.expires_at,
    }))
}

async fn get_pairing_handler(
    State(state): State<Arc<AppState>>,
    Path(pairing_id): Path<String>,
) -> Result<Json<PairingSessionPublic>, AppError> {
    let rec = state
        .db
        .get_pairing_session(&pairing_id)
        .await?
        .ok_or_else(|| AppError::not_found("PAIRING_NOT_FOUND", "pairing session not found"))?;
    Ok(Json(rec))
}

#[derive(Deserialize)]
struct ApprovePairingRequest {
    #[serde(default)]
    label: Option<String>,
    #[serde(flatten)]
    policy: ScopedTokenPolicyRequest,
}

#[derive(Serialize)]
struct ApprovePairingResponse {
    pairing: PairingSessionPublic,
    token: ScopedTokenSummary,
}

async fn approve_pairing_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(pairing_id): Path<String>,
    raw_body: Bytes,
) -> Result<Json<ApprovePairingResponse>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;

    let req: ApprovePairingRequest = serde_json::from_slice(&raw_body)
        .map_err(|e| AppError::invalid_input(format!("invalid approve pairing JSON: {e}")))?;

    req.policy.validate()?;

    verify_admin(
        &state,
        &headers,
        &method,
        &uri,
        &raw_body,
        Some(&req.policy.c_address),
    )
    .await?;

    let chosen_label = match req
        .label
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
    {
        Some(label) => label,
        None => {
            let existing = state
                .db
                .get_pairing_session(&pairing_id)
                .await?
                .ok_or_else(|| {
                    AppError::not_found("PAIRING_NOT_FOUND", "pairing session not found")
                })?;
            existing.client_name.chars().take(64).collect()
        }
    };

    let (raw_token, token_hash_hex) = generate_scoped_bearer_token()?;
    let (pairing, token) = state
        .db
        .approve_pairing_session(
            &pairing_id,
            req.policy.into_new_token_params(chosen_label),
            raw_token,
            &token_hash_hex,
        )
        .await?;

    Ok(Json(ApprovePairingResponse { pairing, token }))
}

#[derive(Deserialize, Default)]
struct RejectPairingRequest {
    #[serde(default)]
    reason: Option<String>,
}

async fn reject_pairing_handler(
    State(state): State<Arc<AppState>>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    method: Method,
    OriginalUri(uri): OriginalUri,
    Path(pairing_id): Path<String>,
    raw_body: Bytes,
) -> Result<Json<PairingSessionPublic>, AppError> {
    state.rate_limiter.check_admin_auth(ip)?;

    let req: RejectPairingRequest = if raw_body.is_empty() {
        RejectPairingRequest::default()
    } else {
        serde_json::from_slice(&raw_body)
            .map_err(|e| AppError::invalid_input(format!("invalid reject pairing JSON: {e}")))?
    };

    verify_admin(&state, &headers, &method, &uri, &raw_body, None).await?;
    let updated = state
        .db
        .reject_pairing_session(&pairing_id, req.reason.as_deref())
        .await?;
    Ok(Json(updated))
}

#[derive(Deserialize)]
struct PollPairingRequest {
    poll_secret: String,
}

#[derive(Serialize)]
struct PollPairingResponse {
    status: PairingStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<ScopedTokenSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rejection_reason: Option<String>,
    expires_at: String,
}

impl PollPairingResponse {
    fn with_status(status: PairingStatus, expires_at: String) -> Self {
        Self {
            status,
            raw_token: None,
            token: None,
            c_address: None,
            mcp_url: None,
            rejection_reason: None,
            expires_at,
        }
    }
}

async fn poll_pairing_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(pairing_id): Path<String>,
    Json(req): Json<PollPairingRequest>,
) -> Result<Json<PollPairingResponse>, AppError> {
    if req.poll_secret.trim().is_empty() {
        return Err(AppError::unauthorized(
            "INVALID_POLL_SECRET",
            "poll_secret is required",
        ));
    }
    let outcome = state
        .db
        .poll_pairing_session(&pairing_id, req.poll_secret.trim())
        .await?;

    let resp = match outcome {
        PairingClaimOutcome::Pending { expires_at } => {
            PollPairingResponse::with_status(PairingStatus::Pending, expires_at)
        }
        PairingClaimOutcome::Approved {
            raw_token,
            token,
            c_address,
            expires_at,
        } => PollPairingResponse {
            status: PairingStatus::Approved,
            raw_token: Some((*raw_token).clone()),
            token: Some(*token),
            c_address: Some(c_address),
            mcp_url: Some(derive_mcp_url(&headers, &state.config)),
            rejection_reason: None,
            expires_at,
        },
        PairingClaimOutcome::Claimed { expires_at } => {
            PollPairingResponse::with_status(PairingStatus::Claimed, expires_at)
        }
        PairingClaimOutcome::Rejected { reason, expires_at } => PollPairingResponse {
            rejection_reason: reason,
            ..PollPairingResponse::with_status(PairingStatus::Rejected, expires_at)
        },
        PairingClaimOutcome::Expired { expires_at } => {
            PollPairingResponse::with_status(PairingStatus::Expired, expires_at)
        }
    };
    Ok(Json(resp))
}

fn derive_mcp_url(headers: &HeaderMap, config: &crate::config::ServerConfig) -> String {
    if let Some(public_api_url) = &config.public_api_url {
        return format!("{}/mcp", public_api_url.trim_end_matches('/'));
    }

    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| s.eq_ignore_ascii_case("https"))
        .map_or("http", |_| "https");

    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|h| {
            !h.is_empty()
                && h.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']')
                })
        })
        .unwrap_or(&config.bind_addr);

    format!("{scheme}://{host}/mcp")
}

fn generate_pairing_secrets() -> Result<(String, Zeroizing<String>, String), AppError> {
    const CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    let mut code_bytes = [0u8; 4];
    getrandom::fill(&mut code_bytes)
        .map_err(|e| AppError::Internal(format!("CSPRNG failed generating pairing code: {e}")))?;
    let mut suffix = String::with_capacity(4);
    for b in code_bytes {
        suffix.push(char::from(CODE_ALPHABET[usize::from(b & 31)]));
    }
    let user_code = format!("TRQ-{suffix}");

    let mut secret_bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *secret_bytes).map_err(|e| {
        AppError::Internal(format!("CSPRNG failed generating pairing poll secret: {e}"))
    })?;
    let poll_secret = Zeroizing::new(hex::encode(*secret_bytes));
    let poll_secret_hash = hex::encode(hash_scoped_token(poll_secret.as_str()));

    Ok((user_code, poll_secret, poll_secret_hash))
}

fn generate_scoped_bearer_token() -> Result<(Zeroizing<String>, String), AppError> {
    let mut secret = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut *secret)
        .map_err(|e| AppError::Internal(format!("CSPRNG failed generating scoped token: {e}")))?;
    let secret_hex = Zeroizing::new(hex::encode(*secret));
    let raw_token = Zeroizing::new(format!("turq_tok_{}", secret_hex.as_str()));
    let hash_hex = hex::encode(hash_scoped_token(raw_token.as_str()));
    Ok((raw_token, hash_hex))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_ip_ignores_proxy_headers_unless_explicitly_trusted() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "cf-connecting-ip",
            HeaderValue::from_static("198.51.100.24"),
        );
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("203.0.113.9, 198.51.100.10, 10.0.0.1"),
        );
        let trusted_peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 54321)));
        let untrusted_peer = ConnectInfo(SocketAddr::from(([192, 0, 2, 55], 54321)));

        // Disabled by default.
        let cfg_disabled = ServerConfig::default();
        assert_eq!(
            resolve_client_ip(&headers, Some(&trusted_peer), &cfg_disabled),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        // Enabled without trusted_proxies must fail closed to peer IP.
        let cfg_no_proxies = ServerConfig {
            trust_proxy_headers: true,
            ..Default::default()
        };
        assert_eq!(
            resolve_client_ip(&headers, Some(&trusted_peer), &cfg_no_proxies),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        // Enabled with trusted proxies in default X-Forwarded-For mode:
        // - untrusted peer cannot spoof headers
        // - missing ConnectInfo fails closed
        // - trusted peer ignores CF-Connecting-IP and extracts rightmost untrusted XFF hop
        let cfg_xff = ServerConfig {
            trust_proxy_headers: true,
            trusted_proxies: vec![
                "127.0.0.1".parse().expect("localhost proxy"),
                "10.0.0.0/8".parse().expect("internal proxy cidr"),
            ],
            proxy_header_mode: ProxyHeaderMode::XForwardedFor,
            ..Default::default()
        };
        assert_eq!(
            resolve_client_ip(&headers, Some(&untrusted_peer), &cfg_xff),
            IpAddr::V4(Ipv4Addr::new(192, 0, 2, 55))
        );
        assert_eq!(
            resolve_client_ip(&headers, None, &cfg_xff),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );
        assert_eq!(
            resolve_client_ip(&headers, Some(&trusted_peer), &cfg_xff),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10))
        );

        // Cloudflare mode trusts CF-Connecting-IP only when direct peer is trusted.
        let cfg_cf = ServerConfig {
            trust_proxy_headers: true,
            trusted_proxies: vec!["127.0.0.1".parse().expect("localhost proxy")],
            proxy_header_mode: ProxyHeaderMode::CfConnectingIp,
            ..Default::default()
        };
        assert_eq!(
            resolve_client_ip(&headers, Some(&trusted_peer), &cfg_cf),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 24))
        );
        assert_eq!(
            resolve_client_ip(&headers, Some(&untrusted_peer), &cfg_cf),
            IpAddr::V4(Ipv4Addr::new(192, 0, 2, 55))
        );
    }

    #[test]
    fn client_ip_xff_handles_edge_cases_and_fails_closed_on_malformed() {
        let peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 54321)));
        let cfg = ServerConfig {
            trust_proxy_headers: true,
            trusted_proxies: vec![
                "127.0.0.1".parse().expect("localhost"),
                "10.0.0.0/8".parse().expect("internal cidr"),
            ],
            proxy_header_mode: ProxyHeaderMode::XForwardedFor,
            ..Default::default()
        };

        // Malformed rightmost entry fails closed to direct peer IP rather than skipping past garbage.
        let mut malformed = HeaderMap::new();
        malformed.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.10, not-an-ip"),
        );
        assert_eq!(
            resolve_client_ip(&malformed, Some(&peer), &cfg),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        // Trailing comma (empty entry) fails closed to direct peer IP.
        let mut trailing_comma = HeaderMap::new();
        trailing_comma.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.10, "),
        );
        assert_eq!(
            resolve_client_ip(&trailing_comma, Some(&peer), &cfg),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        // Garbage spoofed on the left does not prevent extracting the real client IP appended on the right.
        let mut spoofed_left_garbage = HeaderMap::new();
        spoofed_left_garbage.insert(
            "x-forwarded-for",
            HeaderValue::from_static("not-an-ip, 198.51.100.10, 10.0.0.5"),
        );
        assert_eq!(
            resolve_client_ip(&spoofed_left_garbage, Some(&peer), &cfg),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10))
        );

        // All entries trusted falls back to direct peer IP.
        let mut all_trusted = HeaderMap::new();
        all_trusted.insert(
            "x-forwarded-for",
            HeaderValue::from_static("10.0.0.1, 10.0.0.2"),
        );
        assert_eq!(
            resolve_client_ip(&all_trusted, Some(&peer), &cfg),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        // Multiple X-Forwarded-For headers are evaluated right-to-left in header order.
        let mut multi_header = HeaderMap::new();
        multi_header.append("x-forwarded-for", HeaderValue::from_static("203.0.113.1"));
        multi_header.append(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.10, 10.1.2.3"),
        );
        assert_eq!(
            resolve_client_ip(&multi_header, Some(&peer), &cfg),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10))
        );
    }

    #[test]
    fn derive_mcp_url_prefers_configured_public_api_url() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("127.0.0.1:4100"));

        let mut cfg = crate::config::ServerConfig::default();
        assert_eq!(derive_mcp_url(&headers, &cfg), "http://127.0.0.1:4100/mcp");

        cfg.public_api_url = Some("https://api.turqwallet.xyz/".to_owned());
        assert_eq!(
            derive_mcp_url(&headers, &cfg),
            "https://api.turqwallet.xyz/mcp"
        );
    }

    #[test]
    fn cors_allows_production_extensions_and_rejects_untrusted_origins() {
        let cfg = crate::config::ServerConfig {
            cors_origins: vec!["https://staging.turqwallet.xyz".to_owned()],
            ..Default::default()
        };

        assert!(is_allowed_cors_origin(
            "chrome-extension://fofjgpnaklcgblpbjjbpnegacnkffefm",
            &cfg
        ));
        assert!(is_allowed_cors_origin(
            "moz-extension://12345678-1234-1234-1234-1234567890ab",
            &cfg
        ));
        assert!(is_allowed_cors_origin("https://app.turqwallet.xyz", &cfg));
        assert!(is_allowed_cors_origin("https://pulse.turqwallet.xyz", &cfg));
        assert!(is_allowed_cors_origin("https://docs.turqwallet.xyz", &cfg));
        assert!(!is_allowed_cors_origin(
            "https://playground.turqwallet.xyz",
            &cfg
        ));
        assert!(is_allowed_cors_origin("https://turqwallet.xyz", &cfg));
        assert!(is_allowed_cors_origin("https://www.turqwallet.xyz", &cfg));
        assert!(is_allowed_cors_origin(
            "https://staging.turqwallet.xyz",
            &cfg
        ));
        assert!(is_allowed_cors_origin("http://127.0.0.1:4100", &cfg));
        assert!(is_allowed_cors_origin("http://localhost:3100", &cfg));

        assert!(!is_allowed_cors_origin(
            "https://untrusted.example.org",
            &cfg
        ));
        assert!(!is_allowed_cors_origin("chrome-extension://", &cfg));
        assert!(!is_allowed_cors_origin(
            "chrome-extension://abc/evil.html",
            &cfg
        ));
    }

    #[test]
    fn generated_tokens_and_pairing_secrets_match_turq_crypto_hash_scoped_token() {
        let (raw_token, token_hash) = generate_scoped_bearer_token().unwrap();
        assert!(raw_token.starts_with("turq_tok_"));
        assert_eq!(token_hash, hex::encode(hash_scoped_token(&raw_token)));

        let (user_code, poll_secret, poll_secret_hash) = generate_pairing_secrets().unwrap();
        assert!(user_code.starts_with("TRQ-"));
        assert_eq!(
            poll_secret_hash,
            hex::encode(hash_scoped_token(&poll_secret))
        );
    }

    #[test]
    fn flattened_token_policy_requests_preserve_defaults_and_validation() {
        let valid_c = NATIVE_XLM_SAC_TESTNET;

        let create_req: CreateTokenRequest = serde_json::from_value(serde_json::json!({
            "c_address": valid_c,
            "label": "Agent",
            "scopes": ["read:balances", "propose:transfer"],
            "per_tx_limit_stroops": "10000000",
            "daily_limit_stroops": "50000000",
            "ttl_seconds": 3600
        }))
        .expect("CreateTokenRequest should deserialize with omitted allowlists");
        assert_eq!(create_req.label, "Agent");
        assert!(create_req.policy.allowed_recipients.is_empty());
        assert!(create_req.policy.allowed_contracts.is_empty());
        create_req
            .policy
            .validate()
            .expect("valid policy should pass validation");

        let params = create_req.policy.into_new_token_params(create_req.label);
        assert_eq!(params.c_address, valid_c);
        assert_eq!(params.label, "Agent");
        assert_eq!(params.per_tx_limit_stroops, StroopAmount(10_000_000));
        assert_eq!(params.daily_limit_stroops, StroopAmount(50_000_000));
        assert_eq!(params.ttl_seconds, 3600);

        let approve_req: ApprovePairingRequest = serde_json::from_value(serde_json::json!({
            "c_address": valid_c,
            "scopes": ["read:policy"],
            "per_tx_limit_stroops": "250000000",
            "daily_limit_stroops": "1000000000",
            "ttl_seconds": 86400
        }))
        .expect("ApprovePairingRequest should deserialize with omitted label and allowlists");
        assert!(approve_req.label.is_none());
        assert!(approve_req.policy.allowed_recipients.is_empty());
        assert!(approve_req.policy.allowed_contracts.is_empty());
        approve_req
            .policy
            .validate()
            .expect("valid pairing policy should pass validation");

        let invalid_c: CreateTokenRequest = serde_json::from_value(serde_json::json!({
            "c_address": "NOT_A_C_ADDRESS",
            "label": "Agent",
            "scopes": ["read:balances"],
            "per_tx_limit_stroops": "1",
            "daily_limit_stroops": "1",
            "ttl_seconds": 60
        }))
        .expect("deserialization succeeds before address validation");
        assert!(invalid_c.policy.validate().is_err());

        let invalid_contract: ApprovePairingRequest = serde_json::from_value(serde_json::json!({
            "c_address": valid_c,
            "label": "Custom",
            "scopes": ["propose:contract_call"],
            "per_tx_limit_stroops": "1",
            "daily_limit_stroops": "1",
            "allowed_contracts": ["INVALID_CONTRACT"],
            "ttl_seconds": 60
        }))
        .expect("deserialization succeeds before allowlist validation");
        assert_eq!(invalid_contract.label.as_deref(), Some("Custom"));
        assert!(invalid_contract.policy.validate().is_err());
    }
}
