#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Standalone headless Rust MCP client exercising the complete Turq agent workflow:
//! preflight overview -> policy verification -> classic G... quantum audit ->
//! transfer proposal -> risk & approval URL reporting -> status polling -> activity check.

use std::{io::Write, time::Duration};

use rmcp::{
    model::{CallToolRequestParams, CallToolResult, JsonObject},
    transport::streamable_http_client::{
        StreamableHttpClientTransport, StreamableHttpClientTransportConfig,
    },
    ServiceExt,
};
use serde::de::DeserializeOwned;
use turq_types::{
    ApprovalStatus, AuditClassicAccountInput, ClassicAuditReport, GetApprovalStatusInput,
    GetApprovalStatusOutput, GetPolicyStatusOutput, GetWalletOverviewOutput, ListDappsInput,
    ListDappsOutput, ListRecentActivityInput, ListRecentActivityOutput, McpErrorPayload,
    ProposeActionOutput, ProposeTransferInput, StroopAmount, NATIVE_XLM_SAC_TESTNET,
};
use zeroize::Zeroizing;

/// Default Stellar Testnet recipient used if `--recipient` / `TURQ_DEMO_RECIPIENT` is omitted.
pub const DEFAULT_DEMO_RECIPIENT: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/// Errors returned by `turq-agent-demo`.
#[derive(Debug, thiserror::Error)]
pub enum DemoError {
    /// Missing or malformed agent configuration.
    #[error("configuration error: {0}")]
    Config(String),
    /// Unrecognized CLI flag passed to `turq-agent-demo`.
    #[error("unknown argument: {0}")]
    UnknownArg(String),
    /// MCP transport or handshake error.
    #[error("MCP transport error: {0}")]
    Transport(String),
    /// Structured error returned by a Turq MCP tool (`isError: true`).
    #[error("MCP tool {tool} rejected ({code}): {message}", code = .payload.error_code, message = .payload.message)]
    ToolRejected {
        /// Invoked tool name.
        tool: String,
        /// Structured error payload returned by Turq MCP.
        payload: McpErrorPayload,
    },
    /// Unexpected tool output payload shape.
    #[error("protocol decode error: {0}")]
    Decode(String),
    /// Timed out waiting for terminal approval resolution.
    #[error("timed out after {0:?} waiting for human ML-DSA-65 approval")]
    Timeout(Duration),
    /// Failed writing output to stdout/buffer.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Configuration for running the end-to-end `turq-agent-demo` verification sequence.
#[derive(Debug, Clone)]
pub struct DemoConfig {
    /// Streamable HTTP endpoint for `turq-server` (e.g. `http://127.0.0.1:4000/mcp`).
    pub mcp_url: String,
    /// Raw `turq_tok_...` bearer secret (without `"Bearer "` prefix).
    pub agent_token: Zeroizing<String>,
    /// Optional classic `G...` address to audit (`None` falls back to `recipient` if `G...`).
    pub audit_g_address: Option<String>,
    /// Transfer destination (`G...` or `C...`).
    pub recipient: String,
    /// Asset SAC contract address (defaults to Native XLM SAC on Testnet).
    pub asset_sac: String,
    /// Transfer amount in stroops.
    pub amount_stroops: StroopAmount,
    /// Optional human-readable invoice/memo note.
    pub memo: Option<String>,
    /// Polling interval between `turq_get_approval_status` checks.
    pub poll_interval: Duration,
    /// Maximum time to wait for terminal approval status.
    pub poll_timeout: Duration,
    /// Whether to poll until terminal approval state (`false` stops right after queueing proposal).
    pub wait_for_approval: bool,
}

impl DemoConfig {
    /// Constructs configuration, normalizing any accidental `"Bearer "` prefix on `agent_token`.
    pub fn new(
        mcp_url: impl Into<String>,
        agent_token: impl Into<String>,
    ) -> Result<Self, DemoError> {
        let raw_tok = agent_token.into();
        let trimmed = raw_tok.trim();
        let normalized = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
            .unwrap_or(trimmed)
            .trim()
            .to_owned();
        if normalized.is_empty() {
            return Err(DemoError::Config(
                "TURQ_AGENT_TOKEN must not be empty".to_owned(),
            ));
        }

        Ok(Self {
            mcp_url: mcp_url.into(),
            agent_token: Zeroizing::new(normalized),
            audit_g_address: None,
            recipient: DEFAULT_DEMO_RECIPIENT.to_owned(),
            asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
            amount_stroops: StroopAmount(10_000_000),
            memo: Some("Turq MCP CLI verification".to_owned()),
            poll_interval: Duration::from_secs(2),
            poll_timeout: Duration::from_secs(120),
            wait_for_approval: true,
        })
    }

