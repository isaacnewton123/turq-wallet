//! CLI binary and Streamable HTTP integration tests for `turq-agent-demo`.

use std::{
    process::Command,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::Router;
use rmcp::{
    handler::server::{
        tool::{IntoCallToolResult, ToolRouter},
        wrapper::{Json, Parameters},
    },
    model::{
        CallToolResponse, CallToolResult, Implementation, ProtocolVersion, ServerCapabilities,
        ServerConfig,
    },
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, ServerHandler,
};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use turq_agent_demo::{run_demo_flow, DemoConfig, DemoError, DEFAULT_DEMO_RECIPIENT};
use turq_types::{
    ApprovalKind, ApprovalStatus, AuditClassicAccountInput, BalanceEntry, ClassicAuditReport,
    ExposureTier, GetApprovalStatusInput, GetApprovalStatusOutput, GetPolicyStatusOutput,
    GetWalletOverviewOutput, ListDappsInput, ListDappsOutput, ListRecentActivityInput,
    ListRecentActivityOutput, McpErrorCode, McpErrorPayload, ProposeActionOutput,
    ProposeTransferInput, RecentActivityEntry, RiskFlag, StroopAmount, ThresholdsSummary,
    TokenScope, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_CAIP2,
};

const MOCK_C_ADDR: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

#[derive(Debug, Clone)]
struct MockToolError(McpErrorPayload);

impl IntoCallToolResult for MockToolError {
    fn into_call_tool_result(self) -> Result<CallToolResponse, ErrorData> {
        let value = serde_json::to_value(self.0)
            .map_err(|e| ErrorData::internal_error(e.to_string(), None))?;
        Ok(CallToolResult::structured_error(value).into())
    }
}

#[derive(Clone)]
struct MockMcpState {
    reject_proposals: bool,
    status_polls: Arc<AtomicUsize>,
}

#[derive(Clone)]
struct MockTurqMcp {
    state: Arc<MockMcpState>,
    tool_router: ToolRouter<Self>,
}

impl MockTurqMcp {
    fn new(state: Arc<MockMcpState>) -> Self {
        Self {
            state,
            tool_router: Self::tool_router(),
        }
    }
}

#[tool_router]
impl MockTurqMcp {
    #[tool(name = "turq_get_wallet_overview")]
    async fn wallet_overview(&self) -> Result<Json<GetWalletOverviewOutput>, MockToolError> {
        Ok(Json(GetWalletOverviewOutput {
            c_address: MOCK_C_ADDR.to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            deployed: true,
            is_frozen: false,
            balances: vec![BalanceEntry {
                asset: "XLM".to_owned(),
                sac_address: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(1_000_000_000),
                display: "100.0000000".to_owned(),
            }],
        }))
    }

    #[tool(name = "turq_get_policy_status")]
    async fn policy_status(&self) -> Result<Json<GetPolicyStatusOutput>, MockToolError> {
        Ok(Json(GetPolicyStatusOutput {
            token_id: "tok_mock_1".to_owned(),
            label: "CLI Mock Agent".to_owned(),
            scopes: vec![
                TokenScope::ReadBalances,
                TokenScope::ReadPolicy,
                TokenScope::ReadAudit,
                TokenScope::ReadDapps,
                TokenScope::ReadActivity,
                TokenScope::ProposeTransfer,
            ],
            per_tx_limit_stroops: StroopAmount(100_000_000),
            daily_limit_stroops: StroopAmount(500_000_000),
            daily_spent_or_pending_stroops: StroopAmount(0),
            daily_remaining_stroops: StroopAmount(500_000_000),
            allowed_recipients: vec![],
            allowed_contracts: vec![],
            is_frozen: false,
            expires_at: "2099-01-01T00:00:00Z".to_owned(),
        }))
    }

    #[tool(name = "turq_list_dapps")]
    async fn list_dapps(
        &self,
        Parameters(_input): Parameters<ListDappsInput>,
    ) -> Result<Json<ListDappsOutput>, MockToolError> {
        Ok(Json(ListDappsOutput { dapps: vec![] }))
    }

    #[tool(name = "turq_audit_classic_account")]
    async fn audit_classic(
        &self,
        Parameters(input): Parameters<AuditClassicAccountInput>,
    ) -> Result<Json<ClassicAuditReport>, MockToolError> {
        Ok(Json(ClassicAuditReport {
            g_address: input.g_address,
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            exposure_tier: ExposureTier::ExposedActiveEd25519,
            quantum_vulnerable: true,
            master_key_weight: 1,
            thresholds: ThresholdsSummary {
                low: 1,
                med: 1,
                high: 1,
            },
            ed25519_signers_count: 1,
            outbound_tx_count_sampled: 3,
            xlm_balance_stroops: StroopAmount(50_000_000),
            xlm_reserve_stroops: StroopAmount(10_000_000),
            xlm_migratable_stroops: StroopAmount(40_000_000),
            assets: vec![],
            recommended_action: "Migrate to Turq Smart Account".to_owned(),
            recommended_action_plain: "Move your funds into your Turq wallet.".to_owned(),
        }))
    }

    #[tool(name = "turq_propose_transfer")]
    async fn propose_transfer(
        &self,
        Parameters(input): Parameters<ProposeTransferInput>,
    ) -> Result<Json<ProposeActionOutput>, MockToolError> {
        if self.state.reject_proposals {
            return Err(MockToolError(McpErrorPayload {
                error_code: McpErrorCode::PolicyLimitExceeded,
                message: "simulated policy cap exceeded".to_owned(),
                details: None,
            }));
        }

        Ok(Json(ProposeActionOutput {
            approval_id: "apr_mock_1".to_owned(),
            status: ApprovalStatus::PendingApproval,
            approval_url: "http://localhost:3000/approve/apr_mock_1".to_owned(),
            risk_flags: vec![RiskFlag::NewRecipient],
            expires_at: "2099-01-01T00:10:00Z".to_owned(),
            summary: format!(
                "Transfer {} XLM to {}",
                input.amount_stroops.format_units_7(),
                input.recipient
            ),
        }))
    }

    #[tool(name = "turq_get_approval_status")]
    async fn approval_status(
        &self,
        Parameters(input): Parameters<GetApprovalStatusInput>,
    ) -> Result<Json<GetApprovalStatusOutput>, MockToolError> {
        let count = self.state.status_polls.fetch_add(1, Ordering::SeqCst);
        if count == 0 {
            Ok(Json(GetApprovalStatusOutput {
                approval_id: input.approval_id,
                status: ApprovalStatus::PendingApproval,
                tx_hash: None,
                stellar_lab_url: None,
                error_message: None,
            }))
        } else {
            Ok(Json(GetApprovalStatusOutput {
                approval_id: input.approval_id,
                status: ApprovalStatus::ApprovedSettled,
                tx_hash: Some("mock_tx_hash_deadbeef".to_owned()),
                stellar_lab_url: Some(
                    "https://lab.stellar.org/transactions-dashboard?txHash=mock_tx_hash_deadbeef&network=testnet".to_owned(),
                ),
                error_message: None,
            }))
        }
    }

    #[tool(name = "turq_list_recent_activity")]
    async fn recent_activity(
        &self,
        Parameters(_input): Parameters<ListRecentActivityInput>,
    ) -> Result<Json<ListRecentActivityOutput>, MockToolError> {
        Ok(Json(ListRecentActivityOutput {
            items: vec![RecentActivityEntry {
                approval_id: Some("apr_mock_1".to_owned()),
                kind: ApprovalKind::Transfer,
                status: ApprovalStatus::ApprovedSettled,
                summary: "Transfer 2.5000000 XLM".to_owned(),
                amount_stroops: StroopAmount(25_000_000),
                tx_hash: Some("mock_tx_hash_deadbeef".to_owned()),
                created_at: "2026-01-01T00:00:00Z".to_owned(),
            }],
        }))
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for MockTurqMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_protocol_version(ProtocolVersion::V_2025_06_18)
            .with_server_info(Implementation::new("mock-turq-mcp", "0.1.0"))
    }
}

struct MockServerHandle {
    mcp_url: String,
    shutdown: CancellationToken,
}

impl Drop for MockServerHandle {
    fn drop(&mut self) {
        self.shutdown.cancel();
    }
}

async fn spawn_mock_mcp_server(reject_proposals: bool) -> MockServerHandle {
    let state = Arc::new(MockMcpState {
        reject_proposals,
        status_polls: Arc::new(AtomicUsize::new(0)),
    });
    let shutdown = CancellationToken::new();
    let cfg = StreamableHttpServerConfig::default()
        .with_allowed_hosts(vec!["127.0.0.1".to_owned(), "localhost".to_owned()])
        .with_cancellation_token(shutdown.clone());

    let svc = StreamableHttpService::new(
        move || Ok(MockTurqMcp::new(state.clone())),
        Arc::new(LocalSessionManager::default()),
        cfg,
    );

    let router = Router::new().route_service("/mcp", svc);
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");

    let stop = shutdown.clone();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move { stop.cancelled().await })
            .await;
    });

    MockServerHandle {
        mcp_url: format!("http://{addr}/mcp"),
        shutdown,
    }
}

