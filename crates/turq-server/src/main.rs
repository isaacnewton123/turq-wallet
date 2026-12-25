#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Binary entrypoint for `turq-server` supporting both HTTP/SSE + `/mcp` and `--mcp-stdio`.

use std::net::SocketAddr;

use turq_server::{build_router, mcp::run_mcp_stdio, AppState, ServerConfig};
use zeroize::Zeroizing;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let is_stdio = std::env::args().any(|arg| arg == "--mcp-stdio");
    let config = ServerConfig::from_env();
    let state = match AppState::initialize(config).await {
        Ok(s) => s,
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize turq-server state");
            std::process::exit(1);
        }
    };

    if is_stdio {
        let token = match std::env::var("TURQ_AGENT_TOKEN").map(Zeroizing::new) {
            Ok(v) if !v.trim().is_empty() => v,
            _ => {
                tracing::error!("TURQ_AGENT_TOKEN is required when launching with --mcp-stdio");
                std::process::exit(1);
            }
        };
        if let Err(err) = run_mcp_stdio(state, token).await {
            tracing::error!(error = %err, "MCP stdio transport terminated with error");
            std::process::exit(1);
        }
        return;
    }

    if state.config.friendbot_url.is_some() {
        match state.relayer.ensure_funded().await {
            Ok((_, balance)) => {
                tracing::info!(
                    relayer = %state.relayer.g_address(),
                    balance_stroops = %balance,
                    "relayer G... account verified funded on ledger"
                );
            }
            Err(err) => {
                tracing::warn!(
                    relayer = %state.relayer.g_address(),
                    error = %err,
                    "startup Friendbot check failed; relayer will retry on first write transaction"
                );
            }
        }
    }

    let listener = match tokio::net::TcpListener::bind(&state.config.bind_addr).await {
        Ok(l) => l,
        Err(err) => {
            tracing::error!(addr = %state.config.bind_addr, error = %err, "failed to bind TCP listener");
            std::process::exit(1);
        }
    };

    tracing::info!(
        addr = %state.config.bind_addr,
        relayer = %state.relayer.g_address(),
        "turq-server listening (REST/SSE + Streamable HTTP /mcp)"
    );

    let app = build_router(state);
    if let Err(err) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    {
        tracing::error!(error = %err, "HTTP server exited with error");
        std::process::exit(1);
    }
}
