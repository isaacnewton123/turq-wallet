//! SQLite persistence layer for public wallet metadata, hashed agent tokens,
//! linearizable budget accounting, approval queue state machine, and replay nonces.

use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{
        SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow, SqliteSynchronous,
    },
    QueryBuilder, Row, Sqlite, SqlitePool,
};
use tokio::sync::{watch, Mutex};
use turq_crypto::{hash_scoped_token, verify_scoped_token_hash, ML_DSA_65_PK_LEN};
use turq_types::{
    validate_contract_call_policy, validate_transfer_policy, ApprovalKind, ApprovalStatus,
    ContractCallEvaluationInput, McpErrorCode, PolicyGuardrails, RecentActivityEntry, RiskFlag,
    StroopAmount, TokenScope, TransferEvaluationInput,
};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::AppError;

const SQLITE_IN_CHUNK_SIZE: usize = 500;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS wallets (
    c_address       TEXT PRIMARY KEY,
    ml_dsa_pk_hex   TEXT NOT NULL,
    is_frozen       INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scoped_tokens (
    token_id            TEXT PRIMARY KEY,
    c_address           TEXT NOT NULL REFERENCES wallets(c_address),
    label               TEXT NOT NULL,
    token_hash          TEXT NOT NULL UNIQUE,
    scopes_json         TEXT NOT NULL,
    per_tx_limit_stroop TEXT NOT NULL,
    daily_limit_stroop  TEXT NOT NULL,
    allowed_recipients  TEXT NOT NULL,
    allowed_contracts   TEXT NOT NULL,
    expires_at          TEXT NOT NULL,
    revoked_at          TEXT,
    created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
    approval_id         TEXT PRIMARY KEY,
    c_address           TEXT NOT NULL REFERENCES wallets(c_address),
    token_id            TEXT NOT NULL REFERENCES scoped_tokens(token_id),
    kind                TEXT NOT NULL,
    status              TEXT NOT NULL,
    asset_or_contract   TEXT NOT NULL,
    method              TEXT NOT NULL,
    recipient           TEXT,
    amount_stroops      TEXT NOT NULL DEFAULT '0',
    args_json           TEXT NOT NULL,
    unsigned_xdr        TEXT NOT NULL,
    risk_flags_json     TEXT NOT NULL,
    summary             TEXT NOT NULL,
    tx_hash             TEXT,
    error_message       TEXT,
    expires_at          TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    c_address       TEXT NOT NULL REFERENCES wallets(c_address),
    actor           TEXT NOT NULL,
    action          TEXT NOT NULL,
    tx_hash         TEXT,
    amount_stroops  TEXT,
    metadata_json   TEXT NOT NULL,
    created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_log_wallet ON activity_log (c_address, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_nonces (
    c_address   TEXT NOT NULL REFERENCES wallets(c_address),
    nonce       TEXT NOT NULL,
    expires_at  INTEGER NOT NULL,
    PRIMARY KEY (c_address, nonce)
);

CREATE TABLE IF NOT EXISTS server_meta (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_status
    ON approval_requests (c_address, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_created
    ON approval_requests (c_address, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_pending_expires
    ON approval_requests (c_address, expires_at)
    WHERE status = 'PENDING_APPROVAL';

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_recipient_settled
    ON approval_requests (c_address, recipient)
    WHERE status = 'APPROVED_SETTLED';

CREATE INDEX IF NOT EXISTS idx_approval_requests_token_status_created
    ON approval_requests (token_id, status, created_at, amount_stroops);

CREATE INDEX IF NOT EXISTS idx_tokens_wallet_active
    ON scoped_tokens (c_address, revoked_at);

CREATE INDEX IF NOT EXISTS idx_admin_nonces_expires
    ON admin_nonces (expires_at);

CREATE TABLE IF NOT EXISTS pairing_sessions (
    pairing_id                      TEXT PRIMARY KEY,
    user_code                       TEXT NOT NULL,
    poll_secret_hash                TEXT NOT NULL,
    client_name                     TEXT NOT NULL,
    client_type                     TEXT,
    requested_scopes_json           TEXT NOT NULL,
    requested_per_tx_limit_stroop   TEXT NOT NULL,
    requested_daily_limit_stroop    TEXT NOT NULL,
    requested_ttl_seconds           INTEGER NOT NULL,
    status                          TEXT NOT NULL,
    c_address                       TEXT REFERENCES wallets(c_address),
    token_id                        TEXT REFERENCES scoped_tokens(token_id),
    rejection_reason                TEXT,
    expires_at                      TEXT NOT NULL,
    created_at                      TEXT NOT NULL,
    updated_at                      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pairing_sessions_expires
    ON pairing_sessions (expires_at);
"#;

/// Stored `activity_log` row for server-confirmed transactions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityLogRow {
    /// Row identifier.
    pub id: i64,
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Actor (`"owner"`, `"faucet"`, `"agent"`, etc.).
    pub actor: String,
    /// Action tag (`"deploy"`, `"faucet"`, `"sponsored_tx"`, etc.).
    pub action: String,
    /// Confirmed transaction hash, if any.
    pub tx_hash: Option<String>,
    /// Amount in stroops, if applicable.
    pub amount_stroops: Option<String>,
    /// Structured JSON metadata string.
    pub metadata_json: String,
    /// RFC-3339 timestamp.
    pub created_at: String,
}

/// Slim projected `approval_requests` row for wallet activity endpoints.
///
/// Omits large or unused columns (`unsigned_xdr`, `args_json`, `risk_flags_json`,
/// `c_address`, `token_id`, `error_message`, `expires_at`) so activity reads avoid
/// unnecessary blob decoding and JSON deserialization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalActivityRow {
    /// Unique approval ID (`apr_...`).
    pub approval_id: String,
    /// Action kind (`transfer` or `contract_call`).
    pub kind: ApprovalKind,
    /// Current lifecycle state.
    pub status: ApprovalStatus,
    /// Target SAC address or contract ID.
    pub asset_or_contract: String,
    /// Soroban method name (`transfer` or custom symbol).
    pub method: String,
    /// Transfer destination (`G...` or `C...`), if applicable.
    pub recipient: Option<String>,
    /// Amount or estimated value in stroops.
    pub amount_stroops: StroopAmount,
    /// Human-readable action summary.
    pub summary: String,
    /// Confirmed Testnet transaction hash, if settled.
    pub tx_hash: Option<String>,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// RFC-3339 last-update timestamp.
    pub updated_at: String,
}

/// Stored public Smart Account metadata row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WalletRecord {
    /// Deterministic `C...` Smart Account StrKey.
    pub c_address: String,
    /// Hex-encoded 1,952-byte ML-DSA-65 public key (`3,904` hex chars).
    pub ml_dsa_pk_hex: String,
    /// Whether off-chain MCP proposals and submissions are frozen.
    pub is_frozen: bool,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
}

/// Authenticated scoped agent token context returned on bearer validation.
#[derive(Debug, Clone)]
pub struct AuthenticatedToken {
    /// Public token identifier (`tok_...`).
    pub token_id: String,
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Human-readable agent label.
    pub label: String,
    /// Granted permission scopes.
    pub scopes: Vec<TokenScope>,
    /// Per-transaction stroop ceiling.
    pub per_tx_limit_stroops: StroopAmount,
    /// Rolling 24-hour stroop ceiling.
    pub daily_limit_stroops: StroopAmount,
    /// Strict recipient allowlist (empty = unrestricted with risk flags).
    pub allowed_recipients: Vec<String>,
    /// Strict Soroban contract allowlist (empty = unrestricted with risk flags).
    pub allowed_contracts: Vec<String>,
    /// RFC-3339 expiration timestamp.
    pub expires_at: String,
    /// RFC-3339 revocation timestamp, if revoked.
    pub revoked_at: Option<String>,
    /// Whether Emergency Freeze is active on the bound wallet.
    pub wallet_is_frozen: bool,
}

impl AuthenticatedToken {
    /// Checks whether the token is expired relative to `now`.
    #[must_use]
    pub fn is_expired_at(&self, now: DateTime<Utc>) -> bool {
        parse_rfc3339(&self.expires_at).is_none_or(|exp| now >= exp)
    }

    /// Evaluates active state, expiry, freeze (when required), and scope.
    pub fn check_access(
        &self,
        required_scope: TokenScope,
        require_unfrozen: bool,
        now: DateTime<Utc>,
    ) -> Result<(), McpErrorCode> {
        if self.revoked_at.is_some() {
            return Err(McpErrorCode::TokenRevoked);
        }
        if self.is_expired_at(now) {
            return Err(McpErrorCode::TokenExpired);
        }
        if require_unfrozen && self.wallet_is_frozen {
            return Err(McpErrorCode::WalletFrozen);
        }
        if !self.scopes.contains(&required_scope) {
            return Err(McpErrorCode::InsufficientScope);
        }
        Ok(())
    }
}

/// Authoritative server-computed lifecycle status for a scoped agent token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenLifecycleStatus {
    /// Token is not revoked and has not reached its expiration timestamp.
    Active,
    /// Token has reached or passed its expiration timestamp without being revoked.
    Expired,
    /// Token has been explicitly revoked by the wallet owner.
    Revoked,
}

impl TokenLifecycleStatus {
    /// Classifies token lifecycle status using the same precedence as
    /// [`AuthenticatedToken::check_access`].
    #[must_use]
    pub fn classify(revoked_at: Option<&str>, expires_at: &str, now: DateTime<Utc>) -> Self {
        if revoked_at.is_some() {
            Self::Revoked
        } else if parse_rfc3339(expires_at).is_none_or(|exp| now >= exp) {
            Self::Expired
        } else {
            Self::Active
        }
    }
}

/// Public summary of a scoped agent token (never contains bearer secrets or hashes).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScopedTokenSummary {
    /// Public token identifier (`tok_...`).
    pub token_id: String,
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Human-readable label.
    pub label: String,
    /// Granted scopes.
    pub scopes: Vec<TokenScope>,
    /// Per-transaction stroop ceiling.
    pub per_tx_limit_stroops: StroopAmount,
    /// Rolling 24h stroop ceiling.
    pub daily_limit_stroops: StroopAmount,
    /// Rolling 24h settled + pending stroop total.
    pub daily_spent_or_pending_stroops: StroopAmount,
    /// Strict recipient allowlist.
    pub allowed_recipients: Vec<String>,
    /// Strict contract allowlist.
    pub allowed_contracts: Vec<String>,
    /// RFC-3339 expiration timestamp.
    pub expires_at: String,
    /// RFC-3339 revocation timestamp, if revoked.
    pub revoked_at: Option<String>,
    /// Authoritative server-computed lifecycle status (`active`, `expired`, or `revoked`).
    pub status: TokenLifecycleStatus,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
}

/// Input parameters for issuing a new scoped agent token.
#[derive(Debug, Clone)]
pub struct NewScopedTokenParams {
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Human-readable label.
    pub label: String,
    /// Granted scopes.
    pub scopes: Vec<TokenScope>,
    /// Per-transaction stroop cap.
    pub per_tx_limit_stroops: StroopAmount,
    /// Rolling 24h stroop cap.
    pub daily_limit_stroops: StroopAmount,
    /// Optional recipient allowlist.
    pub allowed_recipients: Vec<String>,
    /// Optional contract allowlist.
    pub allowed_contracts: Vec<String>,
    /// Token lifetime in seconds.
    pub ttl_seconds: u64,
}

/// Projected approval queue summary row returned by `GET /api/v1/approvals/{c_address}`.
///
/// Selects all scalar metadata columns plus `risk_flags_json` while omitting
/// large or detail-only columns (`unsigned_xdr`, `args_json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalSummary {
    /// Unique approval ID (`apr_...`).
    pub approval_id: String,
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Originating public token ID (`tok_...`).
    pub token_id: String,
    /// Human-readable label of the originating scoped token, if available.
    #[serde(default)]
    pub token_label: Option<String>,
    /// Action kind (`transfer` or `contract_call`).
    pub kind: ApprovalKind,
    /// Current lifecycle state.
    pub status: ApprovalStatus,
    /// Target SAC address or contract ID.
    pub asset_or_contract: String,
    /// Soroban method name (`transfer` or custom symbol).
    pub method: String,
    /// Transfer destination (`G...` or `C...`), if applicable.
    pub recipient: Option<String>,
    /// Amount or estimated value in stroops.
    pub amount_stroops: StroopAmount,
    /// Deterministic risk flags triggered by this proposal.
    pub risk_flags: Vec<RiskFlag>,
    /// Human-readable action summary.
    pub summary: String,
    /// Confirmed Testnet transaction hash, if settled.
    pub tx_hash: Option<String>,
    /// Diagnostic message if rejected/expired/failed.
    pub error_message: Option<String>,
    /// RFC-3339 expiry timestamp.
    pub expires_at: String,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// RFC-3339 last-update timestamp.
    pub updated_at: String,
}

/// Approval queue row returned by REST & internal handlers.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRecord {
    /// Unique approval ID (`apr_...`).
    pub approval_id: String,
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Originating public token ID (`tok_...`).
    pub token_id: String,
    /// Human-readable label of the originating scoped token, if available.
    #[serde(default)]
    pub token_label: Option<String>,
    /// Action kind (`transfer` or `contract_call`).
    pub kind: ApprovalKind,
    /// Current lifecycle state.
    pub status: ApprovalStatus,
    /// Target SAC address or contract ID.
    pub asset_or_contract: String,
    /// Soroban method name (`transfer` or custom symbol).
    pub method: String,
    /// Transfer destination (`G...` or `C...`), if applicable.
    pub recipient: Option<String>,
    /// Amount or estimated value in stroops.
    pub amount_stroops: StroopAmount,
    /// Human-readable JSON arguments.
    pub args_json: serde_json::Value,
    /// Recording-mode assembled unsigned TransactionEnvelope XDR (base64).
    pub unsigned_xdr: String,
    /// Deterministic risk flags triggered by this proposal.
    pub risk_flags: Vec<RiskFlag>,
    /// Human-readable action summary.
    pub summary: String,
    /// Confirmed Testnet transaction hash, if settled.
    pub tx_hash: Option<String>,
    /// Diagnostic message if rejected/expired/failed.
    pub error_message: Option<String>,
    /// RFC-3339 expiry timestamp.
    pub expires_at: String,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// RFC-3339 last-update timestamp.
    pub updated_at: String,
}

/// Real-time SSE notification payload emitted on approval creation or status changes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalSseEvent {
    /// Bound Smart Account address (`C...`).
    pub c_address: String,
    /// Approval ID (`apr_...`).
    pub approval_id: String,
    /// New or current status.
    pub status: ApprovalStatus,
    /// Human-readable summary.
    pub summary: String,
    /// Settled transaction hash, if any.
    pub tx_hash: Option<String>,
    /// Deterministic risk flags.
    pub risk_flags: Vec<RiskFlag>,
    /// Event timestamp (RFC-3339).
    pub timestamp: String,
}

/// Parameters for queuing a validated proposal into `approval_requests`.
#[derive(Debug, Clone)]
pub struct NewApprovalParams {
    /// Target wallet `C...` address.
    pub c_address: String,
    /// Originating token ID.
    pub token_id: String,
    /// Action kind.
    pub kind: ApprovalKind,
    /// SAC or target contract `C...` address.
    pub asset_or_contract: String,
    /// Method symbol.
    pub method: String,
    /// Destination address for transfers.
    pub recipient: Option<String>,
    /// Amount or value at risk in stroops.
    pub amount_stroops: StroopAmount,
    /// JSON representation of arguments.
    pub args_json: serde_json::Value,
    /// Recording-mode assembled unsigned XDR (base64).
    pub unsigned_xdr: String,
    /// Evaluated deterministic risk flags.
    pub risk_flags: Vec<RiskFlag>,
    /// Human-readable summary.
    pub summary: String,
    /// Proposal lifetime in seconds.
    pub ttl_secs: u64,
}

/// RAII guard releasing an in-flight approval claim on drop.
#[derive(Debug)]
pub struct InFlightApprovalGuard {
    approval_id: String,
    registry: Arc<std::sync::Mutex<HashSet<String>>>,
}

impl Drop for InFlightApprovalGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.registry.lock() {
            guard.remove(&self.approval_id);
        }
    }
}

