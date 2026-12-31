#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Turq HTTP/SSE API, Testnet fee-payer relayer, classic account auditor, and MCP server.

pub mod activity;
pub mod auditor;
pub mod auth;
pub mod config;
pub mod dapps;
pub mod db;
pub mod error;
pub mod mcp;
pub mod rate_limit;
pub mod relayer;
pub mod routes;
pub mod state;
pub mod stellar_rpc;
#[cfg(any(test, feature = "test-utils"))]
pub mod test_fixtures;
pub mod tx_builder;
pub mod xdr_guard;

pub use config::ServerConfig;
pub use routes::build_router;
pub use state::AppState;

pub(crate) fn lock_or_recover<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