    /// Builds [`DemoConfig`] from CLI arguments and an environment variable lookup closure.
    pub fn from_args_and_env<I, S, F>(args: I, get_env: F) -> Result<Self, DemoError>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
        F: Fn(&str) -> Option<String>,
    {
        let non_empty_env = |key: &str| {
            get_env(key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };

        let mcp_url =
            non_empty_env("TURQ_MCP_URL").unwrap_or_else(|| "http://127.0.0.1:4000/mcp".to_owned());
        let token = non_empty_env("TURQ_AGENT_TOKEN").ok_or_else(|| {
            DemoError::Config("TURQ_AGENT_TOKEN environment variable is required".to_owned())
        })?;

        let mut cfg = Self::new(mcp_url, token)?;
        if let Some(rec) = non_empty_env("TURQ_DEMO_RECIPIENT") {
            cfg.recipient = rec;
        }
        if let Some(audit_addr) = non_empty_env("TURQ_DEMO_AUDIT_ADDRESS") {
            cfg.audit_g_address = Some(audit_addr);
        }

        let mut iter = args.into_iter().map(Into::into);
        while let Some(flag) = iter.next() {
            match flag.as_str() {
                "--mcp-url" => {
                    cfg.mcp_url = next_flag_value("--mcp-url", &mut iter)?;
                }
                "--recipient" => {
                    cfg.recipient = next_flag_value("--recipient", &mut iter)?;
                }
                "--audit-address" => {
                    cfg.audit_g_address = Some(next_flag_value("--audit-address", &mut iter)?);
                }
                "--amount-stroops" => {
                    let raw = next_flag_value("--amount-stroops", &mut iter)?;
                    let amt = raw
                        .parse::<StroopAmount>()
                        .map_err(|e| DemoError::Config(format!("invalid --amount-stroops: {e}")))?;
                    if amt.as_i128() <= 0 {
                        return Err(DemoError::Config(
                            "--amount-stroops must be strictly positive".to_owned(),
                        ));
                    }
                    cfg.amount_stroops = amt;
                }
                "--poll-timeout-secs" => {
                    let raw = next_flag_value("--poll-timeout-secs", &mut iter)?;
                    let secs = raw.parse::<u64>().map_err(|e| {
                        DemoError::Config(format!("invalid --poll-timeout-secs: {e}"))
                    })?;
                    if secs == 0 {
                        return Err(DemoError::Config(
                            "--poll-timeout-secs must be greater than zero".to_owned(),
                        ));
                    }
                    cfg.poll_timeout = Duration::from_secs(secs);
                }
                "--no-wait" => {
                    cfg.wait_for_approval = false;
                }
                _ => return Err(DemoError::UnknownArg(flag)),
            }
        }

        Ok(cfg)
    }
}

fn next_flag_value(
    flag: &str,
    iter: &mut impl Iterator<Item = String>,
) -> Result<String, DemoError> {
    let val = iter
        .next()
        .ok_or_else(|| DemoError::Config(format!("{flag} requires a value")))?;
    let trimmed = val.trim().to_owned();
    if trimmed.is_empty() {
        return Err(DemoError::Config(format!(
            "{flag} requires a non-empty value"
        )));
    }
    Ok(trimmed)
}

/// Summary captured after completing the Turq MCP client verification run.
#[derive(Debug, Clone)]
pub struct DemoRunSummary {
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// Audited classic `G...` report, if run.
    pub audit_report: Option<ClassicAuditReport>,
    /// Curated dApps returned by `turq_list_dapps`.
    pub dapps_count: usize,
    /// Queued proposal metadata (`approval_id`, `approval_url`, `risk_flags`).
    pub proposal: ProposeActionOutput,
    /// Final polled approval status, if `wait_for_approval == true`.
    pub final_status: Option<GetApprovalStatusOutput>,
    /// Recent activity count observed after completion.
    pub activity_count: usize,
}

/// Executes the full `AGENTS.md` Turq MCP playbook against a live Streamable HTTP server.
pub async fn run_demo_flow(
    config: &DemoConfig,
    out: &mut dyn Write,
) -> Result<DemoRunSummary, DemoError> {
    let transport_cfg = StreamableHttpClientTransportConfig::with_uri(config.mcp_url.as_str())
        .auth_header(config.agent_token.as_str());
    let transport = StreamableHttpClientTransport::from_config(transport_cfg);

    let client = ().serve(transport).await.map_err(|e| {
        DemoError::Transport(format!("failed to connect to {}: {e}", config.mcp_url))
    })?;

    let tools = client
        .list_all_tools()
        .await
        .map_err(|e| DemoError::Transport(format!("list_tools failed: {e}")))?;
    writeln!(
        out,
        "Connected to Turq MCP ({} tools discovered)",
        tools.len()
    )?;

    // Step 1: Preflight wallet overview & policy status.
    let overview: GetWalletOverviewOutput =
        call_typed_tool(&client, "turq_get_wallet_overview", None).await?;
    let policy: GetPolicyStatusOutput =
        call_typed_tool(&client, "turq_get_policy_status", None).await?;

    writeln!(
        out,
        "Wallet: {} (deployed={}, frozen={})",
        overview.c_address, overview.deployed, overview.is_frozen
    )?;
    writeln!(
        out,
        "Policy [{}]: per_tx_cap={} XLM, remaining_24h={} XLM",
        policy.label,
        policy.per_tx_limit_stroops.format_units_7(),
        policy.daily_remaining_stroops.format_units_7()
    )?;

    // Step 2: Inspect curated dApps directory.
    let dapps: ListDappsOutput = call_typed_tool(
        &client,
        "turq_list_dapps",
        Some(to_json_object(&ListDappsInput {
            category: Some("all".to_owned()),
        })?),
    )
    .await?;

    // Step 3: Classic G... quantum audit before interacting or migrating.
    let audit_target = config.audit_g_address.as_deref().or_else(|| {
        if config.recipient.starts_with('G') {
            Some(config.recipient.as_str())
        } else {
            None
        }
    });
    let audit_report = if let Some(g_addr) = audit_target {
        let report: ClassicAuditReport = call_typed_tool(
            &client,
            "turq_audit_classic_account",
            Some(to_json_object(&AuditClassicAccountInput {
                g_address: g_addr.to_owned(),
            })?),
        )
        .await?;
        writeln!(
            out,
            "Classic Audit {}: tier={:?}, quantum_vulnerable={}, assets={}",
            report.g_address,
            report.exposure_tier,
            report.quantum_vulnerable,
            report.assets.len()
        )?;
        Some(report)
    } else {
        None
    };

    // Step 4: Propose transfer (queues PENDING_APPROVAL, never auto-broadcasts).
    let proposal: ProposeActionOutput = call_typed_tool(
        &client,
        "turq_propose_transfer",
        Some(to_json_object(&ProposeTransferInput {
            recipient: config.recipient.clone(),
            asset_sac: config.asset_sac.clone(),
            amount_stroops: config.amount_stroops,
            memo: config.memo.clone(),
        })?),
    )
    .await?;

    writeln!(
        out,
        "Queued Proposal {} [{}]: {} | risk_flags={:?}\nApprove with ML-DSA-65 at: {}",
        proposal.approval_id,
        format_status(proposal.status),
        proposal.summary,
        proposal.risk_flags,
        proposal.approval_url
    )?;
    out.flush()?;

    // Step 5: Poll until terminal state if requested.
    let final_status = if config.wait_for_approval {
        let deadline = tokio::time::Instant::now() + config.poll_timeout;
        loop {
            let status: GetApprovalStatusOutput = call_typed_tool(
                &client,
                "turq_get_approval_status",
                Some(to_json_object(&GetApprovalStatusInput {
                    approval_id: proposal.approval_id.clone(),
                })?),
            )
            .await?;

            if status.status.is_terminal() {
                writeln!(
                    out,
                    "Terminal Approval Status: {} | tx_hash={:?} | stellar_lab={:?}",
                    format_status(status.status),
                    status.tx_hash,
                    status.stellar_lab_url
                )?;
                break Some(status);
            }

            if tokio::time::Instant::now() >= deadline {
                let _ = client.cancel().await;
                return Err(DemoError::Timeout(config.poll_timeout));
            }
            tokio::time::sleep(config.poll_interval).await;
        }
    } else {
        None
    };

    let activity: ListRecentActivityOutput = call_typed_tool(
        &client,
        "turq_list_recent_activity",
        Some(to_json_object(&ListRecentActivityInput {
            limit: Some(10),
        })?),
    )
    .await?;

    let _ = client.cancel().await;

    Ok(DemoRunSummary {
        c_address: overview.c_address,
        audit_report,
        dapps_count: dapps.dapps.len(),
        proposal,
        final_status,
        activity_count: activity.items.len(),
    })
}

async fn call_typed_tool<T: DeserializeOwned>(
    client: &rmcp::service::RunningService<rmcp::RoleClient, ()>,
    name: &'static str,
    arguments: Option<JsonObject>,
) -> Result<T, DemoError> {
    let mut params = CallToolRequestParams::new(name);
    if let Some(args) = arguments {
        params = params.with_arguments(args);
    }

    let result: CallToolResult = client
        .call_tool(params)
        .await
        .map_err(|e| DemoError::Transport(format!("tool call {name} failed: {e}")))?;

    if result.is_error.unwrap_or(false) {
        let payload: McpErrorPayload = decode_call_tool_result(&result, name)?;
        return Err(DemoError::ToolRejected {
            tool: name.to_owned(),
            payload,
        });
    }

    decode_call_tool_result(&result, name)
}

fn decode_call_tool_result<T: DeserializeOwned>(
    result: &CallToolResult,
    tool_name: &str,
) -> Result<T, DemoError> {
    if let Some(val) = &result.structured_content {
        return serde_json::from_value(val.clone()).map_err(|e| {
            DemoError::Decode(format!(
                "failed to decode {tool_name} structured output: {e}"
            ))
        });
    }
    let text = result
        .content
        .first()
        .and_then(|c| c.as_text())
        .map(|t| t.text.as_str())
        .ok_or_else(|| DemoError::Decode(format!("tool {tool_name} returned empty content")))?;
    serde_json::from_str(text)
        .map_err(|e| DemoError::Decode(format!("failed to decode {tool_name} JSON text: {e}")))
}

fn to_json_object<T: serde::Serialize>(val: &T) -> Result<JsonObject, DemoError> {
    match serde_json::to_value(val)
        .map_err(|e| DemoError::Decode(format!("serialize tool input: {e}")))?
    {
        serde_json::Value::Object(map) => Ok(map),
        _ => Err(DemoError::Decode(
            "expected JSON object for tool arguments".to_owned(),
        )),
    }
}

fn format_status(status: ApprovalStatus) -> &'static str {
    match status {
        ApprovalStatus::PendingApproval => "PENDING_APPROVAL",
        ApprovalStatus::ApprovedSettled => "APPROVED_SETTLED",
        ApprovalStatus::Rejected => "REJECTED",
        ApprovalStatus::Expired => "EXPIRED",
        ApprovalStatus::FailedOnchain => "FAILED_ONCHAIN",
        ApprovalStatus::CancelledByFreeze => "CANCELLED_BY_FREEZE",
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn map_env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        move |key| map.get(key).cloned()
    }

