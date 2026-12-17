#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Turq backend server (`turq-server`): SQLite persistence, replay-protected ML-DSA-65
//! admin proof verification, Testnet fee-payer relayer & faucet, classic `G...` quantum auditor,
//! REST/SSE API, and the 8-tool Turq MCP Server (Streamable HTTP & Stdio).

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
pub mod tx_builder;
pub mod xdr_guard;

pub use config::ServerConfig;
pub use routes::build_router;
pub use state::AppState;