#[test]
fn cli_binary_rejects_missing_token_unknown_flag_and_bad_numbers() {
    let bin = env!("CARGO_BIN_EXE_turq-agent-demo");

    let missing = Command::new(bin)
        .env_remove("TURQ_AGENT_TOKEN")
        .output()
        .expect("spawn binary");
    assert_eq!(missing.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&missing.stderr).contains("TURQ_AGENT_TOKEN"));

    let unknown = Command::new(bin)
        .env("TURQ_AGENT_TOKEN", "turq_tok_dummy")
        .arg("--bogus")
        .output()
        .expect("spawn binary");
    assert_eq!(unknown.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("unknown argument: --bogus"));

    let bad_amount = Command::new(bin)
        .env("TURQ_AGENT_TOKEN", "turq_tok_dummy")
        .args(["--amount-stroops", "0"])
        .output()
        .expect("spawn binary");
    assert_eq!(bad_amount.status.code(), Some(1));

    let bad_poll = Command::new(bin)
        .env("TURQ_AGENT_TOKEN", "turq_tok_dummy")
        .args(["--poll-timeout-secs", "notanint"])
        .output()
        .expect("spawn binary");
    assert_eq!(bad_poll.status.code(), Some(1));
}

#[tokio::test]
async fn demo_flow_polls_to_settlement_and_reports_tool_rejections() {
    let ok_server = spawn_mock_mcp_server(false).await;
    let mut cfg = DemoConfig::new(&ok_server.mcp_url, "turq_tok_test_1").unwrap();
    cfg.poll_interval = Duration::from_millis(20);
    cfg.poll_timeout = Duration::from_secs(5);
    cfg.wait_for_approval = true;

    let mut out = Vec::new();
    let summary = run_demo_flow(&cfg, &mut out).await.expect("run_demo_flow");
    assert_eq!(summary.c_address, MOCK_C_ADDR);
    assert_eq!(summary.proposal.approval_id, "apr_mock_1");
    assert_eq!(
        summary.final_status.as_ref().map(|s| s.status),
        Some(ApprovalStatus::ApprovedSettled)
    );
    assert_eq!(summary.activity_count, 1);

    let printed = String::from_utf8(out).unwrap();
    assert!(printed.contains("Terminal Approval Status: APPROVED_SETTLED"));

    let err_server = spawn_mock_mcp_server(true).await;
    let err_cfg = DemoConfig::new(&err_server.mcp_url, "turq_tok_test_2").unwrap();
    let mut err_out = Vec::new();
    let err = run_demo_flow(&err_cfg, &mut err_out).await.unwrap_err();
    assert!(matches!(
        err,
        DemoError::ToolRejected {
            ref tool,
            ref payload,
        } if tool == "turq_propose_transfer" && payload.error_code == McpErrorCode::PolicyLimitExceeded
    ));
}

#[tokio::test]
async fn cli_binary_runs_no_wait_flow_against_mock_mcp_server() {
    let server = spawn_mock_mcp_server(false).await;
    let bin = env!("CARGO_BIN_EXE_turq-agent-demo");
    let mcp_url = server.mcp_url.clone();

    let output = tokio::task::spawn_blocking(move || {
        Command::new(bin)
            .env("TURQ_AGENT_TOKEN", "turq_tok_cli_live")
            .args([
                "--mcp-url",
                &mcp_url,
                "--recipient",
                DEFAULT_DEMO_RECIPIENT,
                "--amount-stroops",
                "25000000",
                "--no-wait",
            ])
            .output()
            .expect("run cli binary")
    })
    .await
    .expect("join blocking");

    assert_eq!(
        output.status.code(),
        Some(0),
        "stderr was: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("Connected to Turq MCP (7 tools discovered)"));
    assert!(stdout.contains("Classic Audit"));
    assert!(stdout.contains("Queued Proposal apr_mock_1 [PENDING_APPROVAL]"));
    assert!(stdout.contains("http://localhost:3000/approve/apr_mock_1"));
}