/// Lifecycle status of a browser-based AI assistant pairing session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PairingStatus {
    /// Waiting for wallet owner review in the browser.
    Pending,
    /// Approved by wallet owner; waiting for single-use pickup by initiating agent.
    Approved,
    /// Ephemeral token claimed once by the initiating agent and scrubbed from RAM.
    Claimed,
    /// Declined by wallet owner.
    Rejected,
    /// Pairing session expired before approval/claim.
    Expired,
}

/// Safe public summary of a pairing session (never includes `poll_secret` or raw bearer tokens).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingSessionPublic {
    /// Unique pairing session identifier (`pair_...`).
    pub pairing_id: String,
    /// Short human-verifiable confirmation code (e.g. `TRQ-4K7N`).
    pub user_code: String,
    /// Assistant / client display name (e.g. `Claude Code`).
    pub client_name: String,
    /// Optional client platform identifier (`claude-code`, `cursor`, `claude-desktop`, etc.).
    pub client_type: Option<String>,
    /// Requested permission scopes.
    pub requested_scopes: Vec<TokenScope>,
    /// Requested per-transaction stroop ceiling.
    pub requested_per_tx_limit_stroops: StroopAmount,
    /// Requested rolling 24h stroop ceiling.
    pub requested_daily_limit_stroops: StroopAmount,
    /// Requested token lifetime in seconds.
    pub requested_ttl_seconds: u64,
    /// Current pairing status.
    pub status: PairingStatus,
    /// Approved Smart Account `C...` address, once approved.
    pub c_address: Option<String>,
    /// Issued public token ID (`tok_...`), once approved.
    pub token_id: Option<String>,
    /// Decline reason, if rejected.
    pub rejection_reason: Option<String>,
    /// RFC-3339 pairing expiry timestamp.
    pub expires_at: String,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// RFC-3339 last-update timestamp.
    pub updated_at: String,
}

/// Input parameters for creating a browser-based agent pairing session.
#[derive(Debug, Clone)]
pub struct NewPairingSessionParams {
    /// Short human-verifiable confirmation code (`TRQ-XXXX`).
    pub user_code: String,
    /// Display name of the requesting AI client.
    pub client_name: String,
    /// Optional client type tag.
    pub client_type: Option<String>,
    /// Requested permission scopes.
    pub requested_scopes: Vec<TokenScope>,
    /// Requested per-transaction stroop ceiling.
    pub requested_per_tx_limit_stroops: StroopAmount,
    /// Requested rolling 24h stroop ceiling.
    pub requested_daily_limit_stroops: StroopAmount,
    /// Requested scoped token TTL in seconds.
    pub requested_ttl_seconds: u64,
    /// Pairing session approval window in seconds.
    pub pairing_ttl_seconds: u64,
}

/// Result returned when an initiating AI client polls `/api/v1/pairing/{pairing_id}/poll`.
#[derive(Debug)]
pub enum PairingClaimOutcome {
    /// Wallet owner has not yet approved or rejected.
    Pending {
        /// RFC-3339 expiration timestamp of the pairing session.
        expires_at: String,
    },
    /// Approved and claimed atomically; `raw_token` is delivered exactly once.
    Approved {
        /// Ephemeral `turq_tok_...` secret delivered once and wiped from memory.
        raw_token: Zeroizing<String>,
        /// Public summary of the newly issued token.
        token: Box<ScopedTokenSummary>,
        /// Bound Smart Account `C...` address.
        c_address: String,
        /// RFC-3339 expiration timestamp of the pairing session.
        expires_at: String,
    },
    /// Token was already picked up on an earlier poll.
    Claimed {
        /// RFC-3339 expiration timestamp of the pairing session.
        expires_at: String,
    },
    /// Declined by the wallet owner.
    Rejected {
        /// Optional rejection reason.
        reason: Option<String>,
        /// RFC-3339 expiration timestamp of the pairing session.
        expires_at: String,
    },
    /// Pairing window elapsed before pickup.
    Expired {
        /// RFC-3339 expiration timestamp of the pairing session.
        expires_at: String,
    },
}

type EphemeralTokenMap = Arc<std::sync::Mutex<HashMap<String, (Zeroizing<String>, DateTime<Utc>)>>>;

/// Coalesced result of a single in-flight Soroban RPC `OwnerPk` lookup.
pub type OwnerPkFetchResult = Result<Option<[u8; ML_DSA_65_PK_LEN]>, AppError>;

#[derive(Debug)]
struct InFlightOwnerPkEntry {
    flight_id: u64,
    rx: watch::Receiver<Option<OwnerPkFetchResult>>,
}

type InFlightOwnerPkMap = Arc<std::sync::Mutex<HashMap<String, InFlightOwnerPkEntry>>>;

/// Result of claiming or joining a per-wallet in-flight `OwnerPk` RPC lookup.
pub enum OwnerPkLookupSlot {
    /// Caller won leadership and must execute the RPC lookup, clear the slot, and publish.
    Leader(OwnerPkLookupLeader),
    /// Another task is already executing the RPC lookup; await the broadcast result.
    Follower(watch::Receiver<Option<OwnerPkFetchResult>>),
}

/// RAII handle for the leader of a coalesced `OwnerPk` RPC lookup.
///
/// Removing the in-flight entry on completion (or on drop if cancelled/panicked) ensures no
/// stale results are cached across completed requests and prevents leaking slots.
pub struct OwnerPkLookupLeader {
    c_address: String,
    flight_id: u64,
    tx: watch::Sender<Option<OwnerPkFetchResult>>,
    registry: InFlightOwnerPkMap,
    active: bool,
}

impl OwnerPkLookupLeader {
    /// Removes this leader's in-flight entry immediately so subsequent requests start a fresh RPC.
    pub fn finish_in_flight(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        let mut map = crate::lock_or_recover(&self.registry);
        if map
            .get(&self.c_address)
            .is_some_and(|entry| entry.flight_id == self.flight_id)
        {
            map.remove(&self.c_address);
        }
    }

    /// Publishes the completed lookup result to all waiters in this coalesced batch.
    pub fn publish(mut self, result: OwnerPkFetchResult) {
        self.finish_in_flight();
        let _ = self.tx.send(Some(result));
    }
}

impl Drop for OwnerPkLookupLeader {
    fn drop(&mut self) {
        self.finish_in_flight();
    }
}

/// SQLite-backed persistence store with per-wallet serialization locks.
#[derive(Clone, Debug)]
pub struct TurqDb {
    pool: SqlitePool,
    wallet_locks: Arc<std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    pk_sync_locks: Arc<std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    pk_sync_generations: Arc<std::sync::Mutex<HashMap<String, u64>>>,
    in_flight_owner_pk: InFlightOwnerPkMap,
    next_owner_pk_flight_id: Arc<AtomicU64>,
    in_flight_approvals: Arc<std::sync::Mutex<HashSet<String>>>,
    /// In-memory storage for approved `turq_tok_...` values awaiting single-use pickup.
    ephemeral_pairing_tokens: EphemeralTokenMap,
    #[cfg(any(test, feature = "test-utils"))]
    policy_load_count: Arc<AtomicU64>,
    #[cfg(any(test, feature = "test-utils"))]
    recipient_lookup_query_count: Arc<AtomicU64>,
}

