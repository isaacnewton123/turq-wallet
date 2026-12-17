#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! CLI binary entrypoint for `turq-agent-demo`.

use std::time::Duration;

use turq_agent_demo::{run_demo_flow, DemoConfig, DEFAULT_DEMO_RECIPIENT};
use turq_types::StroopAmount;

#[tokio::main]
async fn main() {
    let mcp_url = std::env::var("TURQ_MCP_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:4000/mcp".to_owned());

    let token = match std::env::var("TURQ_AGENT_TOKEN") {
        Ok(val) if !val.trim().is_empty() => val,
        _ => {
            eprintln!("error: TURQ_AGENT_TOKEN environment variable is required");
            std::process::exit(1);
        }
    };

    let mut cfg = match DemoConfig::new(mcp_url, token) {
        Ok(c) => c,
        Err(err) => {
            eprintln!("error: {err}");
            std::process::exit(1);
        }
    };

    if let Ok(rec) = std::env::var("TURQ_DEMO_RECIPIENT") {
        if !rec.trim().is_empty() {
            cfg.recipient = rec.trim().to_owned();
        }
    } else {
        cfg.recipient = DEFAULT_DEMO_RECIPIENT.to_owned();
    }

    if let Ok(audit_addr) = std::env::var("TURQ_DEMO_AUDIT_ADDRESS") {
        if !audit_addr.trim().is_empty() {
            cfg.audit_g_address = Some(audit_addr.trim().to_owned());
        }
    }

    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--mcp-url" => {
                if let Some(val) = args.next() {
                    cfg.mcp_url = val;
                }
            }
            "--recipient" => {
                if let Some(val) = args.next() {
                    cfg.recipient = val;
                }
            }
            "--audit-address" => {
                if let Some(val) = args.next() {
                    cfg.audit_g_address = Some(val);
                }
            }
            "--amount-stroops" => {
                if let Some(val) = args.next() {
                    match val.parse::<StroopAmount>() {
                        Ok(amt) => cfg.amount_stroops = amt,
                        Err(e) => {
                            eprintln!("invalid --amount-stroops: {e}");
                            std::process::exit(1);
                        }
                    }
                }
            }
            "--poll-timeout-secs" => {
                if let Some(val) = args.next() {
                    if let Ok(secs) = val.parse::<u64>() {
                        cfg.poll_timeout = Duration::from_secs(secs);
                    }
                }
            }
            "--no-wait" => {
                cfg.wait_for_approval = false;
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }

    let mut stdout = std::io::stdout();
    if let Err(err) = run_demo_flow(&cfg, &mut stdout).await {
        eprintln!("turq-agent-demo failed: {err}");
        std::process::exit(1);
    }
}