    #[test]
    fn config_normalizes_bearer_and_rejects_empty_token() {
        let cfg = DemoConfig::new("http://127.0.0.1:4000/mcp", "  Bearer turq_tok_abc  ").unwrap();
        assert_eq!(cfg.agent_token.as_str(), "turq_tok_abc");

        let lower = DemoConfig::new("http://127.0.0.1:4000/mcp", "bearer turq_tok_xyz").unwrap();
        assert_eq!(lower.agent_token.as_str(), "turq_tok_xyz");

        assert!(matches!(
            DemoConfig::new("http://127.0.0.1:4000/mcp", "   "),
            Err(DemoError::Config(_))
        ));
    }

    #[test]
    fn from_args_and_env_applies_env_and_cli_overrides() {
        let env = map_env(&[
            ("TURQ_AGENT_TOKEN", "Bearer turq_tok_secret"),
            ("TURQ_MCP_URL", "http://127.0.0.1:9999/mcp"),
            ("TURQ_DEMO_RECIPIENT", "C_ENV_RECIPIENT"),
            ("TURQ_DEMO_AUDIT_ADDRESS", "G_ENV_AUDIT"),
        ]);
        let args = [
            "--mcp-url",
            "http://127.0.0.1:4555/mcp",
            "--recipient",
            "C_CLI_RECIPIENT",
            "--audit-address",
            "G_CLI_AUDIT",
            "--amount-stroops",
            "42000000",
            "--poll-timeout-secs",
            "15",
            "--no-wait",
        ];

        let cfg = DemoConfig::from_args_and_env(args, env).unwrap();
        assert_eq!(cfg.mcp_url, "http://127.0.0.1:4555/mcp");
        assert_eq!(cfg.agent_token.as_str(), "turq_tok_secret");
        assert_eq!(cfg.recipient, "C_CLI_RECIPIENT");
        assert_eq!(cfg.audit_g_address.as_deref(), Some("G_CLI_AUDIT"));
        assert_eq!(cfg.amount_stroops, StroopAmount(42_000_000));
        assert_eq!(cfg.poll_timeout, Duration::from_secs(15));
        assert!(!cfg.wait_for_approval);
    }

