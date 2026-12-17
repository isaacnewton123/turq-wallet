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