impl TurqDb {
    /// Opens SQLite storage (`:memory:` or file path) and initializes schema/indexes.
    pub async fn connect(db_path: &str) -> Result<Self, AppError> {
        let is_memory = db_path == ":memory:" || db_path.starts_with("sqlite::memory:");
        let pool = if is_memory {
            let opts = SqliteConnectOptions::new()
                .filename(":memory:")
                .in_memory(true)
                .shared_cache(true)
                .foreign_keys(true);
            SqlitePoolOptions::new()
                .max_connections(1)
                .min_connections(1)
                .idle_timeout(None)
                .max_lifetime(None)
                .connect_with(opts)
                .await?
        } else {
            let path = Path::new(db_path);
            if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
                tokio::fs::create_dir_all(parent).await.map_err(|e| {
                    AppError::Internal(format!("failed to create SQLite directory: {e}"))
                })?;
            }
            let opts = SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal)
                .synchronous(SqliteSynchronous::Normal)
                .busy_timeout(Duration::from_secs(10))
                .foreign_keys(true);
            SqlitePoolOptions::new()
                .max_connections(8)
                .connect_with(opts)
                .await?
        };

        let db = Self {
            pool,
            wallet_locks: Arc::new(std::sync::Mutex::new(HashMap::new())),
            pk_sync_locks: Arc::new(std::sync::Mutex::new(HashMap::new())),
            pk_sync_generations: Arc::new(std::sync::Mutex::new(HashMap::new())),
            in_flight_owner_pk: Arc::new(std::sync::Mutex::new(HashMap::new())),
            next_owner_pk_flight_id: Arc::new(AtomicU64::new(1)),
            in_flight_approvals: Arc::new(std::sync::Mutex::new(HashSet::new())),
            ephemeral_pairing_tokens: Arc::new(std::sync::Mutex::new(HashMap::new())),
            #[cfg(any(test, feature = "test-utils"))]
            policy_load_count: Arc::new(AtomicU64::new(0)),
            #[cfg(any(test, feature = "test-utils"))]
            recipient_lookup_query_count: Arc::new(AtomicU64::new(0)),
        };
        db.init_schema().await?;
        Ok(db)
    }

    /// Exposes the underlying `SqlitePool` for read-only diagnostic/test assertions.
    #[cfg(any(test, feature = "test-utils"))]
    #[must_use]
    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Returns the total number of `load_policy_guardrails` SQLite snapshot loads performed.
    #[cfg(any(test, feature = "test-utils"))]
    #[must_use]
    pub fn policy_load_count(&self) -> u64 {
        self.policy_load_count.load(Ordering::Relaxed)
    }

    /// Returns the total number of batched SQLite queries executed by `has_unknown_recipient`.
    #[cfg(any(test, feature = "test-utils"))]
    #[must_use]
    pub fn recipient_lookup_query_count(&self) -> u64 {
        self.recipient_lookup_query_count.load(Ordering::Relaxed)
    }

    async fn init_schema(&self) -> Result<(), AppError> {
        sqlx::raw_sql(SCHEMA_SQL).execute(&self.pool).await?;
        Ok(())
    }

    fn get_or_create_address_lock(
        locks: &std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>,
        c_address: &str,
    ) -> Arc<Mutex<()>> {
        crate::lock_or_recover(locks)
            .entry(c_address.to_owned())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// Returns the dedicated async mutex serializing policy/budget decisions for `c_address`.
    pub async fn wallet_lock(&self, c_address: &str) -> Arc<Mutex<()>> {
        Self::get_or_create_address_lock(&self.wallet_locks, c_address)
    }

    /// Returns the dedicated async mutex serializing SQLite `OwnerPk` key writes for `c_address`.
    /// Always acquired strictly inside `wallet_lock` when both are held, and never held across
    /// network/RPC `.await` calls.
    pub async fn pk_sync_lock(&self, c_address: &str) -> Arc<Mutex<()>> {
        Self::get_or_create_address_lock(&self.pk_sync_locks, c_address)
    }

    /// Returns the current monotonic SQLite `OwnerPk` write generation for `c_address`.
    #[must_use]
    pub fn pk_sync_generation(&self, c_address: &str) -> u64 {
        let map = crate::lock_or_recover(&self.pk_sync_generations);
        map.get(c_address).copied().unwrap_or(0)
    }

    fn bump_pk_sync_generation(&self, c_address: &str) {
        let mut map = crate::lock_or_recover(&self.pk_sync_generations);
        let entry = map.entry(c_address.to_owned()).or_insert(0);
        *entry = entry.wrapping_add(1);
    }

    /// Claims leadership for an in-flight on-chain `OwnerPk` lookup for `c_address`, or joins
    /// an already in-flight lookup so concurrent callers share a single Soroban RPC request.
    #[must_use]
    pub fn claim_or_join_owner_pk_lookup(&self, c_address: &str) -> OwnerPkLookupSlot {
        let mut map = crate::lock_or_recover(&self.in_flight_owner_pk);
        if let Some(entry) = map.get(c_address) {
            return OwnerPkLookupSlot::Follower(entry.rx.clone());
        }

        let flight_id = self.next_owner_pk_flight_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = watch::channel(None);
        map.insert(c_address.to_owned(), InFlightOwnerPkEntry { flight_id, rx });
        OwnerPkLookupSlot::Leader(OwnerPkLookupLeader {
            c_address: c_address.to_owned(),
            flight_id,
            tx,
            registry: self.in_flight_owner_pk.clone(),
            active: true,
        })
    }

    /// Claims an exclusive in-flight submission slot for `approval_id`, failing fast with
    /// `409 APPROVAL_SUBMISSION_IN_PROGRESS` on concurrent duplicate submissions.
    pub fn try_claim_approval_in_flight(
        &self,
        approval_id: &str,
    ) -> Result<InFlightApprovalGuard, AppError> {
        let mut guard = self
            .in_flight_approvals
            .lock()
            .map_err(|_| AppError::Internal("in-flight approval registry poisoned".to_owned()))?;
        if !guard.insert(approval_id.to_owned()) {
            return Err(AppError::conflict(
                "APPROVAL_SUBMISSION_IN_PROGRESS",
                "approval submission is already in progress",
            ));
        }
        Ok(InFlightApprovalGuard {
            approval_id: approval_id.to_owned(),
            registry: self.in_flight_approvals.clone(),
        })
    }

    /// Retrieves a persistent key/value entry from `server_meta`.
    pub async fn get_meta(&self, key: &str) -> Result<Option<String>, AppError> {
        let val: Option<String> = sqlx::query_scalar("SELECT value FROM server_meta WHERE key = ?")
            .bind(key)
            .fetch_optional(&self.pool)
            .await?;
        Ok(val)
    }

    /// Stores or updates a persistent key/value entry in `server_meta`.
    pub async fn set_meta(&self, key: &str, value: &str) -> Result<(), AppError> {
        sqlx::query(
            "INSERT INTO server_meta (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(value)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Inserts or verifies a Smart Account public record (`wallets`).
    pub async fn upsert_wallet(
        &self,
        c_address: &str,
        ml_dsa_pk_hex: &str,
    ) -> Result<WalletRecord, AppError> {
        let now = now_rfc3339();
        if let Some(existing) = self.get_wallet(c_address).await? {
            if !existing.ml_dsa_pk_hex.eq_ignore_ascii_case(ml_dsa_pk_hex) {
                return Err(AppError::conflict(
                    "WALLET_PK_MISMATCH",
                    "existing wallet public key does not match supplied key",
                ));
            }
            return Ok(existing);
        }

        let inserted = sqlx::query(
            "INSERT INTO wallets (c_address, ml_dsa_pk_hex, is_frozen, created_at)
             VALUES (?, ?, 0, ?)
             ON CONFLICT(c_address) DO NOTHING",
        )
        .bind(c_address)
        .bind(ml_dsa_pk_hex.to_ascii_lowercase())
        .bind(&now)
        .execute(&self.pool)
        .await?;

        if inserted.rows_affected() > 0 {
            self.bump_pk_sync_generation(c_address);
        }

        self.get_wallet(c_address).await?.ok_or_else(|| {
            AppError::Internal("wallet disappeared immediately after upsert".to_owned())
        })
    }

    /// Validates a 1,952-byte non-zero ML-DSA-65 public key and atomically updates
    /// `wallets.ml_dsa_pk_hex` for an existing Smart Account.
    pub async fn update_wallet_pk(
        &self,
        c_address: &str,
        new_ml_dsa_pk_hex: &str,
    ) -> Result<WalletRecord, AppError> {
        let pk_arr = crate::auth::decode_user_ml_dsa_pk_hex_for_field(
            new_ml_dsa_pk_hex,
            "new_ml_dsa_pk_hex",
        )?;

        let normalized = hex::encode(pk_arr);
        let result = sqlx::query("UPDATE wallets SET ml_dsa_pk_hex = ? WHERE c_address = ?")
            .bind(&normalized)
            .bind(c_address)
            .execute(&self.pool)
            .await?;

        if result.rows_affected() == 0 {
            return Err(AppError::not_found("NOT_FOUND", "wallet not found"));
        }

        self.bump_pk_sync_generation(c_address);

        self.get_wallet(c_address).await?.ok_or_else(|| {
            AppError::Internal("wallet disappeared immediately after pk update".to_owned())
        })
    }

    /// Fetches a wallet record by `C...` address.
    pub async fn get_wallet(&self, c_address: &str) -> Result<Option<WalletRecord>, AppError> {
        let row = sqlx::query(
            "SELECT c_address, ml_dsa_pk_hex, is_frozen, created_at FROM wallets WHERE c_address = ?",
        )
        .bind(c_address)
        .fetch_optional(&self.pool)
        .await?;

        row.map(|r| {
            Ok(WalletRecord {
                c_address: r.try_get("c_address")?,
                ml_dsa_pk_hex: r.try_get("ml_dsa_pk_hex")?,
                is_frozen: r.try_get::<i64, _>("is_frozen")? != 0,
                created_at: r.try_get("created_at")?,
            })
        })
        .transpose()
    }

    /// Records a single-use administrative proof nonce; rejects duplicates within the replay window.
    pub async fn consume_admin_nonce(
        &self,
        c_address: &str,
        nonce: &str,
        expires_at_unix: i64,
        now_unix: i64,
    ) -> Result<(), AppError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM admin_nonces WHERE expires_at < ?")
            .bind(now_unix)
            .execute(&mut *tx)
            .await?;

        let res =
            sqlx::query("INSERT INTO admin_nonces (c_address, nonce, expires_at) VALUES (?, ?, ?)")
                .bind(c_address)
                .bind(nonce)
                .bind(expires_at_unix)
                .execute(&mut *tx)
                .await;

        match res {
            Ok(_) => {
                tx.commit().await?;
                Ok(())
            }
            Err(sqlx::Error::Database(db_err)) if db_err.is_unique_violation() => {
                Err(AppError::unauthorized(
                    "ADMIN_PROOF_REPLAYED",
                    "administrative proof nonce has already been consumed",
                ))
            }
            Err(other) => Err(other.into()),
        }
    }

    /// Issues a new scoped agent bearer token and persists its SHA-256 hash.
    pub async fn create_scoped_token(
        &self,
        params: NewScopedTokenParams,
        token_hash_hex: &str,
    ) -> Result<ScopedTokenSummary, AppError> {
        let mut tx = self.pool.begin().await?;
        let summary = Self::insert_scoped_token_tx(&mut tx, params, token_hash_hex).await?;
        tx.commit().await?;
        Ok(summary)
    }

    async fn insert_scoped_token_tx(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        params: NewScopedTokenParams,
        token_hash_hex: &str,
    ) -> Result<ScopedTokenSummary, AppError> {
        if params.label.trim().is_empty() || params.label.len() > 64 {
            return Err(AppError::invalid_input(
                "token label must be between 1 and 64 characters",
            ));
        }
        if params.scopes.is_empty() {
            return Err(AppError::invalid_input(
                "at least one token scope is required",
            ));
        }
        if params.per_tx_limit_stroops.as_i128() < 0
            || params.daily_limit_stroops.as_i128() < 0
            || params.per_tx_limit_stroops > params.daily_limit_stroops
        {
            return Err(AppError::invalid_input(
                "per_tx_limit_stroops must be non-negative and <= daily_limit_stroops",
            ));
        }
        if params.ttl_seconds == 0 || params.ttl_seconds > 365 * 24 * 3_600 {
            return Err(AppError::invalid_input(
                "ttl_seconds must be between 1 and 31536000",
            ));
        }

        let now = Utc::now();
        let expires_at = now
            + chrono::TimeDelta::seconds(
                i64::try_from(params.ttl_seconds)
                    .map_err(|_| AppError::invalid_input("ttl_seconds overflow"))?,
            );
        let token_id = format!("tok_{}", Uuid::new_v4().simple());
        let scopes_json = serde_json::to_string(&params.scopes)
            .map_err(|e| AppError::Internal(format!("serialize scopes: {e}")))?;
        let recipients_json = serde_json::to_string(&params.allowed_recipients)
            .map_err(|e| AppError::Internal(format!("serialize recipients: {e}")))?;
        let contracts_json = serde_json::to_string(&params.allowed_contracts)
            .map_err(|e| AppError::Internal(format!("serialize contracts: {e}")))?;

        let now_str = format_rfc3339(now);
        let exp_str = format_rfc3339(expires_at);

        sqlx::query(
            "INSERT INTO scoped_tokens (
                token_id, c_address, label, token_hash, scopes_json,
                per_tx_limit_stroop, daily_limit_stroop, allowed_recipients,
                allowed_contracts, expires_at, revoked_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
        )
        .bind(&token_id)
        .bind(&params.c_address)
        .bind(params.label.trim())
        .bind(token_hash_hex)
        .bind(&scopes_json)
        .bind(params.per_tx_limit_stroops.to_string())
        .bind(params.daily_limit_stroops.to_string())
        .bind(&recipients_json)
        .bind(&contracts_json)
        .bind(&exp_str)
        .bind(&now_str)
        .execute(&mut **tx)
        .await?;

        let meta = serde_json::json!({
            "token_id": &token_id,
            "label": params.label.trim(),
            "scopes": &params.scopes,
        })
        .to_string();
        Self::insert_activity_tx(
            tx,
            &params.c_address,
            "owner",
            "token_issued",
            None,
            None,
            &meta,
            &now_str,
        )
        .await?;

        let status = TokenLifecycleStatus::classify(None, &exp_str, now);

        Ok(ScopedTokenSummary {
            token_id,
            c_address: params.c_address,
            label: params.label.trim().to_owned(),
            scopes: params.scopes,
            per_tx_limit_stroops: params.per_tx_limit_stroops,
            daily_limit_stroops: params.daily_limit_stroops,
            daily_spent_or_pending_stroops: StroopAmount::ZERO,
            allowed_recipients: params.allowed_recipients,
            allowed_contracts: params.allowed_contracts,
            expires_at: exp_str,
            revoked_at: None,
            status,
            created_at: now_str,
        })
    }

    /// Lists all scoped agent tokens belonging to `c_address` along with rolling 24h utilization.
    pub async fn list_tokens_for_wallet(
        &self,
        c_address: &str,
    ) -> Result<Vec<ScopedTokenSummary>, AppError> {
        let now = Utc::now();
        self.expire_stale_approvals_for_wallet(c_address, now)
            .await?;
        let rows = sqlx::query(
            "SELECT token_id, c_address, label, scopes_json, per_tx_limit_stroop,
                    daily_limit_stroop, allowed_recipients, allowed_contracts,
                    expires_at, revoked_at, created_at
             FROM scoped_tokens
             WHERE c_address = ?
             ORDER BY created_at DESC",
        )
        .bind(c_address)
        .fetch_all(&self.pool)
        .await?;

        if rows.is_empty() {
            return Ok(Vec::new());
        }

        let token_ids: Vec<String> = rows
            .iter()
            .map(|row| row.try_get("token_id"))
            .collect::<Result<Vec<_>, _>>()?;
        let cutoff = format_rfc3339(now - chrono::TimeDelta::hours(24));

        let mut usage_by_token: HashMap<String, StroopAmount> =
            HashMap::with_capacity(token_ids.len());
        for chunk in token_ids.chunks(SQLITE_IN_CHUNK_SIZE) {
            let mut qb: sqlx::QueryBuilder<'_, sqlx::Sqlite> = sqlx::QueryBuilder::new(
                "SELECT token_id, GROUP_CONCAT(amount_stroops, ',')
                 FROM approval_requests
                 WHERE token_id IN (",
            );
            let mut separated = qb.separated(", ");
            for token_id in chunk {
                separated.push_bind(token_id);
            }
            qb.push(") AND status IN ('PENDING_APPROVAL', 'SUBMITTING', 'APPROVED_SETTLED') AND created_at >= ");
            qb.push_bind(&cutoff);
            qb.push(" GROUP BY token_id");

            let usage_rows = qb.build().fetch_all(&self.pool).await?;
            for usage_row in usage_rows {
                let token_id: String = usage_row.try_get(0)?;
                let amounts_csv: Option<&str> = usage_row.try_get(1)?;
                let mut total = StroopAmount::ZERO;
                if let Some(csv) = amounts_csv {
                    for amount_str in csv.split(',') {
                        let amt: StroopAmount = amount_str.parse()?;
                        total = total.checked_add(amt)?;
                    }
                }
                usage_by_token.insert(token_id, total);
            }
        }

        let mut out = Vec::with_capacity(rows.len());
        for (row, token_id) in rows.into_iter().zip(token_ids) {
            let daily_used = usage_by_token
                .remove(&token_id)
                .unwrap_or(StroopAmount::ZERO);
            out.push(Self::decode_token_summary(row, daily_used, now)?);
        }
        Ok(out)
    }

    fn decode_token_summary(
        row: sqlx::sqlite::SqliteRow,
        daily_used: StroopAmount,
        now: DateTime<Utc>,
    ) -> Result<ScopedTokenSummary, AppError> {
        let token_id: String = row.try_get("token_id")?;
        let decoded = decode_token_policy(&row)?;
        let expires_at: String = row.try_get("expires_at")?;
        let revoked_at: Option<String> = row.try_get("revoked_at")?;
        let status = TokenLifecycleStatus::classify(revoked_at.as_deref(), &expires_at, now);
        Ok(ScopedTokenSummary {
            token_id,
            c_address: row.try_get("c_address")?,
            label: row.try_get("label")?,
            scopes: decoded.scopes,
            per_tx_limit_stroops: decoded.per_tx,
            daily_limit_stroops: decoded.daily,
            daily_spent_or_pending_stroops: daily_used,
            allowed_recipients: decoded.allowed_recipients,
            allowed_contracts: decoded.allowed_contracts,
            expires_at,
            revoked_at,
            status,
            created_at: row.try_get("created_at")?,
        })
    }

    async fn get_token_summary(
        &self,
        token_id: &str,
        now: DateTime<Utc>,
    ) -> Result<Option<ScopedTokenSummary>, AppError> {
        let row = sqlx::query(
            "SELECT token_id, c_address, label, scopes_json, per_tx_limit_stroop,
                    daily_limit_stroop, allowed_recipients, allowed_contracts,
                    expires_at, revoked_at, created_at
             FROM scoped_tokens
             WHERE token_id = ?",
        )
        .bind(token_id)
        .fetch_optional(&self.pool)
        .await?;
        match row {
            Some(r) => {
                let daily_used = self.compute_rolling_24h_used(token_id, now).await?;
                Ok(Some(Self::decode_token_summary(r, daily_used, now)?))
            }
            None => Ok(None),
        }
    }

    /// Authenticates a raw `turq_tok_...` bearer token against stored SHA-256 hashes.
    pub async fn authenticate_bearer_token(
        &self,
        raw_token: &str,
    ) -> Result<AuthenticatedToken, McpErrorCode> {
        if !raw_token.starts_with("turq_tok_") || raw_token.len() < 24 {
            return Err(McpErrorCode::Unauthorized);
        }
        let computed_digest = hash_scoped_token(raw_token);
        let computed_hex = hex::encode(computed_digest);

        let row = sqlx::query(
            "SELECT t.token_id, t.c_address, t.label, t.token_hash, t.scopes_json,
                    t.per_tx_limit_stroop, t.daily_limit_stroop, t.allowed_recipients,
                    t.allowed_contracts, t.expires_at, t.revoked_at, w.is_frozen
             FROM scoped_tokens t
             JOIN wallets w ON t.c_address = w.c_address
             WHERE t.token_hash = ?",
        )
        .bind(&computed_hex)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| McpErrorCode::Unauthorized)?;

        let Some(row) = row else {
            return Err(McpErrorCode::Unauthorized);
        };

        let stored_hash_hex: String = row
            .try_get("token_hash")
            .map_err(|_| McpErrorCode::Unauthorized)?;
        let stored_bytes = hex::decode(stored_hash_hex).map_err(|_| McpErrorCode::Unauthorized)?;
        let stored_arr: [u8; 32] = stored_bytes
            .try_into()
            .map_err(|_| McpErrorCode::Unauthorized)?;
        if !verify_scoped_token_hash(raw_token, &stored_arr) {
            return Err(McpErrorCode::Unauthorized);
        }

        let decoded = decode_token_policy(&row).map_err(|_| McpErrorCode::Unauthorized)?;

        Ok(AuthenticatedToken {
            token_id: row
                .try_get("token_id")
                .map_err(|_| McpErrorCode::Unauthorized)?,
            c_address: row
                .try_get("c_address")
                .map_err(|_| McpErrorCode::Unauthorized)?,
            label: row
                .try_get("label")
                .map_err(|_| McpErrorCode::Unauthorized)?,
            scopes: decoded.scopes,
            per_tx_limit_stroops: decoded.per_tx,
            daily_limit_stroops: decoded.daily,
            allowed_recipients: decoded.allowed_recipients,
            allowed_contracts: decoded.allowed_contracts,
            expires_at: row
                .try_get("expires_at")
                .map_err(|_| McpErrorCode::Unauthorized)?,
            revoked_at: row
                .try_get("revoked_at")
                .map_err(|_| McpErrorCode::Unauthorized)?,
            wallet_is_frozen: row
                .try_get::<i64, _>("is_frozen")
                .map_err(|_| McpErrorCode::Unauthorized)?
                != 0,
        })
    }

    /// Computes exact rolling 24h `PENDING_APPROVAL` + `SUBMITTING` + `APPROVED_SETTLED` stroop usage in Rust (`i128`).
    pub async fn compute_rolling_24h_used(
        &self,
        token_id: &str,
        now: DateTime<Utc>,
    ) -> Result<StroopAmount, AppError> {
        let cutoff = format_rfc3339(now - chrono::TimeDelta::hours(24));
        let rows = sqlx::query_scalar::<_, String>(
            "SELECT amount_stroops
             FROM approval_requests
             WHERE token_id = ?
               AND status IN ('PENDING_APPROVAL', 'SUBMITTING', 'APPROVED_SETTLED')
               AND created_at >= ?",
        )
        .bind(token_id)
        .bind(cutoff)
        .fetch_all(&self.pool)
        .await?;

        let mut total = StroopAmount::ZERO;
        for s in rows {
            let amt: StroopAmount = s.parse()?;
            total = total.checked_add(amt)?;
        }
        Ok(total)
    }

    /// Returns `PolicyGuardrails` snapshot for `token` after auto-expiring stale proposals.
    pub async fn load_policy_guardrails(
        &self,
        token_id: &str,
        now: DateTime<Utc>,
    ) -> Result<PolicyGuardrails, McpErrorCode> {
        #[cfg(any(test, feature = "test-utils"))]
        self.policy_load_count.fetch_add(1, Ordering::Relaxed);
        let row = sqlx::query(
            "SELECT t.c_address, t.scopes_json, t.per_tx_limit_stroop, t.daily_limit_stroop,
                    t.allowed_recipients, t.allowed_contracts, t.expires_at, t.revoked_at,
                    w.is_frozen
             FROM scoped_tokens t
             JOIN wallets w ON t.c_address = w.c_address
             WHERE t.token_id = ?",
        )
        .bind(token_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| McpErrorCode::Unauthorized)?
        .ok_or(McpErrorCode::Unauthorized)?;

        let c_address: String = row
            .try_get("c_address")
            .map_err(|_| McpErrorCode::Unauthorized)?;
        let _ = self
            .expire_stale_approvals_for_wallet(&c_address, now)
            .await;

        let decoded = decode_token_policy(&row).map_err(|_| McpErrorCode::Unauthorized)?;
        let expires_at: String = row
            .try_get("expires_at")
            .map_err(|_| McpErrorCode::Unauthorized)?;
        let revoked_at: Option<String> = row
            .try_get("revoked_at")
            .map_err(|_| McpErrorCode::Unauthorized)?;
        let is_frozen = row
            .try_get::<i64, _>("is_frozen")
            .map_err(|_| McpErrorCode::Unauthorized)?
            != 0;
        let daily_used = self
            .compute_rolling_24h_used(token_id, now)
            .await
            .map_err(|_| McpErrorCode::PolicyLimitExceeded)?;

        Ok(PolicyGuardrails {
            is_frozen,
            is_revoked: revoked_at.is_some(),
            is_expired: parse_rfc3339(&expires_at).is_none_or(|exp| now >= exp),
            scopes: decoded.scopes,
            per_tx_limit_stroops: decoded.per_tx,
            daily_limit_stroops: decoded.daily,
            daily_spent_or_pending_stroops: daily_used,
            allowed_recipients: decoded.allowed_recipients,
            allowed_contracts: decoded.allowed_contracts,
        })
    }

    /// Returns `true` if `recipient` has previously received a settled approval from `c_address`.
    pub async fn is_known_recipient(
        &self,
        c_address: &str,
        recipient: &str,
    ) -> Result<bool, McpErrorCode> {
        let known_exists: i64 = sqlx::query_scalar(
            "SELECT EXISTS(
                 SELECT 1 FROM approval_requests
                 WHERE c_address = ? AND recipient = ? AND status = 'APPROVED_SETTLED'
             )",
        )
        .bind(c_address)
        .bind(recipient)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| McpErrorCode::InvalidInput)?;
        Ok(known_exists != 0)
    }

    /// Returns `true` if any recipient in `recipients` has never received a settled approval
    /// from `c_address`.
    pub async fn has_unknown_recipient(
        &self,
        c_address: &str,
        recipients: &[String],
    ) -> Result<bool, McpErrorCode> {
        if recipients.is_empty() {
            return Ok(false);
        }

        let mut seen = HashSet::with_capacity(recipients.len());
        let mut unique_recipients = Vec::with_capacity(recipients.len());
        for recipient in recipients {
            if seen.insert(recipient.as_str()) {
                unique_recipients.push(recipient.as_str());
            }
        }

        for chunk in unique_recipients.chunks(SQLITE_IN_CHUNK_SIZE) {
            #[cfg(any(test, feature = "test-utils"))]
            self.recipient_lookup_query_count
                .fetch_add(1, Ordering::Relaxed);

            let mut qb: sqlx::QueryBuilder<'_, sqlx::Sqlite> = sqlx::QueryBuilder::new(
                "SELECT COUNT(DISTINCT recipient)
                 FROM approval_requests
                 WHERE c_address = ",
            );
            qb.push_bind(c_address);
            qb.push(" AND status = 'APPROVED_SETTLED' AND recipient IN (");
            let mut separated = qb.separated(", ");
            for recipient in chunk {
                separated.push_bind(*recipient);
            }
            qb.push(")");

            let known_count: i64 = qb
                .build_query_scalar()
                .fetch_one(&self.pool)
                .await
                .map_err(|_| McpErrorCode::InvalidInput)?;

            let expected_count = i64::try_from(chunk.len()).unwrap_or(i64::MAX);
            if known_count < expected_count {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Evaluates transfer guardrails against an already-loaded `PolicyGuardrails` snapshot.
    pub async fn evaluate_transfer_with_policy(
        &self,
        c_address: &str,
        policy: &PolicyGuardrails,
        recipient: &str,
        amount_stroops: StroopAmount,
        is_regulated_asset: bool,
    ) -> Result<Vec<RiskFlag>, McpErrorCode> {
        let is_known_recipient = self.is_known_recipient(c_address, recipient).await?;

        let input = TransferEvaluationInput {
            recipient: recipient.to_owned(),
            amount_stroops,
            is_known_recipient,
            is_regulated_asset,
        };
        validate_transfer_policy(policy, &input)
    }

    /// Evaluates contract-call guardrails against an already-loaded `PolicyGuardrails` snapshot.
    pub fn evaluate_contract_call_with_policy(
        policy: &PolicyGuardrails,
        contract_id: &str,
        estimated_value_stroops: StroopAmount,
        is_verified_dapp: bool,
        recipients: &[String],
        has_unknown_recipient: bool,
        is_regulated_asset: bool,
    ) -> Result<Vec<RiskFlag>, McpErrorCode> {
        let input = ContractCallEvaluationInput {
            contract_id: contract_id.to_owned(),
            estimated_value_stroops,
            is_verified_dapp,
            recipients: recipients.to_vec(),
            has_unknown_recipient,
            is_regulated_asset,
        };
        validate_contract_call_policy(policy, &input)
    }

    /// Inserts a pre-validated and Recording-simulated proposal atomically (call while holding `wallet_lock`).
    pub async fn insert_approval(
        &self,
        params: NewApprovalParams,
    ) -> Result<ApprovalRecord, AppError> {
        let now = Utc::now();
        let expires = now
            + chrono::TimeDelta::seconds(
                i64::try_from(params.ttl_secs)
                    .map_err(|_| AppError::invalid_input("approval ttl overflow"))?,
            );
        let now_str = format_rfc3339(now);
        let exp_str = format_rfc3339(expires);
        let approval_id = format!("apr_{}", Uuid::new_v4().simple());
        let kind_str = approval_kind_to_str(params.kind);
        let status_str = ApprovalStatus::PendingApproval.as_str();
        let args_str = serde_json::to_string(&params.args_json)
            .map_err(|e| AppError::Internal(format!("serialize args_json: {e}")))?;
        let flags_str = serde_json::to_string(&params.risk_flags)
            .map_err(|e| AppError::Internal(format!("serialize risk_flags: {e}")))?;

        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO approval_requests (
                approval_id, c_address, token_id, kind, status, asset_or_contract,
                method, recipient, amount_stroops, args_json, unsigned_xdr,
                risk_flags_json, summary, tx_hash, error_message,
                expires_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)",
        )
        .bind(&approval_id)
        .bind(&params.c_address)
        .bind(&params.token_id)
        .bind(kind_str)
        .bind(status_str)
        .bind(&params.asset_or_contract)
        .bind(&params.method)
        .bind(&params.recipient)
        .bind(params.amount_stroops.to_string())
        .bind(&args_str)
        .bind(&params.unsigned_xdr)
        .bind(&flags_str)
        .bind(&params.summary)
        .bind(&exp_str)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *tx)
        .await?;

        let meta = serde_json::json!({
            "approval_id": &approval_id,
            "kind": params.kind,
            "method": &params.method,
            "risk_flags": &params.risk_flags,
        })
        .to_string();
        Self::insert_activity_tx(
            &mut tx,
            &params.c_address,
            &params.token_id,
            "proposal_created",
            None,
            Some(&params.amount_stroops.to_string()),
            &meta,
            &now_str,
        )
        .await?;
        let token_label: Option<String> =
            sqlx::query_scalar("SELECT label FROM scoped_tokens WHERE token_id = ?")
                .bind(&params.token_id)
                .fetch_optional(&mut *tx)
                .await?;
        tx.commit().await?;

        Ok(ApprovalRecord {
            approval_id,
            c_address: params.c_address,
            token_id: params.token_id,
            token_label,
            kind: params.kind,
            status: ApprovalStatus::PendingApproval,
            asset_or_contract: params.asset_or_contract,
            method: params.method,
            recipient: params.recipient,
            amount_stroops: params.amount_stroops,
            args_json: params.args_json,
            unsigned_xdr: params.unsigned_xdr,
            risk_flags: params.risk_flags,
            summary: params.summary,
            tx_hash: None,
            error_message: None,
            expires_at: exp_str,
            created_at: now_str.clone(),
            updated_at: now_str,
        })
    }

    /// Fetches a single approval request by ID, lazily expiring it if past `expires_at`.
    pub async fn get_approval(
        &self,
        approval_id: &str,
    ) -> Result<Option<ApprovalRecord>, AppError> {
        let now = Utc::now();
        let row = sqlx::query(
            "SELECT ar.*, st.label AS token_label
             FROM approval_requests ar
             LEFT JOIN scoped_tokens st ON st.token_id = ar.token_id
             WHERE ar.approval_id = ?",
        )
        .bind(approval_id)
        .fetch_optional(&self.pool)
        .await?;

        let Some(row) = row else {
            return Ok(None);
        };
        let record = ApprovalRecord::from_reader(&ApprovalRowReader::new(&row))?;
        if record.status == ApprovalStatus::PendingApproval
            && parse_rfc3339(&record.expires_at).is_some_and(|exp| now >= exp)
        {
            let expired = self
                .transition_approval(
                    &record.approval_id,
                    ApprovalStatus::Expired,
                    None,
                    Some("approval request TTL elapsed".to_owned()),
                    "system",
                )
                .await;
            if let Ok(updated) = expired {
                return Ok(Some(updated));
            }
            return self.get_approval_raw(approval_id).await;
        }
        Ok(Some(record))
    }

    async fn get_approval_raw(
        &self,
        approval_id: &str,
    ) -> Result<Option<ApprovalRecord>, AppError> {
        let row = sqlx::query(
            "SELECT ar.*, st.label AS token_label
             FROM approval_requests ar
             LEFT JOIN scoped_tokens st ON st.token_id = ar.token_id
             WHERE ar.approval_id = ?",
        )
        .bind(approval_id)
        .fetch_optional(&self.pool)
        .await?;
        row.as_ref()
            .map(|r| ApprovalRecord::from_reader(&ApprovalRowReader::new(r)))
            .transpose()
    }

    async fn list_approval_projection<T: ApprovalProjection>(
        &self,
        c_address: &str,
        status_filter: Option<ApprovalStatus>,
        limit: u32,
    ) -> Result<Vec<T>, AppError> {
        let now = Utc::now();
        self.expire_stale_approvals_for_wallet(c_address, now)
            .await?;
        let bounded_limit = i64::from(limit.clamp(1, 100));

        let mut qb = QueryBuilder::<Sqlite>::new("SELECT ");
        qb.push(T::COLUMNS);
        qb.push(" FROM approval_requests ar");
        if T::JOIN_SCOPED_TOKENS {
            qb.push(" LEFT JOIN scoped_tokens st ON st.token_id = ar.token_id");
        }
        qb.push(" WHERE ar.c_address = ");
        qb.push_bind(c_address);
        if let Some(status) = status_filter {
            qb.push(" AND ar.status = ");
            qb.push_bind(status.as_str());
        }
        qb.push(" ORDER BY ar.created_at DESC LIMIT ");
        qb.push_bind(bounded_limit);

        let rows = qb.build().fetch_all(&self.pool).await?;
        rows.iter()
            .map(|row| T::from_reader(&ApprovalRowReader::new(row)))
            .collect()
    }

    /// Lists approval requests for `c_address`, optionally filtered by status.
    #[cfg(any(test, feature = "test-utils"))]
    pub async fn list_approvals_for_wallet(
        &self,
        c_address: &str,
        status_filter: Option<ApprovalStatus>,
        limit: u32,
    ) -> Result<Vec<ApprovalRecord>, AppError> {
        self.list_approval_projection(c_address, status_filter, limit)
            .await
    }

    /// Lists projected approval summaries for `c_address`, optionally filtered by
    /// status, without reading `unsigned_xdr` or parsing `args_json`.
    pub async fn list_approval_summaries_for_wallet(
        &self,
        c_address: &str,
        status_filter: Option<ApprovalStatus>,
        limit: u32,
    ) -> Result<Vec<ApprovalSummary>, AppError> {
        self.list_approval_projection(c_address, status_filter, limit)
            .await
    }

    /// Lists projected approval activity rows for `c_address` without reading
    /// `unsigned_xdr` or parsing `args_json` / `risk_flags_json`.
    pub async fn list_approval_activity_for_wallet(
        &self,
        c_address: &str,
        limit: u32,
    ) -> Result<Vec<ApprovalActivityRow>, AppError> {
        self.list_approval_projection(c_address, None, limit).await
    }

    /// Lists recent activity entries formatted for `turq_list_recent_activity`.
    pub async fn list_recent_activity(
        &self,
        c_address: &str,
        limit: u32,
    ) -> Result<Vec<RecentActivityEntry>, AppError> {
        let records = self
            .list_approval_activity_for_wallet(c_address, limit)
            .await?;
        Ok(records
            .into_iter()
            .map(|r| RecentActivityEntry {
                approval_id: Some(r.approval_id),
                kind: r.kind,
                status: r.status,
                summary: r.summary,
                amount_stroops: r.amount_stroops,
                tx_hash: r.tx_hash,
                created_at: r.created_at,
            })
            .collect())
    }

    /// Inserts a standalone row into `activity_log` for server-confirmed wallet actions.
    pub async fn insert_activity_log(
        &self,
        c_address: &str,
        actor: &str,
        action: &str,
        tx_hash: Option<&str>,
        amount_stroops: Option<&str>,
        metadata_json: &str,
    ) -> Result<(), AppError> {
        let now_str = now_rfc3339();
        let mut tx = self.pool.begin().await?;
        Self::insert_activity_tx(
            &mut tx,
            c_address,
            actor,
            action,
            tx_hash,
            amount_stroops,
            metadata_json,
            &now_str,
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Lists recent `activity_log` rows for `c_address` (newest first).
    pub async fn list_activity_log_for_wallet(
        &self,
        c_address: &str,
        limit: u32,
    ) -> Result<Vec<ActivityLogRow>, AppError> {
        let capped = i64::from(limit.clamp(1, 200));
        let rows = sqlx::query(
            "SELECT id, c_address, actor, action, tx_hash, amount_stroops, metadata_json, created_at
             FROM activity_log
             WHERE c_address = ?
             ORDER BY created_at DESC, id DESC
             LIMIT ?",
        )
        .bind(c_address)
        .bind(capped)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter()
            .map(|row| {
                Ok(ActivityLogRow {
                    id: row.try_get("id")?,
                    c_address: row.try_get("c_address")?,
                    actor: row.try_get("actor")?,
                    action: row.try_get("action")?,
                    tx_hash: row.try_get("tx_hash")?,
                    amount_stroops: row.try_get("amount_stroops")?,
                    metadata_json: row.try_get("metadata_json")?,
                    created_at: row.try_get("created_at")?,
                })
            })
            .collect()
    }

    /// Transitions an approval request to `next_status` atomically using compare-and-swap
    /// on the observed current status.
    pub async fn transition_approval(
        &self,
        approval_id: &str,
        next_status: ApprovalStatus,
        tx_hash: Option<String>,
        error_message: Option<String>,
        actor: &str,
    ) -> Result<ApprovalRecord, AppError> {
        let existing = self
            .get_approval_raw(approval_id)
            .await?
            .ok_or_else(|| AppError::not_found("NOT_FOUND", "approval request not found"))?;

        if !existing.status.can_transition_to(next_status) {
            return Err(AppError::conflict(
                "INVALID_APPROVAL_STATE",
                format!(
                    "cannot transition approval {} from {:?} to {:?}",
                    approval_id, existing.status, next_status
                ),
            ));
        }

        let now_str = now_rfc3339();
        let current_str = existing.status.as_str();
        let next_str = next_status.as_str();
        let mut tx = self.pool.begin().await?;
        let res = sqlx::query(
            "UPDATE approval_requests
             SET status = ?, tx_hash = COALESCE(?, tx_hash), error_message = ?, updated_at = ?
             WHERE approval_id = ? AND status = ?",
        )
        .bind(next_str)
        .bind(&tx_hash)
        .bind(&error_message)
        .bind(&now_str)
        .bind(approval_id)
        .bind(current_str)
        .execute(&mut *tx)
        .await?;

        if res.rows_affected() != 1 {
            return Err(AppError::conflict(
                "APPROVAL_ALREADY_FINALIZED",
                "approval request status changed concurrently",
            ));
        }

        let meta = serde_json::json!({
            "approval_id": approval_id,
            "new_status": next_status,
            "error_message": &error_message,
        })
        .to_string();
        Self::insert_activity_tx(
            &mut tx,
            &existing.c_address,
            actor,
            next_str,
            tx_hash.as_deref(),
            Some(&existing.amount_stroops.to_string()),
            &meta,
            &now_str,
        )
        .await?;
        tx.commit().await?;

        self.get_approval_raw(approval_id)
            .await?
            .ok_or_else(|| AppError::Internal("approval disappeared after update".to_owned()))
    }

    /// Persists the deterministic transaction hash on a `SUBMITTING` approval right before
    /// broadcasting to Soroban RPC so startup recovery can reconcile on-chain finality.
    pub async fn record_submitting_tx_hash(
        &self,
        approval_id: &str,
        tx_hash: &str,
    ) -> Result<(), AppError> {
        let now_str = now_rfc3339();
        sqlx::query(
            "UPDATE approval_requests
             SET tx_hash = ?, updated_at = ?
             WHERE approval_id = ? AND status = 'SUBMITTING'",
        )
        .bind(tx_hash)
        .bind(&now_str)
        .bind(approval_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Returns all approval requests currently left in `SUBMITTING` state (used by startup recovery).
    pub async fn list_submitting_approvals(&self) -> Result<Vec<ApprovalRecord>, AppError> {
        let rows = sqlx::query(
            "SELECT ar.*, st.label AS token_label
             FROM approval_requests ar
             LEFT JOIN scoped_tokens st ON st.token_id = ar.token_id
             WHERE ar.status = 'SUBMITTING'
             ORDER BY ar.updated_at ASC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| ApprovalRecord::from_reader(&ApprovalRowReader::new(r)))
            .collect()
    }

    /// Revokes a scoped token owned by `owner_c_address` and cancels its pending approvals.
    pub async fn revoke_token(
        &self,
        owner_c_address: &str,
        token_id: &str,
    ) -> Result<Vec<ApprovalRecord>, AppError> {
        let lock = self.wallet_lock(owner_c_address).await;
        let _guard = lock.lock().await;

        let now_str = now_rfc3339();
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query("SELECT c_address, revoked_at FROM scoped_tokens WHERE token_id = ?")
            .bind(token_id)
            .fetch_optional(&mut *tx)
            .await?;

        let Some(row) = row else {
            return Err(AppError::not_found("NOT_FOUND", "scoped token not found"));
        };
        let bound_c: String = row.try_get("c_address")?;
        if bound_c != owner_c_address {
            return Err(AppError::forbidden(
                "FORBIDDEN",
                "token does not belong to authenticated smart account",
            ));
        }
        let already_revoked: Option<String> = row.try_get("revoked_at")?;
        if already_revoked.is_none() {
            sqlx::query("UPDATE scoped_tokens SET revoked_at = ? WHERE token_id = ?")
                .bind(&now_str)
                .bind(token_id)
                .execute(&mut *tx)
                .await?;
        }

        let cancelled_rows = sqlx::query(
            "UPDATE approval_requests
             SET status = 'CANCELLED_BY_FREEZE',
                 error_message = 'scoped agent token was revoked by wallet owner',
                 updated_at = ?
             WHERE token_id = ? AND status = 'PENDING_APPROVAL'
             RETURNING *",
        )
        .bind(&now_str)
        .bind(token_id)
        .fetch_all(&mut *tx)
        .await?;

        let cancelled: Vec<ApprovalRecord> = cancelled_rows
            .iter()
            .map(|r| ApprovalRecord::from_reader(&ApprovalRowReader::new(r)))
            .collect::<Result<Vec<_>, _>>()?;
        let cancelled_ids: Vec<&str> = cancelled.iter().map(|r| r.approval_id.as_str()).collect();

        let meta = serde_json::json!({
            "token_id": token_id,
            "cancelled_approvals": &cancelled_ids,
        })
        .to_string();
        Self::insert_activity_tx(
            &mut tx,
            owner_c_address,
            "owner",
            "token_revoked",
            None,
            None,
            &meta,
            &now_str,
        )
        .await?;
        tx.commit().await?;

        Ok(cancelled)
    }

    async fn require_pending_pairing_session(&self, pairing_id: &str) -> Result<(), AppError> {
        let existing = self
            .get_pairing_session(pairing_id)
            .await?
            .ok_or_else(|| AppError::not_found("PAIRING_NOT_FOUND", "pairing session not found"))?;
        match existing.status {
            PairingStatus::Pending => Ok(()),
            PairingStatus::Expired => Err(AppError::conflict(
                "PAIRING_EXPIRED",
                "pairing session has expired",
            )),
            other => Err(AppError::conflict(
                "PAIRING_NOT_PENDING",
                format!("pairing session is already {}", pairing_status_str(other)),
            )),
        }
    }

    fn sweep_expired_pairing_tokens(&self, now: DateTime<Utc>) {
        if let Ok(mut guard) = self.ephemeral_pairing_tokens.lock() {
            guard.retain(|_, (_, exp)| *exp > now);
        }
    }

    /// Creates a new browser pairing session storing ONLY the SHA-256 hash of `poll_secret`.
    pub async fn create_pairing_session(
        &self,
        params: NewPairingSessionParams,
        poll_secret_hash: &str,
    ) -> Result<PairingSessionPublic, AppError> {
        let client_name = params.client_name.trim();
        if client_name.is_empty() || client_name.len() > 80 {
            return Err(AppError::invalid_input(
                "client_name must be between 1 and 80 characters",
            ));
        }
        if params.requested_scopes.is_empty() {
            return Err(AppError::invalid_input(
                "at least one requested scope is required",
            ));
        }
        if params.requested_per_tx_limit_stroops.as_i128() < 0
            || params.requested_daily_limit_stroops.as_i128() < 0
            || params.requested_per_tx_limit_stroops > params.requested_daily_limit_stroops
        {
            return Err(AppError::invalid_input(
                "requested_per_tx_limit_stroops must be non-negative and <= requested_daily_limit_stroops",
            ));
        }
        if params.requested_ttl_seconds == 0 || params.requested_ttl_seconds > 365 * 24 * 3_600 {
            return Err(AppError::invalid_input(
                "requested_ttl_seconds must be between 1 and 31536000",
            ));
        }
        if params.pairing_ttl_seconds == 0 || params.pairing_ttl_seconds > 3_600 {
            return Err(AppError::invalid_input(
                "pairing_ttl_seconds must be between 1 and 3600",
            ));
        }

        let now = Utc::now();
        self.sweep_expired_pairing_tokens(now);

        let expires_at = now
            + chrono::TimeDelta::seconds(
                i64::try_from(params.pairing_ttl_seconds)
                    .map_err(|_| AppError::invalid_input("pairing ttl overflow"))?,
            );
        let pairing_id = format!("pair_{}", Uuid::new_v4().simple());
        let scopes_json = serde_json::to_string(&params.requested_scopes)
            .map_err(|e| AppError::Internal(format!("serialize scopes: {e}")))?;
        let now_str = format_rfc3339(now);
        let exp_str = format_rfc3339(expires_at);
        let ttl_i64 = i64::try_from(params.requested_ttl_seconds)
            .map_err(|_| AppError::invalid_input("requested_ttl_seconds overflow"))?;

        sqlx::query(
            "INSERT INTO pairing_sessions (
                pairing_id, user_code, poll_secret_hash, client_name, client_type,
                requested_scopes_json, requested_per_tx_limit_stroop, requested_daily_limit_stroop,
                requested_ttl_seconds, status, c_address, token_id, rejection_reason,
                expires_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, NULL, NULL, ?, ?, ?)",
        )
        .bind(&pairing_id)
        .bind(&params.user_code)
        .bind(poll_secret_hash)
        .bind(client_name)
        .bind(&params.client_type)
        .bind(&scopes_json)
        .bind(params.requested_per_tx_limit_stroops.to_string())
        .bind(params.requested_daily_limit_stroops.to_string())
        .bind(ttl_i64)
        .bind(&exp_str)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;

        Ok(PairingSessionPublic {
            pairing_id,
            user_code: params.user_code,
            client_name: client_name.to_owned(),
            client_type: params.client_type,
            requested_scopes: params.requested_scopes,
            requested_per_tx_limit_stroops: params.requested_per_tx_limit_stroops,
            requested_daily_limit_stroops: params.requested_daily_limit_stroops,
            requested_ttl_seconds: params.requested_ttl_seconds,
            status: PairingStatus::Pending,
            c_address: None,
            token_id: None,
            rejection_reason: None,
            expires_at: exp_str,
            created_at: now_str.clone(),
            updated_at: now_str,
        })
    }

    /// Fetches safe public metadata for `pairing_id`, lazily expiring stale sessions.
    pub async fn get_pairing_session(
        &self,
        pairing_id: &str,
    ) -> Result<Option<PairingSessionPublic>, AppError> {
        let now = Utc::now();
        self.sweep_expired_pairing_tokens(now);

        let row = sqlx::query("SELECT * FROM pairing_sessions WHERE pairing_id = ?")
            .bind(pairing_id)
            .fetch_optional(&self.pool)
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };

        let mut rec = Self::row_to_pairing_session(row)?;
        self.expire_pairing_if_stale(&mut rec, now).await?;
        Ok(Some(rec))
    }

    async fn expire_pairing_if_stale(
        &self,
        rec: &mut PairingSessionPublic,
        now: DateTime<Utc>,
    ) -> Result<(), AppError> {
        if matches!(rec.status, PairingStatus::Pending | PairingStatus::Approved)
            && parse_rfc3339(&rec.expires_at).is_none_or(|exp| now >= exp)
        {
            let now_str = format_rfc3339(now);
            sqlx::query(
                "UPDATE pairing_sessions
                 SET status = 'EXPIRED', updated_at = ?
                 WHERE pairing_id = ? AND status IN ('PENDING', 'APPROVED')",
            )
            .bind(&now_str)
            .bind(&rec.pairing_id)
            .execute(&self.pool)
            .await?;
            if let Ok(mut guard) = self.ephemeral_pairing_tokens.lock() {
                guard.remove(&rec.pairing_id);
            }
            rec.status = PairingStatus::Expired;
            rec.updated_at = now_str;
        }
        Ok(())
    }

    /// Approves a pending pairing session, issues a scoped token, and stages `raw_token` in RAM for single-use pickup.
    pub async fn approve_pairing_session(
        &self,
        pairing_id: &str,
        token_params: NewScopedTokenParams,
        raw_token: Zeroizing<String>,
        token_hash_hex: &str,
    ) -> Result<(PairingSessionPublic, ScopedTokenSummary), AppError> {
        let now = Utc::now();
        self.sweep_expired_pairing_tokens(now);

        self.require_pending_pairing_session(pairing_id).await?;

        let lock = self.wallet_lock(&token_params.c_address).await;
        let _guard = lock.lock().await;

        let now_str = now_rfc3339();
        let mut tx = self.pool.begin().await?;
        let current_row =
            sqlx::query("SELECT status, expires_at FROM pairing_sessions WHERE pairing_id = ?")
                .bind(pairing_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| {
                    AppError::not_found("PAIRING_NOT_FOUND", "pairing session not found")
                })?;

        let status_str: String = current_row.try_get("status")?;
        let exp_str: String = current_row.try_get("expires_at")?;
        if status_str != "PENDING" {
            return Err(AppError::conflict(
                "PAIRING_NOT_PENDING",
                format!("pairing session is already {status_str}"),
            ));
        }
        let exp_dt = parse_rfc3339(&exp_str)
            .ok_or_else(|| AppError::Internal("corrupt pairing_sessions expires_at".to_owned()))?;
        if now >= exp_dt {
            sqlx::query(
                "UPDATE pairing_sessions SET status = 'EXPIRED', updated_at = ? WHERE pairing_id = ? AND status = 'PENDING'",
            )
            .bind(&now_str)
            .bind(pairing_id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Err(AppError::conflict(
                "PAIRING_EXPIRED",
                "pairing session has expired",
            ));
        }

        let summary = Self::insert_scoped_token_tx(&mut tx, token_params, token_hash_hex).await?;
        let updated = sqlx::query(
            "UPDATE pairing_sessions
             SET status = 'APPROVED',
                 c_address = ?,
                 token_id = ?,
                 updated_at = ?
             WHERE pairing_id = ? AND status = 'PENDING'",
        )
        .bind(&summary.c_address)
        .bind(&summary.token_id)
        .bind(&now_str)
        .bind(pairing_id)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::conflict(
                "PAIRING_NOT_PENDING",
                "pairing session is no longer pending",
            ));
        }

        tx.commit().await?;

        {
            let mut guard = self.ephemeral_pairing_tokens.lock().map_err(|_| {
                AppError::Internal("ephemeral pairing token registry poisoned".to_owned())
            })?;
            guard.insert(pairing_id.to_owned(), (raw_token, exp_dt));
        }

        let pairing = self.get_pairing_session(pairing_id).await?.ok_or_else(|| {
            AppError::Internal("pairing session disappeared after approve".to_owned())
        })?;
        Ok((pairing, summary))
    }

    /// Declines a pending pairing session without issuing any token.
    pub async fn reject_pairing_session(
        &self,
        pairing_id: &str,
        reason: Option<&str>,
    ) -> Result<PairingSessionPublic, AppError> {
        self.require_pending_pairing_session(pairing_id).await?;

        let reason_clean = reason
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("declined by wallet owner")
            .to_owned();
        let now_str = now_rfc3339();
        let res = sqlx::query(
            "UPDATE pairing_sessions
             SET status = 'REJECTED',
                 rejection_reason = ?,
                 updated_at = ?
             WHERE pairing_id = ? AND status = 'PENDING'",
        )
        .bind(&reason_clean)
        .bind(&now_str)
        .bind(pairing_id)
        .execute(&self.pool)
        .await?;
        if res.rows_affected() != 1 {
            return Err(AppError::conflict(
                "PAIRING_NOT_PENDING",
                "pairing session is no longer pending",
            ));
        }

        if let Ok(mut guard) = self.ephemeral_pairing_tokens.lock() {
            guard.remove(pairing_id);
        }

        self.get_pairing_session(pairing_id).await?.ok_or_else(|| {
            AppError::Internal("pairing session disappeared after reject".to_owned())
        })
    }

    /// Polls a pairing session using its single-party `poll_secret` and atomically delivers an
    /// approved `raw_token` at most once before scrubbing it from memory.
    pub async fn poll_pairing_session(
        &self,
        pairing_id: &str,
        poll_secret: &str,
    ) -> Result<PairingClaimOutcome, AppError> {
        let now = Utc::now();
        self.sweep_expired_pairing_tokens(now);

        let row = sqlx::query("SELECT * FROM pairing_sessions WHERE pairing_id = ?")
            .bind(pairing_id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| AppError::not_found("PAIRING_NOT_FOUND", "pairing session not found"))?;

        let secret_hash_hex: String = row.try_get("poll_secret_hash")?;
        let stored_bytes = hex::decode(secret_hash_hex)
            .map_err(|_| AppError::Internal("corrupt poll_secret_hash".to_owned()))?;
        let stored_arr: [u8; 32] = stored_bytes
            .try_into()
            .map_err(|_| AppError::Internal("corrupt poll_secret_hash length".to_owned()))?;
        if !verify_scoped_token_hash(poll_secret, &stored_arr) {
            return Err(AppError::unauthorized(
                "INVALID_POLL_SECRET",
                "invalid pairing poll_secret",
            ));
        }

        let mut rec = Self::row_to_pairing_session(row)?;
        self.expire_pairing_if_stale(&mut rec, now).await?;

        match rec.status {
            PairingStatus::Pending => Ok(PairingClaimOutcome::Pending {
                expires_at: rec.expires_at,
            }),
            PairingStatus::Claimed => Ok(PairingClaimOutcome::Claimed {
                expires_at: rec.expires_at,
            }),
            PairingStatus::Rejected => Ok(PairingClaimOutcome::Rejected {
                reason: rec.rejection_reason,
                expires_at: rec.expires_at,
            }),
            PairingStatus::Expired => Ok(PairingClaimOutcome::Expired {
                expires_at: rec.expires_at,
            }),
            PairingStatus::Approved => {
                let now_str = format_rfc3339(now);
                let claim_res = sqlx::query(
                    "UPDATE pairing_sessions
                     SET status = 'CLAIMED', updated_at = ?
                     WHERE pairing_id = ? AND status = 'APPROVED'",
                )
                .bind(&now_str)
                .bind(pairing_id)
                .execute(&self.pool)
                .await?;
                if claim_res.rows_affected() != 1 {
                    return Ok(PairingClaimOutcome::Claimed {
                        expires_at: rec.expires_at,
                    });
                }

                let raw_entry = {
                    let mut guard = self.ephemeral_pairing_tokens.lock().map_err(|_| {
                        AppError::Internal("ephemeral pairing token registry poisoned".to_owned())
                    })?;
                    guard.remove(pairing_id)
                };
                let Some((raw_token, _)) = raw_entry else {
                    return Ok(PairingClaimOutcome::Claimed {
                        expires_at: rec.expires_at,
                    });
                };

                let (Some(c_address), Some(token_id)) = (rec.c_address, rec.token_id) else {
                    return Err(AppError::Internal(
                        "approved pairing session missing c_address or token_id".to_owned(),
                    ));
                };
                let token = self
                    .get_token_summary(&token_id, now)
                    .await?
                    .ok_or_else(|| {
                        AppError::Internal("issued token missing for approved pairing".to_owned())
                    })?;

                Ok(PairingClaimOutcome::Approved {
                    raw_token,
                    token: Box::new(token),
                    c_address,
                    expires_at: rec.expires_at,
                })
            }
        }
    }

    /// Returns `true` if `token_id` has been revoked.
    pub async fn is_token_revoked(&self, token_id: &str) -> Result<bool, AppError> {
        let revoked_at: Option<Option<String>> =
            sqlx::query_scalar("SELECT revoked_at FROM scoped_tokens WHERE token_id = ?")
                .bind(token_id)
                .fetch_optional(&self.pool)
                .await?;
        // Fail closed when the token row is missing.
        Ok(revoked_at.is_none_or(|opt| opt.is_some()))
    }

    /// Toggles Emergency Freeze for `c_address` and cancels all pending approvals when freezing.
    pub async fn set_wallet_frozen(
        &self,
        c_address: &str,
        is_frozen: bool,
        tx_hash: Option<&str>,
    ) -> Result<Vec<ApprovalRecord>, AppError> {
        let lock = self.wallet_lock(c_address).await;
        let _guard = lock.lock().await;

        let now_str = now_rfc3339();
        let mut tx = self.pool.begin().await?;
        let res = sqlx::query("UPDATE wallets SET is_frozen = ? WHERE c_address = ?")
            .bind(i64::from(is_frozen))
            .bind(c_address)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() == 0 {
            return Err(AppError::not_found("NOT_FOUND", "wallet not found"));
        }

        let mut cancelled: Vec<ApprovalRecord> = Vec::new();
        if is_frozen {
            let cancelled_rows = sqlx::query(
                "UPDATE approval_requests
                 SET status = 'CANCELLED_BY_FREEZE',
                     error_message = 'cancelled due to emergency wallet freeze',
                     updated_at = ?
                 WHERE c_address = ? AND status = 'PENDING_APPROVAL'
                 RETURNING *",
            )
            .bind(&now_str)
            .bind(c_address)
            .fetch_all(&mut *tx)
            .await?;
            cancelled = cancelled_rows
                .iter()
                .map(|r| ApprovalRecord::from_reader(&ApprovalRowReader::new(r)))
                .collect::<Result<Vec<_>, _>>()?;
        }

        let cancelled_ids: Vec<&str> = cancelled.iter().map(|r| r.approval_id.as_str()).collect();
        let action = if is_frozen {
            "wallet_frozen"
        } else {
            "wallet_unfrozen"
        };
        let meta = serde_json::json!({
            "is_frozen": is_frozen,
            "cancelled_approvals": &cancelled_ids,
        })
        .to_string();
        Self::insert_activity_tx(
            &mut tx, c_address, "owner", action, tx_hash, None, &meta, &now_str,
        )
        .await?;
        tx.commit().await?;

        Ok(cancelled)
    }

    async fn expire_stale_approvals_for_wallet(
        &self,
        c_address: &str,
        now: DateTime<Utc>,
    ) -> Result<(), AppError> {
        let now_str = format_rfc3339(now);
        let has_expired: i64 = sqlx::query_scalar(
            "SELECT EXISTS(
                 SELECT 1
                 FROM approval_requests
                 WHERE c_address = ?
                   AND status = 'PENDING_APPROVAL'
                   AND expires_at <= ?
             )",
        )
        .bind(c_address)
        .bind(&now_str)
        .fetch_one(&self.pool)
        .await?;

        if has_expired == 0 {
            return Ok(());
        }

        sqlx::query(
            "UPDATE approval_requests
             SET status = 'EXPIRED',
                 error_message = 'approval request TTL elapsed',
                 updated_at = ?
             WHERE c_address = ?
               AND status = 'PENDING_APPROVAL'
               AND expires_at <= ?",
        )
        .bind(&now_str)
        .bind(c_address)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn insert_activity_tx(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        c_address: &str,
        actor: &str,
        action: &str,
        tx_hash: Option<&str>,
        amount_stroops: Option<&str>,
        metadata_json: &str,
        created_at: &str,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO activity_log (c_address, actor, action, tx_hash, amount_stroops, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(c_address)
        .bind(actor)
        .bind(action)
        .bind(tx_hash)
        .bind(amount_stroops)
        .bind(metadata_json)
        .bind(created_at)
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    fn row_to_pairing_session(
        row: sqlx::sqlite::SqliteRow,
    ) -> Result<PairingSessionPublic, AppError> {
        let status_str: String = row.try_get("status")?;
        let scopes_str: String = row.try_get("requested_scopes_json")?;
        let per_tx_str: String = row.try_get("requested_per_tx_limit_stroop")?;
        let daily_str: String = row.try_get("requested_daily_limit_stroop")?;
        let ttl_i64: i64 = row.try_get("requested_ttl_seconds")?;

        Ok(PairingSessionPublic {
            pairing_id: row.try_get("pairing_id")?,
            user_code: row.try_get("user_code")?,
            client_name: row.try_get("client_name")?,
            client_type: row.try_get("client_type")?,
            requested_scopes: serde_json::from_str(&scopes_str)
                .map_err(|e| AppError::Internal(format!("corrupt requested_scopes_json: {e}")))?,
            requested_per_tx_limit_stroops: per_tx_str.parse()?,
            requested_daily_limit_stroops: daily_str.parse()?,
            requested_ttl_seconds: u64::try_from(ttl_i64).map_err(|_| {
                AppError::Internal("corrupt negative requested_ttl_seconds".to_owned())
            })?,
            status: str_to_pairing_status(&status_str)?,
            c_address: row.try_get("c_address")?,
            token_id: row.try_get("token_id")?,
            rejection_reason: row.try_get("rejection_reason")?,
            expires_at: row.try_get("expires_at")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }
}

struct ApprovalRowReader<'a>(&'a SqliteRow);

impl<'a> ApprovalRowReader<'a> {
    fn new(row: &'a SqliteRow) -> Self {
        Self(row)
    }

    fn string(&self, column: &str) -> Result<String, AppError> {
        Ok(self.0.try_get(column)?)
    }

    fn opt_string(&self, column: &str) -> Result<Option<String>, AppError> {
        Ok(self.0.try_get(column)?)
    }

    fn approval_id(&self) -> Result<String, AppError> {
        self.string("approval_id")
    }

    fn c_address(&self) -> Result<String, AppError> {
        self.string("c_address")
    }

    fn token_id(&self) -> Result<String, AppError> {
        self.string("token_id")
    }

    fn token_label(&self) -> Result<Option<String>, AppError> {
        match self.0.try_get("token_label") {
            Ok(label) => Ok(label),
            Err(sqlx::Error::ColumnNotFound(_)) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn kind(&self) -> Result<ApprovalKind, AppError> {
        let raw: String = self.0.try_get("kind")?;
        str_to_approval_kind(&raw)
    }

    fn status(&self) -> Result<ApprovalStatus, AppError> {
        let raw: String = self.0.try_get("status")?;
        str_to_approval_status(&raw)
    }

    fn asset_or_contract(&self) -> Result<String, AppError> {
        self.string("asset_or_contract")
    }

    fn method(&self) -> Result<String, AppError> {
        self.string("method")
    }

    fn recipient(&self) -> Result<Option<String>, AppError> {
        self.opt_string("recipient")
    }

    fn amount_stroops(&self) -> Result<StroopAmount, AppError> {
        let raw: String = self.0.try_get("amount_stroops")?;
        Ok(raw.parse()?)
    }

    fn args_json(&self) -> Result<serde_json::Value, AppError> {
        let raw: String = self.0.try_get("args_json")?;
        serde_json::from_str(&raw)
            .map_err(|e| AppError::Internal(format!("corrupt args_json: {e}")))
    }

    fn unsigned_xdr(&self) -> Result<String, AppError> {
        self.string("unsigned_xdr")
    }

    fn risk_flags(&self) -> Result<Vec<RiskFlag>, AppError> {
        let raw: String = self.0.try_get("risk_flags_json")?;
        serde_json::from_str(&raw)
            .map_err(|e| AppError::Internal(format!("corrupt risk_flags_json: {e}")))
    }

    fn summary(&self) -> Result<String, AppError> {
        self.string("summary")
    }

    fn tx_hash(&self) -> Result<Option<String>, AppError> {
        self.opt_string("tx_hash")
    }

    fn error_message(&self) -> Result<Option<String>, AppError> {
        self.opt_string("error_message")
    }

    fn expires_at(&self) -> Result<String, AppError> {
        self.string("expires_at")
    }

    fn created_at(&self) -> Result<String, AppError> {
        self.string("created_at")
    }

    fn updated_at(&self) -> Result<String, AppError> {
        self.string("updated_at")
    }
}

trait ApprovalProjection: Sized {
    const COLUMNS: &'static str;
    const JOIN_SCOPED_TOKENS: bool;

    fn from_reader(reader: &ApprovalRowReader<'_>) -> Result<Self, AppError>;
}

impl ApprovalProjection for ApprovalRecord {
    const COLUMNS: &'static str = "ar.*, st.label AS token_label";
    const JOIN_SCOPED_TOKENS: bool = true;

    fn from_reader(reader: &ApprovalRowReader<'_>) -> Result<Self, AppError> {
        Ok(Self {
            approval_id: reader.approval_id()?,
            c_address: reader.c_address()?,
            token_id: reader.token_id()?,
            token_label: reader.token_label()?,
            kind: reader.kind()?,
            status: reader.status()?,
            asset_or_contract: reader.asset_or_contract()?,
            method: reader.method()?,
            recipient: reader.recipient()?,
            amount_stroops: reader.amount_stroops()?,
            args_json: reader.args_json()?,
            unsigned_xdr: reader.unsigned_xdr()?,
            risk_flags: reader.risk_flags()?,
            summary: reader.summary()?,
            tx_hash: reader.tx_hash()?,
            error_message: reader.error_message()?,
            expires_at: reader.expires_at()?,
            created_at: reader.created_at()?,
            updated_at: reader.updated_at()?,
        })
    }
}

impl ApprovalProjection for ApprovalSummary {
    const COLUMNS: &'static str = "ar.approval_id, ar.c_address, ar.token_id, \
        st.label AS token_label, ar.kind, ar.status, ar.asset_or_contract, ar.method, \
        ar.recipient, ar.amount_stroops, ar.risk_flags_json, ar.summary, ar.tx_hash, \
        ar.error_message, ar.expires_at, ar.created_at, ar.updated_at";
    const JOIN_SCOPED_TOKENS: bool = true;

    fn from_reader(reader: &ApprovalRowReader<'_>) -> Result<Self, AppError> {
        Ok(Self {
            approval_id: reader.approval_id()?,
            c_address: reader.c_address()?,
            token_id: reader.token_id()?,
            token_label: reader.token_label()?,
            kind: reader.kind()?,
            status: reader.status()?,
            asset_or_contract: reader.asset_or_contract()?,
            method: reader.method()?,
            recipient: reader.recipient()?,
            amount_stroops: reader.amount_stroops()?,
            risk_flags: reader.risk_flags()?,
            summary: reader.summary()?,
            tx_hash: reader.tx_hash()?,
            error_message: reader.error_message()?,
            expires_at: reader.expires_at()?,
            created_at: reader.created_at()?,
            updated_at: reader.updated_at()?,
        })
    }
}

impl ApprovalProjection for ApprovalActivityRow {
    const COLUMNS: &'static str = "ar.approval_id, ar.kind, ar.status, ar.asset_or_contract, \
        ar.method, ar.recipient, ar.amount_stroops, ar.summary, ar.tx_hash, ar.created_at, \
        ar.updated_at";
    const JOIN_SCOPED_TOKENS: bool = false;

    fn from_reader(reader: &ApprovalRowReader<'_>) -> Result<Self, AppError> {
        Ok(Self {
            approval_id: reader.approval_id()?,
            kind: reader.kind()?,
            status: reader.status()?,
            asset_or_contract: reader.asset_or_contract()?,
            method: reader.method()?,
            recipient: reader.recipient()?,
            amount_stroops: reader.amount_stroops()?,
            summary: reader.summary()?,
            tx_hash: reader.tx_hash()?,
            created_at: reader.created_at()?,
            updated_at: reader.updated_at()?,
        })
    }
}

fn str_to_pairing_status(raw: &str) -> Result<PairingStatus, AppError> {
    match raw {
        "PENDING" => Ok(PairingStatus::Pending),
        "APPROVED" => Ok(PairingStatus::Approved),
        "CLAIMED" => Ok(PairingStatus::Claimed),
        "REJECTED" => Ok(PairingStatus::Rejected),
        "EXPIRED" => Ok(PairingStatus::Expired),
        other => Err(AppError::Internal(format!(
            "corrupt pairing status '{other}'"
        ))),
    }
}

/// Formats a UTC datetime in lexically sortable second-precision RFC-3339 format (`Z` suffix).
#[must_use]
pub fn format_rfc3339(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Formats current UTC timestamp as RFC-3339.
#[must_use]
pub fn now_rfc3339() -> String {
    format_rfc3339(Utc::now())
}

/// Parses an RFC-3339 timestamp string into UTC.
#[must_use]
pub fn parse_rfc3339(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

fn approval_kind_to_str(kind: ApprovalKind) -> &'static str {
    match kind {
        ApprovalKind::Transfer => "transfer",
        ApprovalKind::ContractCall => "contract_call",
    }
}

fn str_to_approval_kind(raw: &str) -> Result<ApprovalKind, AppError> {
    match raw {
        "transfer" => Ok(ApprovalKind::Transfer),
        "contract_call" => Ok(ApprovalKind::ContractCall),
        other => Err(AppError::Internal(format!(
            "corrupt approval kind '{other}'"
        ))),
    }
}

struct DecodedTokenPolicy {
    scopes: Vec<TokenScope>,
    per_tx: StroopAmount,
    daily: StroopAmount,
    allowed_recipients: Vec<String>,
    allowed_contracts: Vec<String>,
}

fn decode_token_policy(row: &sqlx::sqlite::SqliteRow) -> Result<DecodedTokenPolicy, AppError> {
    let scopes: Vec<TokenScope> =
        serde_json::from_str(&row.try_get::<String, _>("scopes_json")?)
            .map_err(|e| AppError::Internal(format!("corrupt scopes_json: {e}")))?;
    let per_tx: StroopAmount = row.try_get::<String, _>("per_tx_limit_stroop")?.parse()?;
    let daily: StroopAmount = row.try_get::<String, _>("daily_limit_stroop")?.parse()?;
    let allowed_recipients: Vec<String> =
        serde_json::from_str(&row.try_get::<String, _>("allowed_recipients")?)
            .map_err(|e| AppError::Internal(format!("corrupt allowed_recipients: {e}")))?;
    let allowed_contracts: Vec<String> =
        serde_json::from_str(&row.try_get::<String, _>("allowed_contracts")?)
            .map_err(|e| AppError::Internal(format!("corrupt allowed_contracts: {e}")))?;
    Ok(DecodedTokenPolicy {
        scopes,
        per_tx,
        daily,
        allowed_recipients,
        allowed_contracts,
    })
}

fn pairing_status_str(status: PairingStatus) -> &'static str {
    match status {
        PairingStatus::Pending => "PENDING",
        PairingStatus::Approved => "APPROVED",
        PairingStatus::Claimed => "CLAIMED",
        PairingStatus::Rejected => "REJECTED",
        PairingStatus::Expired => "EXPIRED",
    }
}

/// Parses an approval status query string (`PENDING_APPROVAL`, etc.).
pub fn str_to_approval_status(raw: &str) -> Result<ApprovalStatus, AppError> {
    match raw {
        "PENDING_APPROVAL" => Ok(ApprovalStatus::PendingApproval),
        "SUBMITTING" => Ok(ApprovalStatus::Submitting),
        "APPROVED_SETTLED" => Ok(ApprovalStatus::ApprovedSettled),
        "REJECTED" => Ok(ApprovalStatus::Rejected),
        "EXPIRED" => Ok(ApprovalStatus::Expired),
        "FAILED_ONCHAIN" => Ok(ApprovalStatus::FailedOnchain),
        "CANCELLED_BY_FREEZE" => Ok(ApprovalStatus::CancelledByFreeze),
        _ => Err(AppError::invalid_input(format!(
            "unknown approval status '{raw}'"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn update_wallet_pk_validates_and_updates_atomically() {
        let db = TurqDb::connect(":memory:").await.expect("connect memory");
        let c_address = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
        let pk_old_hex = hex::encode([0x11u8; ML_DSA_65_PK_LEN]);
        let pk_new_upper = hex::encode_upper([0x22u8; ML_DSA_65_PK_LEN]);
        let pk_new_lower = pk_new_upper.to_ascii_lowercase();

        db.upsert_wallet(c_address, &pk_old_hex)
            .await
            .expect("initial upsert");

        // upsert_wallet must still reject conflicting keys with 409 WALLET_PK_MISMATCH.
        let mismatch = db.upsert_wallet(c_address, &pk_new_lower).await;
        assert!(matches!(
            mismatch,
            Err(AppError::Conflict {
                code: "WALLET_PK_MISMATCH",
                ..
            })
        ));

        // Reject all-zero, wrong length, invalid hex, and missing wallet.
        let zero_hex = hex::encode([0u8; ML_DSA_65_PK_LEN]);
        assert!(matches!(
            db.update_wallet_pk(c_address, &zero_hex).await,
            Err(AppError::BadRequest {
                code: "INVALID_INPUT",
                message,
                ..
            }) if message == "ML-DSA-65 public key must not be all zeros"
        ));
        assert!(matches!(
            db.update_wallet_pk(c_address, "aabbcc").await,
            Err(AppError::BadRequest {
                code: "INVALID_INPUT",
                message,
                ..
            }) if message == "new_ml_dsa_pk_hex must decode to exactly 1,952 bytes"
        ));
        assert!(matches!(
            db.update_wallet_pk(c_address, "not-valid-hex!").await,
            Err(AppError::BadRequest {
                code: "INVALID_INPUT",
                message,
                ..
            }) if message == "new_ml_dsa_pk_hex must be valid hex"
        ));
        assert!(matches!(
            db.update_wallet_pk(
                "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
                &pk_new_lower
            )
            .await,
            Err(AppError::NotFound { .. })
        ));

        // Valid update normalizes to lowercase and persists.
        let updated = db
            .update_wallet_pk(c_address, &pk_new_upper)
            .await
            .expect("update_wallet_pk");
        assert_eq!(updated.ml_dsa_pk_hex, pk_new_lower);
        let fetched = db
            .get_wallet(c_address)
            .await
            .expect("get_wallet")
            .expect("wallet exists");
        assert_eq!(fetched.ml_dsa_pk_hex, pk_new_lower);
    }

    #[tokio::test]
    async fn approval_queries_use_expected_indexes_without_temp_btree() {
        let db = TurqDb::connect(":memory:").await.expect("connect memory");
        let c_address = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
        let pk_hex = hex::encode([0x33u8; ML_DSA_65_PK_LEN]);
        db.upsert_wallet(c_address, &pk_hex)
            .await
            .expect("upsert wallet");

        let token = db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: c_address.to_owned(),
                    label: "index-test-agent".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer, TokenScope::ReadActivity],
                    per_tx_limit_stroops: StroopAmount(1_000_000_000),
                    daily_limit_stroops: StroopAmount(10_000_000_000),
                    allowed_recipients: vec![],
                    allowed_contracts: vec![],
                    ttl_seconds: 3_600,
                },
                &hex::encode([0x44u8; 32]),
            )
            .await
            .expect("create scoped token");

        let known_recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
        let unsettled_recipient = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
        let unknown_recipient = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

        let base_time = Utc::now() - chrono::TimeDelta::hours(48);
        let statuses = [
            "APPROVED_SETTLED",
            "REJECTED",
            "EXPIRED",
            "PENDING_APPROVAL",
            "FAILED_ONCHAIN",
        ];

        let mut tx = db.pool().begin().await.expect("begin seed tx");
        for i in 0..1_000i64 {
            let status = if i == 0 {
                "APPROVED_SETTLED"
            } else if i == 1 {
                "REJECTED"
            } else {
                statuses[usize::try_from(i % 5).expect("non-negative modulo")]
            };
            let recipient = if i == 0 {
                known_recipient.to_owned()
            } else if i == 1 {
                unsettled_recipient.to_owned()
            } else {
                format!("G_SEED_RECIPIENT_{:04}", i % 50)
            };
            let created_at = (base_time + chrono::TimeDelta::seconds(i)).to_rfc3339();
            let expires_at = (Utc::now() + chrono::TimeDelta::hours(1)).to_rfc3339();

            sqlx::query(
                "INSERT INTO approval_requests (
                     approval_id, c_address, token_id, kind, status, asset_or_contract,
                     method, recipient, amount_stroops, args_json, unsigned_xdr,
                     risk_flags_json, summary, tx_hash, error_message,
                     expires_at, created_at, updated_at
                 ) VALUES (?, ?, ?, 'transfer', ?, 'XLM', 'transfer', ?, '100', '{}', '', '[]', 'seed', NULL, NULL, ?, ?, ?)",
            )
            .bind(format!("apr_seed_{i:04}"))
            .bind(c_address)
            .bind(&token.token_id)
            .bind(status)
            .bind(recipient)
            .bind(&expires_at)
            .bind(&created_at)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .expect("insert seeded approval");
        }
        tx.commit().await.expect("commit seed tx");

        sqlx::query("ANALYZE")
            .execute(db.pool())
            .await
            .expect("analyze");

        let explain_details = |rows: Vec<sqlx::sqlite::SqliteRow>| -> String {
            rows.into_iter()
                .map(|r| r.try_get::<String, _>("detail").expect("detail column"))
                .collect::<Vec<_>>()
                .join("\n")
        };

        // 1. Unfiltered list_approvals_for_wallet query uses idx_approvals_wallet_created without TEMP B-TREE.
        let unfiltered_plan = explain_details(
            sqlx::query(
                "EXPLAIN QUERY PLAN
                 SELECT * FROM approval_requests
                 WHERE c_address = ?
                 ORDER BY created_at DESC LIMIT ?",
            )
            .bind(c_address)
            .bind(25i64)
            .fetch_all(db.pool())
            .await
            .expect("explain unfiltered"),
        );
        assert!(
            unfiltered_plan.contains("idx_approvals_wallet_created"),
            "expected idx_approvals_wallet_created in plan, got:\n{unfiltered_plan}"
        );
        assert!(
            !unfiltered_plan.contains("TEMP B-TREE"),
            "unexpected TEMP B-TREE in unfiltered plan:\n{unfiltered_plan}"
        );

        // 2. Filtered list_approvals_for_wallet query still uses idx_approvals_wallet_status.
        let filtered_plan = explain_details(
            sqlx::query(
                "EXPLAIN QUERY PLAN
                 SELECT * FROM approval_requests
                 WHERE c_address = ? AND status = ?
                 ORDER BY created_at DESC LIMIT ?",
            )
            .bind(c_address)
            .bind(ApprovalStatus::ApprovedSettled.as_str())
            .bind(25i64)
            .fetch_all(db.pool())
            .await
            .expect("explain filtered"),
        );
        assert!(
            filtered_plan.contains("idx_approvals_wallet_status"),
            "expected idx_approvals_wallet_status in plan, got:\n{filtered_plan}"
        );
        assert!(
            !filtered_plan.contains("TEMP B-TREE"),
            "unexpected TEMP B-TREE in filtered plan:\n{filtered_plan}"
        );

        // 2b. Unfiltered and status-filtered list_approval_summaries_for_wallet queries
        // use idx_approvals_wallet_created and idx_approvals_wallet_status without TEMP B-TREE.
        let summary_unfiltered_plan = explain_details(
            sqlx::query(
                "EXPLAIN QUERY PLAN
                 SELECT approval_id, c_address, token_id, kind, status, asset_or_contract,
                        method, recipient, amount_stroops, risk_flags_json, summary,
                        tx_hash, error_message, expires_at, created_at, updated_at
                 FROM approval_requests
                 WHERE c_address = ?
                 ORDER BY created_at DESC LIMIT ?",
            )
            .bind(c_address)
            .bind(25i64)
            .fetch_all(db.pool())
            .await
            .expect("explain summary unfiltered"),
        );
        assert!(
            summary_unfiltered_plan.contains("idx_approvals_wallet_created"),
            "expected idx_approvals_wallet_created in summary unfiltered plan, got:\n{summary_unfiltered_plan}"
        );
        assert!(
            !summary_unfiltered_plan.contains("TEMP B-TREE"),
            "unexpected TEMP B-TREE in summary unfiltered plan:\n{summary_unfiltered_plan}"
        );

        let summary_filtered_plan = explain_details(
            sqlx::query(
                "EXPLAIN QUERY PLAN
                 SELECT approval_id, c_address, token_id, kind, status, asset_or_contract,
                        method, recipient, amount_stroops, risk_flags_json, summary,
                        tx_hash, error_message, expires_at, created_at, updated_at
                 FROM approval_requests
                 WHERE c_address = ? AND status = ?
                 ORDER BY created_at DESC LIMIT ?",
            )
            .bind(c_address)
            .bind(ApprovalStatus::ApprovedSettled.as_str())
            .bind(25i64)
            .fetch_all(db.pool())
            .await
            .expect("explain summary filtered"),
        );
        assert!(
            summary_filtered_plan.contains("idx_approvals_wallet_status"),
            "expected idx_approvals_wallet_status in summary filtered plan, got:\n{summary_filtered_plan}"
        );
        assert!(
            !summary_filtered_plan.contains("TEMP B-TREE"),
            "unexpected TEMP B-TREE in summary filtered plan:\n{summary_filtered_plan}"
        );

        // 3. Recipient EXISTS query uses COVERING INDEX idx_approvals_wallet_recipient_settled.
        let exists_plan = explain_details(
            sqlx::query(
                "EXPLAIN QUERY PLAN
                 SELECT EXISTS(
                     SELECT 1 FROM approval_requests
                     WHERE c_address = ? AND recipient = ? AND status = 'APPROVED_SETTLED'
                 )",
            )
            .bind(c_address)
            .bind(known_recipient)
            .fetch_all(db.pool())
            .await
            .expect("explain exists"),
        );
        assert!(
            exists_plan.contains("COVERING INDEX idx_approvals_wallet_recipient_settled"),
            "expected COVERING INDEX idx_approvals_wallet_recipient_settled in plan, got:\n{exists_plan}"
        );

        // 4. Functional verification: ordering and known/unknown recipient risk flags.
        let recent = db
            .list_approvals_for_wallet(c_address, None, 10)
            .await
            .expect("list unfiltered approvals");
        assert_eq!(recent.len(), 10);
        assert_eq!(recent[0].approval_id, "apr_seed_0999");
        assert_eq!(recent[9].approval_id, "apr_seed_0990");

        let now = Utc::now();
        let amount = StroopAmount(100_000);
        let policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load policy");

        let known_flags = db
            .evaluate_transfer_with_policy(c_address, &policy, known_recipient, amount, false)
            .await
            .expect("evaluate known recipient");
        assert!(!known_flags.contains(&RiskFlag::NewRecipient));

        let unsettled_flags = db
            .evaluate_transfer_with_policy(c_address, &policy, unsettled_recipient, amount, false)
            .await
            .expect("evaluate unsettled recipient");
        assert!(unsettled_flags.contains(&RiskFlag::NewRecipient));

        let unknown_flags = db
            .evaluate_transfer_with_policy(c_address, &policy, unknown_recipient, amount, false)
            .await
            .expect("evaluate unknown recipient");
        assert!(unknown_flags.contains(&RiskFlag::NewRecipient));
    }

    #[tokio::test]
    async fn evaluate_contract_call_with_policy_covers_all_states() {
        let db = TurqDb::connect(":memory:").await.expect("connect memory");
        let c_address = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
        let allowed_contract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
        let denied_contract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4";
        let pk_hex = hex::encode([0x55u8; ML_DSA_65_PK_LEN]);
        db.upsert_wallet(c_address, &pk_hex)
            .await
            .expect("upsert wallet");

        let token = db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: c_address.to_owned(),
                    label: "contract-policy-parity-agent".to_owned(),
                    scopes: vec![TokenScope::ProposeContractCall],
                    per_tx_limit_stroops: StroopAmount(100_000_000),
                    daily_limit_stroops: StroopAmount(200_000_000),
                    allowed_recipients: vec![],
                    allowed_contracts: vec![allowed_contract.to_owned()],
                    ttl_seconds: 3_600,
                },
                &hex::encode([0x66u8; 32]),
            )
            .await
            .expect("create scoped token");

        let now = Utc::now();
        let policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load policy");

        // 1. Allowed & verified contract call
        let actual_allowed = TurqDb::evaluate_contract_call_with_policy(
            &policy,
            allowed_contract,
            StroopAmount(10_000_000),
            true,
            &[],
            false,
            false,
        );
        assert_eq!(actual_allowed, Ok(vec![]));

        // 2. Allowed & unverified contract call
        let actual_unverified = TurqDb::evaluate_contract_call_with_policy(
            &policy,
            allowed_contract,
            StroopAmount(10_000_000),
            false,
            &[],
            false,
            false,
        );
        assert_eq!(actual_unverified, Ok(vec![RiskFlag::UnverifiedContract]));

        // 3. Denied (not allowlisted) contract call
        let actual_denied = TurqDb::evaluate_contract_call_with_policy(
            &policy,
            denied_contract,
            StroopAmount(10_000_000),
            true,
            &[],
            false,
            false,
        );
        assert_eq!(actual_denied, Err(McpErrorCode::ContractNotAllowlisted));

        // 4. Denied (over per-tx limit) contract call
        let actual_over_limit = TurqDb::evaluate_contract_call_with_policy(
            &policy,
            allowed_contract,
            StroopAmount(150_000_000),
            true,
            &[],
            false,
            false,
        );
        assert_eq!(actual_over_limit, Err(McpErrorCode::PolicyLimitExceeded));

        // 5. Frozen wallet
        db.set_wallet_frozen(c_address, true, None)
            .await
            .expect("freeze wallet");
        let frozen_policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load frozen policy");
        let actual_frozen = TurqDb::evaluate_contract_call_with_policy(
            &frozen_policy,
            allowed_contract,
            StroopAmount(10_000_000),
            true,
            &[],
            false,
            false,
        );
        assert_eq!(actual_frozen, Err(McpErrorCode::WalletFrozen));
    }

    #[tokio::test]
    async fn evaluate_transfer_with_policy_covers_all_states() {
        let db = TurqDb::connect(":memory:").await.expect("connect memory");
        let c_address = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
        let known_recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
        let unknown_recipient = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
        let pk_hex = hex::encode([0x77u8; ML_DSA_65_PK_LEN]);
        db.upsert_wallet(c_address, &pk_hex)
            .await
            .expect("upsert wallet");

        let token = db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: c_address.to_owned(),
                    label: "transfer-policy-parity-agent".to_owned(),
                    scopes: vec![TokenScope::ProposeTransfer],
                    per_tx_limit_stroops: StroopAmount(100_000_000),
                    daily_limit_stroops: StroopAmount(150_000_000),
                    allowed_recipients: vec![],
                    allowed_contracts: vec![],
                    ttl_seconds: 3_600,
                },
                &hex::encode([0x88u8; 32]),
            )
            .await
            .expect("create scoped token");

        // Seed an older settled approval (>24h ago) so known_recipient is known
        // without consuming the rolling 24h daily budget.
        let settled_time = (Utc::now() - chrono::TimeDelta::hours(48)).to_rfc3339();
        let expires_at = (Utc::now() + chrono::TimeDelta::hours(1)).to_rfc3339();
        sqlx::query(
            "INSERT INTO approval_requests (
                 approval_id, c_address, token_id, kind, status, asset_or_contract,
                 method, recipient, amount_stroops, args_json, unsigned_xdr,
                 risk_flags_json, summary, tx_hash, error_message,
                 expires_at, created_at, updated_at
             ) VALUES (?, ?, ?, 'transfer', 'APPROVED_SETTLED', 'XLM', 'transfer', ?, '1000000', '{}', '', '[]', 'seed settled', NULL, NULL, ?, ?, ?)",
        )
        .bind("apr_transfer_parity_settled")
        .bind(c_address)
        .bind(&token.token_id)
        .bind(known_recipient)
        .bind(&expires_at)
        .bind(&settled_time)
        .bind(&settled_time)
        .execute(db.pool())
        .await
        .expect("insert settled approval");

        let now = Utc::now();
        let policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load policy");

        // 1. Known recipient, non-regulated asset
        let actual_known = db
            .evaluate_transfer_with_policy(
                c_address,
                &policy,
                known_recipient,
                StroopAmount(10_000_000),
                false,
            )
            .await;
        assert_eq!(actual_known, Ok(vec![]));

        // 2. Unknown recipient, non-regulated asset
        let actual_unknown = db
            .evaluate_transfer_with_policy(
                c_address,
                &policy,
                unknown_recipient,
                StroopAmount(10_000_000),
                false,
            )
            .await;
        assert_eq!(actual_unknown, Ok(vec![RiskFlag::NewRecipient]));

        // 3. Regulated asset (both known and unknown recipients)
        let actual_regulated_known = db
            .evaluate_transfer_with_policy(
                c_address,
                &policy,
                known_recipient,
                StroopAmount(10_000_000),
                true,
            )
            .await;
        assert_eq!(
            actual_regulated_known,
            Ok(vec![RiskFlag::RegulatedAssetFlag])
        );

        let actual_regulated_unknown = db
            .evaluate_transfer_with_policy(
                c_address,
                &policy,
                unknown_recipient,
                StroopAmount(10_000_000),
                true,
            )
            .await;
        assert_eq!(
            actual_regulated_unknown,
            Ok(vec![RiskFlag::NewRecipient, RiskFlag::RegulatedAssetFlag])
        );

        // 4. Daily limit rejection (seed 120M pending in rolling 24h window; 50M <= 100M per-tx but 170M > 150M daily)
        let recent_time = now.to_rfc3339();
        sqlx::query(
            "INSERT INTO approval_requests (
                 approval_id, c_address, token_id, kind, status, asset_or_contract,
                 method, recipient, amount_stroops, args_json, unsigned_xdr,
                 risk_flags_json, summary, tx_hash, error_message,
                 expires_at, created_at, updated_at
             ) VALUES (?, ?, ?, 'transfer', 'PENDING_APPROVAL', 'XLM', 'transfer', ?, '120000000', '{}', '', '[]', 'seed pending', NULL, NULL, ?, ?, ?)",
        )
        .bind("apr_transfer_parity_pending")
        .bind(c_address)
        .bind(&token.token_id)
        .bind(known_recipient)
        .bind(&expires_at)
        .bind(&recent_time)
        .bind(&recent_time)
        .execute(db.pool())
        .await
        .expect("insert pending approval");

        let used_policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load policy after pending approval");
        let actual_daily_exceeded = db
            .evaluate_transfer_with_policy(
                c_address,
                &used_policy,
                known_recipient,
                StroopAmount(50_000_000),
                false,
            )
            .await;
        assert_eq!(
            actual_daily_exceeded,
            Err(McpErrorCode::PolicyLimitExceeded)
        );

        // 5. Frozen wallet
        db.set_wallet_frozen(c_address, true, None)
            .await
            .expect("freeze wallet");
        let frozen_policy = db
            .load_policy_guardrails(&token.token_id, now)
            .await
            .expect("load frozen policy");
        let actual_frozen = db
            .evaluate_transfer_with_policy(
                c_address,
                &frozen_policy,
                known_recipient,
                StroopAmount(10_000_000),
                false,
            )
            .await;
        assert_eq!(actual_frozen, Err(McpErrorCode::WalletFrozen));
    }

    #[tokio::test]
    async fn has_unknown_recipient_batches_deduplicates_and_chunks() {
        let db = TurqDb::connect(":memory:").await.expect("connect");
        let c_address = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
        let other_wallet = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
        let pk_hex_1 = hex::encode([0x11u8; ML_DSA_65_PK_LEN]);
        let pk_hex_2 = hex::encode([0x22u8; ML_DSA_65_PK_LEN]);
        db.upsert_wallet(c_address, &pk_hex_1)
            .await
            .expect("register primary wallet");
        db.upsert_wallet(other_wallet, &pk_hex_2)
            .await
            .expect("register other wallet");

        let now = Utc::now();
        let now_str = format_rfc3339(now);
        let expires_at = format_rfc3339(now + chrono::TimeDelta::hours(1));

        let token = db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: c_address.to_owned(),
                    label: "Recipient Batch Test".to_owned(),
                    scopes: vec![TokenScope::ProposeContractCall],
                    per_tx_limit_stroops: StroopAmount(100_000_000),
                    daily_limit_stroops: StroopAmount(500_000_000),
                    allowed_recipients: vec![],
                    allowed_contracts: vec![],
                    ttl_seconds: 3600,
                },
                &hex::encode([0x91u8; 32]),
            )
            .await
            .expect("create token");
        let other_token = db
            .create_scoped_token(
                NewScopedTokenParams {
                    c_address: other_wallet.to_owned(),
                    label: "Other Wallet Token".to_owned(),
                    scopes: vec![TokenScope::ProposeContractCall],
                    per_tx_limit_stroops: StroopAmount(100_000_000),
                    daily_limit_stroops: StroopAmount(500_000_000),
                    allowed_recipients: vec![],
                    allowed_contracts: vec![],
                    ttl_seconds: 3600,
                },
                &hex::encode([0x92u8; 32]),
            )
            .await
            .expect("create other token");

        // 1. Empty slice executes 0 SQLite queries and returns false.
        let q0 = db.recipient_lookup_query_count();
        assert_eq!(db.has_unknown_recipient(c_address, &[]).await, Ok(false));
        assert_eq!(db.recipient_lookup_query_count() - q0, 0);

        // Seed 550 known settled recipients (plus a duplicate settled row for recipient 0),
        // one non-settled recipient, and one settled recipient on another wallet.
        let known_recipients: Vec<String> =
            (0..550).map(|i| format!("GRECIPIENT{i:046}")).collect();
        let pending_only = format!("GPENDING{:048}", 1);
        let other_wallet_only = format!("GOTHERWALLET{:044}", 1);
        let completely_unknown = format!("GUNKNOWN{:048}", 1);

        let mut tx = db.pool().begin().await.expect("begin tx");
        for (idx, recipient) in known_recipients.iter().enumerate() {
            sqlx::query(
                "INSERT INTO approval_requests (
                     approval_id, c_address, token_id, kind, status, asset_or_contract,
                     method, recipient, amount_stroops, args_json, unsigned_xdr,
                     risk_flags_json, summary, tx_hash, error_message,
                     expires_at, created_at, updated_at
                 ) VALUES (?, ?, ?, 'transfer', 'APPROVED_SETTLED', 'XLM', 'transfer', ?, '1000', '{}', '', '[]', 'settled', NULL, NULL, ?, ?, ?)",
            )
            .bind(format!("apr_known_{idx}"))
            .bind(c_address)
            .bind(&token.token_id)
            .bind(recipient)
            .bind(&expires_at)
            .bind(&now_str)
            .bind(&now_str)
            .execute(&mut *tx)
            .await
            .expect("insert known settled approval");
        }
        // Extra settled row for recipient 0 to verify COUNT(DISTINCT recipient) handles multiple rows.
        sqlx::query(
            "INSERT INTO approval_requests (
                 approval_id, c_address, token_id, kind, status, asset_or_contract,
                 method, recipient, amount_stroops, args_json, unsigned_xdr,
                 risk_flags_json, summary, tx_hash, error_message,
                 expires_at, created_at, updated_at
             ) VALUES ('apr_known_dup', ?, ?, 'transfer', 'APPROVED_SETTLED', 'XLM', 'transfer', ?, '1000', '{}', '', '[]', 'settled dup', NULL, NULL, ?, ?, ?)",
        )
        .bind(c_address)
        .bind(&token.token_id)
        .bind(&known_recipients[0])
        .bind(&expires_at)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *tx)
        .await
        .expect("insert duplicate settled approval");

        // Non-settled approval must not mark recipient as known.
        sqlx::query(
            "INSERT INTO approval_requests (
                 approval_id, c_address, token_id, kind, status, asset_or_contract,
                 method, recipient, amount_stroops, args_json, unsigned_xdr,
                 risk_flags_json, summary, tx_hash, error_message,
                 expires_at, created_at, updated_at
             ) VALUES ('apr_pending_only', ?, ?, 'transfer', 'PENDING_APPROVAL', 'XLM', 'transfer', ?, '1000', '{}', '', '[]', 'pending', NULL, NULL, ?, ?, ?)",
        )
        .bind(c_address)
        .bind(&token.token_id)
        .bind(&pending_only)
        .bind(&expires_at)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *tx)
        .await
        .expect("insert pending approval");

        // Settled approval on a different wallet must not mark recipient as known on c_address.
        sqlx::query(
            "INSERT INTO approval_requests (
                 approval_id, c_address, token_id, kind, status, asset_or_contract,
                 method, recipient, amount_stroops, args_json, unsigned_xdr,
                 risk_flags_json, summary, tx_hash, error_message,
                 expires_at, created_at, updated_at
             ) VALUES ('apr_other_wallet', ?, ?, 'transfer', 'APPROVED_SETTLED', 'XLM', 'transfer', ?, '1000', '{}', '', '[]', 'other wallet', NULL, NULL, ?, ?, ?)",
        )
        .bind(other_wallet)
        .bind(&other_token.token_id)
        .bind(&other_wallet_only)
        .bind(&expires_at)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *tx)
        .await
        .expect("insert other wallet approval");
        tx.commit().await.expect("commit");

        // 2. All known recipients within one chunk -> false in 1 query.
        let q_known = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &known_recipients[..10])
                .await,
            Ok(false)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_known, 1);

        // 3. One unknown recipient among known ones -> true in 1 query.
        let mut with_unknown = known_recipients[..5].to_vec();
        with_unknown.push(completely_unknown.clone());
        let q_unknown = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &with_unknown).await,
            Ok(true)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_unknown, 1);

        // Pending-only and other-wallet recipients are still unknown for c_address.
        assert_eq!(
            db.has_unknown_recipient(c_address, &[known_recipients[0].clone(), pending_only])
                .await,
            Ok(true)
        );
        assert_eq!(
            db.has_unknown_recipient(c_address, &[known_recipients[0].clone(), other_wallet_only])
                .await,
            Ok(true)
        );

        // 4. Duplicate recipients must not skew distinct counts (and deduplicate before chunking).
        let duplicated_known = vec![
            known_recipients[0].clone(),
            known_recipients[0].clone(),
            known_recipients[1].clone(),
            known_recipients[1].clone(),
        ];
        let q_dup = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &duplicated_known).await,
            Ok(false)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_dup, 1);

        let duplicated_with_unknown = vec![
            known_recipients[0].clone(),
            known_recipients[0].clone(),
            completely_unknown.clone(),
            completely_unknown.clone(),
        ];
        assert_eq!(
            db.has_unknown_recipient(c_address, &duplicated_with_unknown)
                .await,
            Ok(true)
        );

        // 5. Batch > 500 unique recipients spans 2 chunks (500 + 50).
        let q_chunked_all_known = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &known_recipients).await,
            Ok(false)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_chunked_all_known, 2);

        // Unknown recipient in chunk 1 short-circuits after 1 query.
        let mut unknown_in_first_chunk = known_recipients.clone();
        unknown_in_first_chunk[10] = completely_unknown.clone();
        let q_short_circuit = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &unknown_in_first_chunk)
                .await,
            Ok(true)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_short_circuit, 1);

        // Unknown recipient in chunk 2 executes 2 queries and returns true.
        let mut unknown_in_second_chunk = known_recipients.clone();
        unknown_in_second_chunk.push(completely_unknown);
        let q_second_chunk = db.recipient_lookup_query_count();
        assert_eq!(
            db.has_unknown_recipient(c_address, &unknown_in_second_chunk)
                .await,
            Ok(true)
        );
        assert_eq!(db.recipient_lookup_query_count() - q_second_chunk, 2);
    }

    #[test]
    fn token_lifecycle_status_classify_and_serialize() {
        let now = parse_rfc3339("2026-06-15T12:00:00Z").expect("valid now");
        let future = "2026-06-15T12:00:01Z";
        let exact = "2026-06-15T12:00:00Z";
        let past = "2026-06-15T11:59:59Z";

        assert_eq!(
            TokenLifecycleStatus::classify(None, future, now),
            TokenLifecycleStatus::Active
        );
        assert_eq!(
            TokenLifecycleStatus::classify(None, exact, now),
            TokenLifecycleStatus::Expired
        );
        assert_eq!(
            TokenLifecycleStatus::classify(None, past, now),
            TokenLifecycleStatus::Expired
        );
        assert_eq!(
            TokenLifecycleStatus::classify(None, "not-a-timestamp", now),
            TokenLifecycleStatus::Expired
        );
        // Revoked takes precedence over both active and expired timestamps.
        assert_eq!(
            TokenLifecycleStatus::classify(Some("2026-06-15T10:00:00Z"), future, now),
            TokenLifecycleStatus::Revoked
        );
        assert_eq!(
            TokenLifecycleStatus::classify(Some("2026-06-15T10:00:00Z"), past, now),
            TokenLifecycleStatus::Revoked
        );

        assert_eq!(
            serde_json::to_string(&TokenLifecycleStatus::Active).expect("serialize active"),
            "\"active\""
        );
        assert_eq!(
            serde_json::to_string(&TokenLifecycleStatus::Expired).expect("serialize expired"),
            "\"expired\""
        );
        assert_eq!(
            serde_json::to_string(&TokenLifecycleStatus::Revoked).expect("serialize revoked"),
            "\"revoked\""
        );
    }

    #[tokio::test]
    async fn list_tokens_for_wallet_reports_active_expired_and_revoked_statuses() {
        let db = TurqDb::connect(":memory:").await.expect("connect memory");
        let c_address = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
        let pk_hex = hex::encode([0x44u8; ML_DSA_65_PK_LEN]);
        db.upsert_wallet(c_address, &pk_hex)
            .await
            .expect("upsert wallet");

        let make_params = |label: &str| NewScopedTokenParams {
            c_address: c_address.to_owned(),
            label: label.to_owned(),
            scopes: vec![TokenScope::ReadBalances],
            per_tx_limit_stroops: StroopAmount(10_000_000),
            daily_limit_stroops: StroopAmount(50_000_000),
            allowed_recipients: vec![],
            allowed_contracts: vec![],
            ttl_seconds: 3_600,
        };

        let active_summary = db
            .create_scoped_token(make_params("active-agent"), &hex::encode([0x11u8; 32]))
            .await
            .expect("create active token");
        assert_eq!(active_summary.status, TokenLifecycleStatus::Active);

        let expired_summary = db
            .create_scoped_token(make_params("expired-agent"), &hex::encode([0x22u8; 32]))
            .await
            .expect("create expired token");

        let revoked_summary = db
            .create_scoped_token(make_params("revoked-agent"), &hex::encode([0x33u8; 32]))
            .await
            .expect("create revoked token");

        let revoked_and_expired_summary = db
            .create_scoped_token(
                make_params("revoked-expired-agent"),
                &hex::encode([0x44u8; 32]),
            )
            .await
            .expect("create revoked+expired token");

        let past_exp = format_rfc3339(Utc::now() - chrono::TimeDelta::seconds(60));
        sqlx::query("UPDATE scoped_tokens SET expires_at = ? WHERE token_id IN (?, ?)")
            .bind(&past_exp)
            .bind(&expired_summary.token_id)
            .bind(&revoked_and_expired_summary.token_id)
            .execute(&db.pool)
            .await
            .expect("backdate expires_at");

        db.revoke_token(c_address, &revoked_summary.token_id)
            .await
            .expect("revoke active token");
        db.revoke_token(c_address, &revoked_and_expired_summary.token_id)
            .await
            .expect("revoke expired token");

        let listed = db
            .list_tokens_for_wallet(c_address)
            .await
            .expect("list tokens");
        let by_id: HashMap<&str, &ScopedTokenSummary> = listed
            .iter()
            .map(|tok| (tok.token_id.as_str(), tok))
            .collect();

        assert_eq!(
            by_id[active_summary.token_id.as_str()].status,
            TokenLifecycleStatus::Active
        );
        assert_eq!(
            by_id[expired_summary.token_id.as_str()].status,
            TokenLifecycleStatus::Expired
        );
        assert_eq!(
            by_id[revoked_summary.token_id.as_str()].status,
            TokenLifecycleStatus::Revoked
        );
        assert_eq!(
            by_id[revoked_and_expired_summary.token_id.as_str()].status,
            TokenLifecycleStatus::Revoked
        );

        // Verify JSON serialization includes the expected snake_case status strings.
        let expired_json =
            serde_json::to_value(by_id[expired_summary.token_id.as_str()]).expect("json value");
        assert_eq!(expired_json["status"], serde_json::json!("expired"));
    }
}