    #[test]
    fn from_args_and_env_rejects_missing_values_invalid_numbers_and_unknown_flags() {
        let missing_tok = DemoConfig::from_args_and_env(["--no-wait"], map_env(&[]));
        assert!(matches!(missing_tok, Err(DemoError::Config(_))));

        let env = map_env(&[("TURQ_AGENT_TOKEN", "turq_tok_valid")]);
        assert!(matches!(
            DemoConfig::from_args_and_env(["--mcp-url"], &env),
            Err(DemoError::Config(_))
        ));
        assert!(matches!(
            DemoConfig::from_args_and_env(["--amount-stroops", "0"], &env),
            Err(DemoError::Config(_))
        ));
        assert!(matches!(
            DemoConfig::from_args_and_env(["--amount-stroops", "not-a-num"], &env),
            Err(DemoError::Config(_))
        ));
        assert!(matches!(
            DemoConfig::from_args_and_env(["--poll-timeout-secs", "0"], &env),
            Err(DemoError::Config(_))
        ));
        assert!(matches!(
            DemoConfig::from_args_and_env(["--poll-timeout-secs", "abc"], &env),
            Err(DemoError::Config(_))
        ));
        assert!(matches!(
            DemoConfig::from_args_and_env(["--bogus-flag"], &env),
            Err(DemoError::UnknownArg(ref f)) if f == "--bogus-flag"
        ));
    }

    #[test]
    fn decode_call_tool_result_supports_structured_and_text_payloads() {
        let structured = CallToolResult::structured(serde_json::json!({
            "dapps": []
        }));
        let decoded: ListDappsOutput = decode_call_tool_result(&structured, "turq_list_dapps")
            .expect("decode structured output");
        assert!(decoded.dapps.is_empty());

        let text: CallToolResult = serde_json::from_value(serde_json::json!({
            "content": [{ "type": "text", "text": r#"{"dapps":[]}"# }]
        }))
        .expect("construct text CallToolResult");
        let decoded_text: ListDappsOutput =
            decode_call_tool_result(&text, "turq_list_dapps").expect("decode text output");
        assert!(decoded_text.dapps.is_empty());

        let empty = CallToolResult::success(vec![]);
        assert!(matches!(
            decode_call_tool_result::<ListDappsOutput>(&empty, "turq_list_dapps"),
            Err(DemoError::Decode(_))
        ));
    }

    #[test]
    fn format_status_maps_all_approval_variants() {
        assert_eq!(
            format_status(ApprovalStatus::PendingApproval),
            "PENDING_APPROVAL"
        );
        assert_eq!(
            format_status(ApprovalStatus::ApprovedSettled),
            "APPROVED_SETTLED"
        );
        assert_eq!(format_status(ApprovalStatus::Rejected), "REJECTED");
        assert_eq!(format_status(ApprovalStatus::Expired), "EXPIRED");
        assert_eq!(
            format_status(ApprovalStatus::FailedOnchain),
            "FAILED_ONCHAIN"
        );
        assert_eq!(
            format_status(ApprovalStatus::CancelledByFreeze),
            "CANCELLED_BY_FREEZE"
        );
    }
}
