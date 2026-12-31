//! End-to-end integration tests covering account deploy/faucet, hashed token storage,
//! real-time SSE approval stream, Streamable HTTP MCP + `turq-agent-demo`, Stdio MCP,
//! TurqPulse contract calls, rejection, token revocation, and Emergency Freeze.

mod common;

use std::time::Duration;

use futures::StreamExt;
use rmcp::{
    model::{CallToolRequestParams, JsonObject},
    ServiceExt,
};
use serde_json::{json, Value};
use stellar_xdr::{
    InvokeContractArgs, ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
};
use turq_agent_demo::{run_demo_flow, DemoConfig};
use turq_server::{
    mcp::TurqMcpServer,
    tx_builder::{i128_to_scval, sign_soroban_auth_entries, strkey_to_sc_address},
};
use turq_types::{
    ApprovalStatus, GetWalletOverviewOutput, McpErrorCode, McpErrorPayload, ProposeActionOutput,
    RiskFlag, StroopAmount, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
};
use zeroize::Zeroizing;

use common::{
    apply_headers, dummy_c_address, dummy_g_address, generate_test_keypair, sign_admin_headers,
    spawn_test_server,
};

#[tokio::test]
async fn full_e2e_deploy_faucet_sse_mcp_agent_demo_and_settlement() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    // 1. Deploy TurqAccount via REST relayer & verify idempotency.
    let deploy_resp: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy 1")
        .json()
        .await
        .expect("json 1");
    assert_eq!(deploy_resp["deployed"], true);
    assert_eq!(deploy_resp["already_deployed"], false);
    let c_address = deploy_resp["c_address"]
        .as_str()
        .expect("c_address")
        .to_owned();

    let deploy_idem: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy 2")
        .json()
        .await
        .expect("json 2");
    assert_eq!(deploy_idem["already_deployed"], true);
    assert_eq!(deploy_idem["c_address"], c_address);

    // 2. Fund C... Smart Account via Testnet SAC faucet endpoint & check account overview.
    let fund_resp: Value = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_address}/fund",
            harness.base_url
        ))
        .send()
        .await
        .expect("fund")
        .json()
        .await
        .expect("fund json");
    assert_eq!(fund_resp["amount_stroops"], "1000000000");

    let acct_resp: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("get account")
        .json()
        .await
        .expect("acct json");
    assert_eq!(acct_resp["deployed"], true);
    assert_eq!(acct_resp["balances"][0]["amount_stroops"], "1000000000");

    // 3. Issue a scoped turq_tok_... using ML-DSA-65 admin proof.
    let recipient_g = dummy_g_address(11);
    harness
        .stellar
        .insert_horizon_account(
            &recipient_g,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": {},
                "signers": [{ "key": &recipient_g, "weight": 1, "type": "ed25519_public_key" }],
                "balances": [{ "asset_type": "native", "balance": "50.0000000" }]
            }),
            vec![json!({ "source_account": &recipient_g, "successful": true })],
        )
        .await;

    let token_req = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "E2E Agent Demo",
        "scopes": [
            "read:balances",
            "read:policy",
            "read:audit",
            "read:dapps",
            "read:activity",
            "propose:transfer",
            "propose:contract_call"
        ],
        "per_tx_limit_stroops": "200000000",
        "daily_limit_stroops": "500000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .expect("token req");
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_req.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &token_req),
    )
    .send()
    .await
    .expect("create token")
    .json()
    .await
    .expect("token json");
    let raw_token = tok_resp["raw_token"]
        .as_str()
        .expect("raw_token")
        .to_owned();
    assert!(raw_token.starts_with("turq_tok_"));

    // Verify Zero Server Custody / zero plaintext bearer storage in SQLite!
    let stored_hashes: Vec<(String, String)> =
        sqlx::query_as("SELECT token_id, token_hash FROM scoped_tokens WHERE c_address = ?")
            .bind(&c_address)
            .fetch_all(harness.state.db.pool())
            .await
            .expect("query sqlite");
    assert_eq!(stored_hashes.len(), 1);
    assert!(!stored_hashes[0].1.contains("turq_tok_"));
    assert_eq!(stored_hashes[0].1.len(), 64);

    // 4. Subscribe to real-time SSE approval feed before launching turq-agent-demo.
    let stream_path = format!("/api/v1/approvals/{c_address}/stream");
    let sse_resp = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, stream_path)),
        sign_admin_headers(&kp, &c_address, "GET", &stream_path, b""),
    )
    .send()
    .await
    .expect("connect SSE");
    assert_eq!(sse_resp.status(), 200);
    let mut sse_stream = sse_resp.bytes_stream();

    // 5. Spawn simulated browser approval task listening on SSE -> fetching item -> signing ML-DSA-65 -> submitting!
    let base_url = harness.base_url.clone();
    let http_client = harness.http.clone();
    let wallet_addr = c_address.clone();
    let browser_task = tokio::spawn(async move {
        let mut sse_buf = String::new();
        let mut saw_pending_id: Option<String> = None;
        let mut saw_settled = false;

        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(Ok(chunk))) =
                tokio::time::timeout(Duration::from_secs(5), sse_stream.next()).await
            {
                sse_buf.push_str(&String::from_utf8_lossy(&chunk));
                while let Some(pos) = sse_buf.find("\n\n") {
                    let block = sse_buf[..pos].to_string();
                    sse_buf.drain(..pos + 2);
                    for line in block.lines() {
                        if let Some(json_str) = line.strip_prefix("data: ") {
                            if let Ok(ev) = serde_json::from_str::<Value>(json_str) {
                                if ev["status"] == "PENDING_APPROVAL" && saw_pending_id.is_none() {
                                    let aid = ev["approval_id"].as_str().expect("apr").to_owned();
                                    saw_pending_id = Some(aid.clone());

                                    let item_path = format!("/api/v1/approvals/item/{aid}");
                                    let item: Value = apply_headers(
                                        http_client.get(format!("{base_url}{item_path}")),
                                        sign_admin_headers(
                                            &kp,
                                            &wallet_addr,
                                            "GET",
                                            &item_path,
                                            b"",
                                        ),
                                    )
                                    .send()
                                    .await
                                    .expect("item")
                                    .json()
                                    .await
                                    .expect("item json");
                                    let unsigned_xdr =
                                        item["unsigned_xdr"].as_str().expect("unsigned_xdr");
                                    let signed_xdr = sign_soroban_auth_entries(
                                        unsigned_xdr,
                                        STELLAR_TESTNET_PASSPHRASE,
                                        &wallet_addr,
                                        &kp,
                                        51_000,
                                    )
                                    .expect("sign auth");
                                    let submit_res = http_client
                                        .post(format!("{base_url}/api/v1/approvals/{aid}/submit"))
                                        .json(&json!({ "signed_tx_xdr": signed_xdr }))
                                        .send()
                                        .await
                                        .expect("submit");
                                    assert_eq!(submit_res.status(), 200);
                                } else if ev["status"] == "APPROVED_SETTLED" {
                                    saw_settled = true;
                                }
                            }
                        }
                    }
                }
                if saw_settled {
                    break;
                }
            }
        }
        (saw_pending_id, saw_settled)
    });

    // 6. Run `turq-agent-demo` end-to-end against `/mcp`!
    let mut demo_cfg =
        DemoConfig::new(format!("{}/mcp", harness.base_url), &raw_token).expect("demo config");
    demo_cfg.recipient = recipient_g.clone();
    demo_cfg.amount_stroops = StroopAmount(100_000_000); // 10 XLM
    demo_cfg.poll_interval = Duration::from_millis(50);
    demo_cfg.poll_timeout = Duration::from_secs(15);

    let mut demo_output = Vec::new();
    let summary = run_demo_flow(&demo_cfg, &mut demo_output)
        .await
        .expect("run_demo_flow");

    let (sse_pending_id, sse_settled) = browser_task.await.expect("browser task");
    assert_eq!(
        sse_pending_id.as_deref(),
        Some(summary.proposal.approval_id.as_str())
    );
    assert!(sse_settled, "SSE must stream APPROVED_SETTLED update");

    assert_eq!(summary.c_address, c_address);
    assert!(summary.dapps_count >= 8);
    assert_eq!(
        summary.audit_report.as_ref().expect("audit").exposure_tier,
        turq_types::ExposureTier::ExposedActiveEd25519
    );
    let final_status = summary.final_status.expect("final status");
    assert_eq!(final_status.status, ApprovalStatus::ApprovedSettled);
    assert!(final_status.tx_hash.is_some());
    assert!(final_status.stellar_lab_url.is_some());
    assert!(summary.activity_count >= 1);

    // Verify real SAC ledger balances transferred atomically (100 - 10 = 90 XLM, recipient +10 XLM).
    assert_eq!(
        harness
            .stellar
            .get_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address)
            .await,
        900_000_000
    );
    assert_eq!(
        harness
            .stellar
            .get_sac_balance(NATIVE_XLM_SAC_TESTNET, &recipient_g)
            .await,
        100_000_000
    );
}

#[tokio::test]
async fn mcp_contract_calls_kill_switches_and_stdio_transport() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let dep: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_address = dep["c_address"].as_str().expect("c_address").to_owned();
    let pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .expect("meta")
        .expect("pulse bootstrapped");

    // Issue scoped token with ALL permissions.
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Contract & Freeze Test",
        "scopes": [
            "read:balances",
            "read:policy",
            "read:activity",
            "propose:transfer",
            "propose:contract_call"
        ],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .expect("tok body");
    let tok_res: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .expect("create token")
    .json()
    .await
    .expect("json");
    let token_id = tok_res["token"]["token_id"]
        .as_str()
        .expect("token_id")
        .to_owned();
    let raw_token = tok_res["raw_token"].as_str().expect("raw_token").to_owned();

    // Connect MCP HTTP client
    let transport_cfg =
        rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(
            format!("{}/mcp", harness.base_url),
        )
        .auth_header(raw_token.as_str());
    let client = ()
        .serve(
            rmcp::transport::streamable_http_client::StreamableHttpClientTransport::from_config(
                transport_cfg,
            ),
        )
        .await
        .expect("mcp connect");

    // 1. Live verified TurqPulse.attest call succeeds without UNVERIFIED_CONTRACT
    let digest_hex = format!("0x{}", "ab".repeat(32));
    let pulse_prop = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &pulse_id,
                    "method": "attest",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "bytesN32", "value": digest_hex },
                        { "type": "string", "value": "Quantum attestation #1" }
                    ],
                    "estimated_value_stroops": "0",
                    "reason": "Attest invoice"
                }),
            )),
        )
        .await
        .expect("pulse attest call");
    assert_ne!(pulse_prop.is_error, Some(true));
    let pulse_out: turq_types::ProposeActionOutput =
        serde_json::from_value(pulse_prop.structured_content.expect("sc")).expect("decode");
    assert!(!pulse_out.risk_flags.contains(&RiskFlag::UnverifiedContract));

    // Sign and settle TurqPulse attestation
    let pulse_item_path = format!("/api/v1/approvals/item/{}", pulse_out.approval_id);
    let pulse_detail: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, pulse_item_path)),
        sign_admin_headers(&kp, &c_address, "GET", &pulse_item_path, b""),
    )
    .send()
    .await
    .expect("detail")
    .json()
    .await
    .expect("json");
    let pulse_signed = sign_soroban_auth_entries(
        pulse_detail["unsigned_xdr"].as_str().expect("xdr"),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        51_000,
    )
    .expect("sign");
    let submit_pulse = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, pulse_out.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": pulse_signed }))
        .send()
        .await
        .expect("submit pulse");
    assert_eq!(submit_pulse.status(), 200);

    // 2. Unknown C... contract triggers RiskFlag::UnverifiedContract
    let unknown_c = dummy_c_address(77);
    let unverified_prop = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": unknown_c,
                    "method": "ping",
                    "args": [],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .expect("unverified call");
    let unverified_out: turq_types::ProposeActionOutput =
        serde_json::from_value(unverified_prop.structured_content.expect("sc")).expect("decode");
    assert!(unverified_out
        .risk_flags
        .contains(&RiskFlag::UnverifiedContract));

    // Owner explicitly rejects this proposal via ML-DSA-65 admin proof
    let reject_body =
        serde_json::to_vec(&json!({ "reason": "unknown contract rejected" })).unwrap();
    let rej_resp = apply_headers(
        harness
            .http
            .post(format!(
                "{}/api/v1/approvals/{}/reject",
                harness.base_url, unverified_out.approval_id
            ))
            .header("content-type", "application/json")
            .body(reject_body.clone()),
        sign_admin_headers(
            &kp,
            &c_address,
            "POST",
            &format!("/api/v1/approvals/{}/reject", unverified_out.approval_id),
            &reject_body,
        ),
    )
    .send()
    .await
    .expect("reject");
    assert_eq!(rej_resp.status(), 200);
    let rej_json: Value = rej_resp.json().await.unwrap();
    assert_eq!(rej_json["status"], "REJECTED");

    // 3. Agent CANNOT call rotate_signer on bound Smart Account c_address!
    let self_call = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &c_address,
                    "method": "set_frozen",
                    "args": [{ "type": "bool", "value": false }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .expect("self call");
    assert_eq!(self_call.is_error, Some(true));
    let self_err: McpErrorPayload =
        serde_json::from_value(self_call.structured_content.unwrap()).unwrap();
    assert_eq!(self_err.error_code, McpErrorCode::ContractNotAllowlisted);

    // 4. Agent CANNOT under-report estimated_value_stroops="0" on SEP-41 transfer!
    let underreport = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(json!({
                "contract_id": NATIVE_XLM_SAC_TESTNET,
                "method": "transfer",
                "args": [
                    { "type": "address", "value": &c_address },
                    { "type": "address", "value": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" },
                    { "type": "i128", "value": "5000000000" }
                ],
                "estimated_value_stroops": "0"
            }))),
        )
        .await
        .expect("underreport");
    assert_eq!(underreport.is_error, Some(true));
    let under_err: McpErrorPayload =
        serde_json::from_value(underreport.structured_content.unwrap()).unwrap();
    assert_eq!(under_err.error_code, McpErrorCode::PolicyLimitExceeded);

    // 5. Stdio MCP transport test over in-memory duplex stream
    let (client_io, server_io) = tokio::io::duplex(65_536);
    let stdio_server =
        TurqMcpServer::new_stdio(harness.state.clone(), Zeroizing::new(raw_token.clone()));
    let srv_handle = tokio::spawn(async move {
        let running = stdio_server.serve(server_io).await.expect("stdio serve");
        let _ = running.waiting().await;
    });
    let stdio_client = ().serve(client_io).await.expect("stdio client");
    let stdio_tools = stdio_client.list_all_tools().await.expect("list tools");
    assert_eq!(stdio_tools.len(), 8);
    let ov_res = stdio_client
        .call_tool(CallToolRequestParams::new("turq_get_wallet_overview"))
        .await
        .expect("stdio overview");
    let ov: GetWalletOverviewOutput =
        serde_json::from_value(ov_res.structured_content.unwrap()).unwrap();
    assert_eq!(ov.c_address, c_address);
    let _ = stdio_client.cancel().await;
    srv_handle.abort();

    // 6. Emergency Freeze cancels pending approvals & blocks proposals with WALLET_FROZEN!
    let pending_before_freeze = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &pulse_id,
                    "method": "attest",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "bytesN32", "value": format!("0x{}", "cd".repeat(32)) },
                        { "type": "string", "value": "Pending when frozen" }
                    ],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .expect("pending call");
    let pending_out: turq_types::ProposeActionOutput =
        serde_json::from_value(pending_before_freeze.structured_content.unwrap()).unwrap();

    let freeze_body = serde_json::to_vec(&json!({ "is_frozen": true })).unwrap();
    let freeze_resp = apply_headers(
        harness
            .http
            .post(format!(
                "{}/api/v1/wallets/{c_address}/freeze",
                harness.base_url
            ))
            .header("content-type", "application/json")
            .body(freeze_body.clone()),
        sign_admin_headers(
            &kp,
            &c_address,
            "POST",
            &format!("/api/v1/wallets/{c_address}/freeze"),
            &freeze_body,
        ),
    )
    .send()
    .await
    .expect("freeze");
    assert_eq!(freeze_resp.status(), 200);
    let freeze_json: Value = freeze_resp.json().await.unwrap();
    assert_eq!(freeze_json["cancelled_approvals"], 1);

    let cancelled_item_path = format!("/api/v1/approvals/item/{}", pending_out.approval_id);
    let cancelled_check: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, cancelled_item_path)),
        sign_admin_headers(&kp, &c_address, "GET", &cancelled_item_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(cancelled_check["status"], "CANCELLED_BY_FREEZE");

    let frozen_call = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &pulse_id,
                    "method": "attest",
                    "args": [],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(frozen_call.is_error, Some(true));
    let frozen_err: McpErrorPayload =
        serde_json::from_value(frozen_call.structured_content.unwrap()).unwrap();
    assert_eq!(frozen_err.error_code, McpErrorCode::WalletFrozen);

    // Unfreeze then revoke token -> TOKEN_REVOKED
    let unfreeze_body = serde_json::to_vec(&json!({ "is_frozen": false })).unwrap();
    let _ = apply_headers(
        harness
            .http
            .post(format!(
                "{}/api/v1/wallets/{c_address}/freeze",
                harness.base_url
            ))
            .header("content-type", "application/json")
            .body(unfreeze_body.clone()),
        sign_admin_headers(
            &kp,
            &c_address,
            "POST",
            &format!("/api/v1/wallets/{c_address}/freeze"),
            &unfreeze_body,
        ),
    )
    .send()
    .await
    .unwrap();

    let revoke_resp = apply_headers(
        harness
            .http
            .delete(format!("{}/api/v1/tokens/{token_id}", harness.base_url)),
        sign_admin_headers(
            &kp,
            &c_address,
            "DELETE",
            &format!("/api/v1/tokens/{token_id}"),
            &[],
        ),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(revoke_resp.status(), 200);

    let revoked_err = client
        .call_tool(CallToolRequestParams::new("turq_get_wallet_overview"))
        .await
        .expect_err("revoked token must be rejected at HTTP /mcp middleware");
    let revoked_err_text = revoked_err.to_string();
    assert!(
        revoked_err_text.contains("401") && revoked_err_text.contains("TOKEN_REVOKED"),
        "expected HTTP 401 TOKEN_REVOKED rejection, got: {revoked_err_text}"
    );

    let _ = client.cancel().await;
}

#[tokio::test]
async fn mcp_contract_calls_enforce_all_sep41_methods_and_recorded_auth_trees() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_address = deploy["c_address"].as_str().unwrap().to_owned();
    let other_addr = dummy_g_address(42);
    let router_contract = dummy_c_address(77);
    let unlisted_token = dummy_c_address(88);

    // Create a scoped token capped at 10,000,000 stroops (1 XLM) per tx, 30,000,000 daily.
    let create_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "SEP-41 Policy Regression Agent",
        "scopes": ["read:balances", "read:policy", "propose:contract_call", "read:activity"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "30000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(create_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &create_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let raw_token = tok_resp["raw_token"].as_str().unwrap().to_owned();

    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::AUTHORIZATION,
        reqwest::header::HeaderValue::from_str(&format!("Bearer {raw_token}")).unwrap(),
    );
    let http_client = reqwest::Client::builder()
        .default_headers(headers)
        .build()
        .unwrap();
    let transport = rmcp::transport::StreamableHttpClientTransport::with_client(
        http_client,
        rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(
            format!("{}/mcp", harness.base_url),
        ),
    );
    let client = ().serve(transport).await.expect("connect mcp");

    // 1. Over-cap `burn`, `burn_from`, `transfer_from`, and `transfer_muxed` with
    //    estimated_value_stroops="0" must all be rejected with POLICY_LIMIT_EXCEEDED.
    let over_cap_cases = vec![
        (
            "burn",
            json!([
                { "type": "address", "value": &c_address },
                { "type": "i128", "value": "99999999999" }
            ]),
        ),
        (
            "burn_from",
            json!([
                { "type": "address", "value": &other_addr },
                { "type": "address", "value": &c_address },
                { "type": "i128", "value": "99999999999" }
            ]),
        ),
        (
            "transfer_from",
            json!([
                { "type": "address", "value": &other_addr },
                { "type": "address", "value": &c_address },
                { "type": "address", "value": &other_addr },
                { "type": "i128", "value": "99999999999" }
            ]),
        ),
        (
            "transfer_muxed",
            json!([
                { "type": "address", "value": &c_address },
                { "type": "address", "value": &other_addr },
                { "type": "i128", "value": "99999999999" }
            ]),
        ),
    ];

    for (method, args) in over_cap_cases {
        let res = client
            .call_tool(
                CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                    json!({
                        "contract_id": NATIVE_XLM_SAC_TESTNET,
                        "method": method,
                        "args": args,
                        "estimated_value_stroops": "0"
                    }),
                )),
            )
            .await
            .expect("call tool");
        assert_eq!(res.is_error, Some(true), "{method} must fail above cap");
        let err: McpErrorPayload = serde_json::from_value(res.structured_content.unwrap()).unwrap();
        assert_eq!(
            err.error_code,
            McpErrorCode::PolicyLimitExceeded,
            "{method} must return POLICY_LIMIT_EXCEEDED"
        );
    }

    // 2. Negative and non-i128 amount arguments on SEP-41 methods must return INVALID_INPUT.
    let neg_burn = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "burn",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "i128", "value": "-5" }
                    ],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(neg_burn.is_error, Some(true));
    let neg_err: McpErrorPayload =
        serde_json::from_value(neg_burn.structured_content.unwrap()).unwrap();
    assert_eq!(neg_err.error_code, McpErrorCode::InvalidInput);

    let wrong_type_burn = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "burn",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "u64", "value": "5000000" }
                    ],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(wrong_type_burn.is_error, Some(true));
    let wt_err: McpErrorPayload =
        serde_json::from_value(wrong_type_burn.structured_content.unwrap()).unwrap();
    assert_eq!(wt_err.error_code, McpErrorCode::InvalidInput);

    // 3. Below-cap `burn` with estimated_value_stroops="0" succeeds with verified amount_stroops
    //    and LARGE_AMOUNT flag (6,000,000 >= 50% of 10,000,000).
    let ok_burn = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "burn",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "i128", "value": "6000000" }
                    ],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_ne!(ok_burn.is_error, Some(true));
    let burn_out: ProposeActionOutput =
        serde_json::from_value(ok_burn.structured_content.unwrap()).unwrap();
    assert_eq!(burn_out.status, ApprovalStatus::PendingApproval);
    assert!(burn_out.risk_flags.contains(&RiskFlag::LargeAmount));
    let burn_rec = harness
        .state
        .db
        .get_approval(&burn_out.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(burn_rec.amount_stroops, StroopAmount(6_000_000));

    // 3b. Below-cap `transfer_muxed` with estimated_value_stroops="0" persists the extracted
    //     amount_stroops and attaches LARGE_AMOUNT (6,000,000 >= 50% of 10,000,000).
    let ok_muxed = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "transfer_muxed",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "address", "value": &other_addr },
                        { "type": "i128", "value": "6000000" }
                    ],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_ne!(ok_muxed.is_error, Some(true));
    let muxed_out: ProposeActionOutput =
        serde_json::from_value(ok_muxed.structured_content.unwrap()).unwrap();
    assert_eq!(muxed_out.status, ApprovalStatus::PendingApproval);
    assert!(muxed_out.risk_flags.contains(&RiskFlag::LargeAmount));
    let muxed_rec = harness
        .state
        .db
        .get_approval(&muxed_out.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(muxed_rec.amount_stroops, StroopAmount(6_000_000));

    // Helper to build a recorded SorobanAuthorizationEntry for `c_address`.
    let wallet_sc = strkey_to_sc_address(&c_address).unwrap();
    let other_sc = strkey_to_sc_address(&other_addr).unwrap();
    let make_sub = |contract: &str, method: &str, args: Vec<ScVal>| SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: strkey_to_sc_address(contract).unwrap(),
            function_name: ScSymbol(method.try_into().unwrap()),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: Vec::new().try_into().unwrap(),
    };
    let make_wrapper_auth = |method: &str, subs: Vec<SorobanAuthorizedInvocation>| {
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
                address: wallet_sc.clone(),
                nonce: 101,
                signature_expiration_ledger: 60_000,
                signature: ScVal::Void,
            }),
            root_invocation: SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                    contract_address: strkey_to_sc_address(&router_contract).unwrap(),
                    function_name: ScSymbol(method.try_into().unwrap()),
                    args: vec![ScVal::Address(wallet_sc.clone())].try_into().unwrap(),
                }),
                sub_invocations: subs.try_into().unwrap(),
            },
        }]
    };

    // 4. Nested sub-invocations exceeding cap (7M transfer + 4M burn = 11M > 10M) must fail.
    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "swap_over_cap",
            make_wrapper_auth(
                "swap_over_cap",
                vec![
                    make_sub(
                        NATIVE_XLM_SAC_TESTNET,
                        "transfer",
                        vec![
                            ScVal::Address(wallet_sc.clone()),
                            ScVal::Address(other_sc.clone()),
                            i128_to_scval(7_000_000),
                        ],
                    ),
                    make_sub(
                        NATIVE_XLM_SAC_TESTNET,
                        "burn",
                        vec![ScVal::Address(wallet_sc.clone()), i128_to_scval(4_000_000)],
                    ),
                ],
            ),
        )
        .await;
    let nested_over = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &router_contract,
                    "method": "swap_over_cap",
                    "args": [{ "type": "address", "value": &c_address }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(nested_over.is_error, Some(true));
    let nested_over_err: McpErrorPayload =
        serde_json::from_value(nested_over.structured_content.unwrap()).unwrap();
    assert_eq!(
        nested_over_err.error_code,
        McpErrorCode::PolicyLimitExceeded
    );

    // 4b. Nested `transfer_muxed` sub-invocation exceeding cap (11M > 10M) must fail.
    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "muxed_over_cap",
            make_wrapper_auth(
                "muxed_over_cap",
                vec![make_sub(
                    NATIVE_XLM_SAC_TESTNET,
                    "transfer_muxed",
                    vec![
                        ScVal::Address(wallet_sc.clone()),
                        ScVal::Address(other_sc.clone()),
                        i128_to_scval(11_000_000),
                    ],
                )],
            ),
        )
        .await;
    let nested_muxed_over = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &router_contract,
                    "method": "muxed_over_cap",
                    "args": [{ "type": "address", "value": &c_address }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(nested_muxed_over.is_error, Some(true));
    let nested_muxed_over_err: McpErrorPayload =
        serde_json::from_value(nested_muxed_over.structured_content.unwrap()).unwrap();
    assert_eq!(
        nested_muxed_over_err.error_code,
        McpErrorCode::PolicyLimitExceeded
    );

    // 5. Nested sub-invocations below cap (3M transfer + 3M burn = 6M <= 10M) must succeed with
    //    verified amount_stroops=6_000_000 and LARGE_AMOUNT flag.
    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "swap_within_cap",
            make_wrapper_auth(
                "swap_within_cap",
                vec![
                    make_sub(
                        NATIVE_XLM_SAC_TESTNET,
                        "transfer",
                        vec![
                            ScVal::Address(wallet_sc.clone()),
                            ScVal::Address(other_sc.clone()),
                            i128_to_scval(3_000_000),
                        ],
                    ),
                    make_sub(
                        NATIVE_XLM_SAC_TESTNET,
                        "burn",
                        vec![ScVal::Address(wallet_sc.clone()), i128_to_scval(3_000_000)],
                    ),
                ],
            ),
        )
        .await;
    let nested_ok = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &router_contract,
                    "method": "swap_within_cap",
                    "args": [{ "type": "address", "value": &c_address }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_ne!(nested_ok.is_error, Some(true));
    let nested_out: ProposeActionOutput =
        serde_json::from_value(nested_ok.structured_content.unwrap()).unwrap();
    assert_eq!(nested_out.status, ApprovalStatus::PendingApproval);
    assert!(nested_out.risk_flags.contains(&RiskFlag::LargeAmount));
    let nested_rec = harness
        .state
        .db
        .get_approval(&nested_out.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(nested_rec.amount_stroops, StroopAmount(6_000_000));

    // 6. Nested sub-invocation targeting the bound Smart Account itself must be rejected.
    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "evil_self_sub",
            make_wrapper_auth(
                "evil_self_sub",
                vec![make_sub(&c_address, "set_frozen", vec![ScVal::Bool(false)])],
            ),
        )
        .await;
    let self_sub_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &router_contract,
                    "method": "evil_self_sub",
                    "args": [{ "type": "address", "value": &c_address }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(self_sub_res.is_error, Some(true));
    let self_sub_err: McpErrorPayload =
        serde_json::from_value(self_sub_res.structured_content.unwrap()).unwrap();
    assert_eq!(
        self_sub_err.error_code,
        McpErrorCode::ContractNotAllowlisted
    );

    let _ = client.cancel().await;

    // 7. Token with strict allowed_contracts must reject nested sub-invocation to unlisted contract.
    let strict_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Strict Allowlist Agent",
        "scopes": ["propose:contract_call"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "30000000",
        "allowed_recipients": [],
        "allowed_contracts": [&router_contract],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let strict_tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(strict_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &strict_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let strict_token = strict_tok_resp["raw_token"].as_str().unwrap().to_owned();

    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "unlisted_sub",
            make_wrapper_auth(
                "unlisted_sub",
                vec![make_sub(
                    &unlisted_token,
                    "burn",
                    vec![ScVal::Address(wallet_sc.clone()), i128_to_scval(1_000_000)],
                )],
            ),
        )
        .await;

    let mut strict_headers = reqwest::header::HeaderMap::new();
    strict_headers.insert(
        reqwest::header::AUTHORIZATION,
        reqwest::header::HeaderValue::from_str(&format!("Bearer {strict_token}")).unwrap(),
    );
    let strict_http = reqwest::Client::builder()
        .default_headers(strict_headers)
        .build()
        .unwrap();
    let strict_transport = rmcp::transport::StreamableHttpClientTransport::with_client(
        strict_http,
        rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(
            format!("{}/mcp", harness.base_url),
        ),
    );
    let strict_client = ().serve(strict_transport).await.expect("connect strict mcp");

    let unlisted_res = strict_client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": &router_contract,
                    "method": "unlisted_sub",
                    "args": [{ "type": "address", "value": &c_address }],
                    "estimated_value_stroops": "0"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(unlisted_res.is_error, Some(true));
    let unlisted_err: McpErrorPayload =
        serde_json::from_value(unlisted_res.structured_content.unwrap()).unwrap();
    assert_eq!(
        unlisted_err.error_code,
        McpErrorCode::ContractNotAllowlisted
    );

    let _ = strict_client.cancel().await;
}

#[tokio::test]
async fn transfer_only_agent_enforces_strict_leaf_sac_and_allows_custom_regulated_sacs() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_address = deploy["c_address"].as_str().expect("c_address").to_owned();

    // Create a transfer-only scoped token (no propose:contract_call scope).
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Transfer-Only Agent",
        "scopes": ["propose:transfer"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let raw_token = tok_resp["raw_token"].as_str().unwrap().to_owned();

    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::AUTHORIZATION,
        reqwest::header::HeaderValue::from_str(&format!("Bearer {raw_token}")).unwrap(),
    );
    let http = reqwest::Client::builder()
        .default_headers(headers)
        .build()
        .unwrap();
    let transport = rmcp::transport::StreamableHttpClientTransport::with_client(
        http,
        rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(
            format!("{}/mcp", harness.base_url),
        ),
    );
    let client = ().serve(transport).await.expect("connect mcp");

    let recipient_g = dummy_g_address(77);
    let malicious_contract = dummy_c_address(78);
    let custom_sac = dummy_c_address(79);
    let wallet_sc = strkey_to_sc_address(&c_address).unwrap();
    let recipient_sc = strkey_to_sc_address(&recipient_g).unwrap();

    let make_inv =
        |contract: &str, method: &str, args: Vec<ScVal>, subs: Vec<SorobanAuthorizedInvocation>| {
            SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                    contract_address: strkey_to_sc_address(contract).unwrap(),
                    function_name: ScSymbol(method.try_into().unwrap()),
                    args: args.try_into().unwrap(),
                }),
                sub_invocations: subs.try_into().unwrap(),
            }
        };
    let make_entry = |root: SorobanAuthorizedInvocation| SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: wallet_sc.clone(),
            nonce: 202,
            signature_expiration_ledger: 60_000,
            signature: ScVal::Void,
        }),
        root_invocation: root,
    };

    // 1. Transfer targeting the bound wallet Smart Account itself must be rejected.
    let self_target_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                "recipient": &recipient_g,
                "asset_sac": &c_address,
                "amount_stroops": "10000000"
            }))),
        )
        .await
        .unwrap();
    assert_eq!(self_target_res.is_error, Some(true));
    let self_err: McpErrorPayload =
        serde_json::from_value(self_target_res.structured_content.unwrap()).unwrap();
    assert_eq!(self_err.error_code, McpErrorCode::ContractNotAllowlisted);

    // 2. Malicious asset contract recording a nested self-call (rotate_signer / set_frozen) must be rejected.
    harness
        .stellar
        .set_custom_recorded_auth(
            &malicious_contract,
            "transfer",
            vec![make_entry(make_inv(
                &malicious_contract,
                "transfer",
                vec![
                    ScVal::Address(wallet_sc.clone()),
                    ScVal::Address(recipient_sc.clone()),
                    i128_to_scval(10_000_000),
                ],
                vec![make_inv(
                    &c_address,
                    "set_frozen",
                    vec![ScVal::Bool(false)],
                    vec![],
                )],
            ))],
        )
        .await;
    let nested_self_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                "recipient": &recipient_g,
                "asset_sac": &malicious_contract,
                "amount_stroops": "10000000"
            }))),
        )
        .await
        .unwrap();
    assert_eq!(nested_self_res.is_error, Some(true));
    let nested_self_err: McpErrorPayload =
        serde_json::from_value(nested_self_res.structured_content.unwrap()).unwrap();
    assert_eq!(
        nested_self_err.error_code,
        McpErrorCode::ContractNotAllowlisted
    );

    // 3. Malicious asset contract recording a nested XLM drain sub-invocation must be rejected.
    harness
        .stellar
        .set_custom_recorded_auth(
            &malicious_contract,
            "transfer",
            vec![make_entry(make_inv(
                &malicious_contract,
                "transfer",
                vec![
                    ScVal::Address(wallet_sc.clone()),
                    ScVal::Address(recipient_sc.clone()),
                    i128_to_scval(10_000_000),
                ],
                vec![make_inv(
                    NATIVE_XLM_SAC_TESTNET,
                    "transfer",
                    vec![
                        ScVal::Address(wallet_sc.clone()),
                        ScVal::Address(recipient_sc.clone()),
                        i128_to_scval(1_000_000),
                    ],
                    vec![],
                )],
            ))],
        )
        .await;
    let nested_drain_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                "recipient": &recipient_g,
                "asset_sac": &malicious_contract,
                "amount_stroops": "10000000"
            }))),
        )
        .await
        .unwrap();
    assert_eq!(nested_drain_res.is_error, Some(true));
    let nested_drain_err: McpErrorPayload =
        serde_json::from_value(nested_drain_res.structured_content.unwrap()).unwrap();
    assert_eq!(nested_drain_err.error_code, McpErrorCode::InvalidInput);

    // 4. Malicious asset contract recording mismatched amount must be rejected.
    harness
        .stellar
        .set_custom_recorded_auth(
            &malicious_contract,
            "transfer",
            vec![make_entry(make_inv(
                &malicious_contract,
                "transfer",
                vec![
                    ScVal::Address(wallet_sc.clone()),
                    ScVal::Address(recipient_sc.clone()),
                    i128_to_scval(40_000_000),
                ],
                vec![],
            ))],
        )
        .await;
    let mismatch_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                "recipient": &recipient_g,
                "asset_sac": &malicious_contract,
                "amount_stroops": "10000000"
            }))),
        )
        .await
        .unwrap();
    assert_eq!(mismatch_res.is_error, Some(true));
    let mismatch_err: McpErrorPayload =
        serde_json::from_value(mismatch_res.structured_content.unwrap()).unwrap();
    assert_eq!(mismatch_err.error_code, McpErrorCode::InvalidInput);

    // Verify zero malicious proposals entered the approval queue.
    let queued_before = harness
        .state
        .db
        .list_approvals_for_wallet(&c_address, None, 20)
        .await
        .unwrap();
    assert!(
        queued_before.is_empty(),
        "rejected malicious transfer proposals must never enter the approval queue"
    );

    // 5. Valid leaf SAC transfers succeed for Native XLM, USDC, AND arbitrary custom regulated SACs.
    let regulated_issuer_g = dummy_g_address(80);
    harness
        .stellar
        .set_sac_admin(&custom_sac, &regulated_issuer_g)
        .await;
    harness
        .stellar
        .insert_horizon_account(
            &regulated_issuer_g,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": { "auth_clawback_enabled": true },
                "signers": [{ "key": &regulated_issuer_g, "weight": 1, "type": "ed25519_public_key" }],
                "balances": []
            }),
            vec![],
        )
        .await;

    for (asset_sac, expect_unverified, expect_regulated) in [
        (NATIVE_XLM_SAC_TESTNET.to_owned(), false, false),
        (turq_types::USDC_SAC_TESTNET.to_owned(), false, false),
        (custom_sac.clone(), true, true),
    ] {
        harness
            .stellar
            .set_sac_balance(&asset_sac, &c_address, 500_000_000)
            .await;
        let ok_res = client
            .call_tool(
                CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                    "recipient": &recipient_g,
                    "asset_sac": &asset_sac,
                    "amount_stroops": "10000000"
                }))),
            )
            .await
            .unwrap();
        assert_ne!(
            ok_res.is_error,
            Some(true),
            "valid leaf SAC transfer for {asset_sac} must succeed"
        );
        let out: ProposeActionOutput =
            serde_json::from_value(ok_res.structured_content.unwrap()).unwrap();
        assert_eq!(out.status, ApprovalStatus::PendingApproval);
        assert_eq!(
            out.risk_flags.contains(&RiskFlag::UnverifiedContract),
            expect_unverified
        );
        assert_eq!(
            out.risk_flags.contains(&RiskFlag::RegulatedAssetFlag),
            expect_regulated
        );
    }

    let _ = client.cancel().await;

    // 6. Token with strict allowed_contracts must reject transfer targeting an unlisted SAC.
    let strict_tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Allowlisted Transfer Agent",
        "scopes": ["propose:transfer"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "allowed_recipients": [],
        "allowed_contracts": [NATIVE_XLM_SAC_TESTNET],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let strict_tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(strict_tok_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &strict_tok_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let strict_raw = strict_tok_resp["raw_token"].as_str().unwrap().to_owned();
    let strict_auth = harness
        .state
        .db
        .authenticate_bearer_token(&strict_raw)
        .await
        .unwrap();

    let blocked = harness
        .state
        .propose_transfer_action(
            &strict_auth,
            &turq_types::ProposeTransferInput {
                recipient: recipient_g.clone(),
                asset_sac: custom_sac,
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .unwrap_err();
    assert_eq!(blocked.0, McpErrorCode::ContractNotAllowlisted);
}

#[tokio::test]
async fn mcp_sep41_contract_call_enforces_recipient_allowlist_over_streamable_http() {
    use rmcp::transport::{
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
    };

    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_resp: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_address = deploy_resp["c_address"].as_str().unwrap().to_owned();

    // Fund the Smart Account so simulated XLM SAC transfers succeed.
    harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_address}/fund",
            harness.base_url
        ))
        .send()
        .await
        .unwrap();

    let allowed_g = dummy_g_address(91);
    let disallowed_g = dummy_g_address(92);

    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Strict Recipient MCP Agent",
        "scopes": ["propose:transfer", "propose:contract_call"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "allowed_recipients": [&allowed_g],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let raw_token = tok_resp["raw_token"].as_str().unwrap().to_owned();

    let transport = StreamableHttpClientTransport::from_config(
        StreamableHttpClientTransportConfig::with_uri(format!("{}/mcp", harness.base_url))
            .auth_header(&raw_token),
    );
    let client = ().serve(transport).await.expect("connect streamable http mcp");

    // 1. turq_propose_transfer to disallowed_g returns RECIPIENT_NOT_ALLOWLISTED.
    let transfer_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_transfer").with_arguments(to_obj(json!({
                "recipient": &disallowed_g,
                "asset_sac": NATIVE_XLM_SAC_TESTNET,
                "amount_stroops": "10000000"
            }))),
        )
        .await
        .unwrap();
    assert_eq!(transfer_res.is_error, Some(true));
    let transfer_err: McpErrorPayload =
        serde_json::from_value(transfer_res.structured_content.unwrap()).unwrap();
    assert_eq!(
        transfer_err.error_code,
        McpErrorCode::RecipientNotAllowlisted
    );

    // 2. turq_propose_contract_call on XLM SAC `transfer` with disallowed_g at arg index 1
    //    must ALSO return RECIPIENT_NOT_ALLOWLISTED.
    let call_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "transfer",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "address", "value": &disallowed_g },
                        { "type": "i128", "value": "10000000" }
                    ],
                    "estimated_value_stroops": "10000000"
                }),
            )),
        )
        .await
        .unwrap();
    assert_eq!(call_res.is_error, Some(true));
    let call_err: McpErrorPayload =
        serde_json::from_value(call_res.structured_content.unwrap()).unwrap();
    assert_eq!(call_err.error_code, McpErrorCode::RecipientNotAllowlisted);

    // 3. turq_propose_contract_call on XLM SAC `transfer` with allowed_g succeeds with
    //    NEW_RECIPIENT risk flag and populates recipient on the queued approval.
    let ok_res = client
        .call_tool(
            CallToolRequestParams::new("turq_propose_contract_call").with_arguments(to_obj(
                json!({
                    "contract_id": NATIVE_XLM_SAC_TESTNET,
                    "method": "transfer",
                    "args": [
                        { "type": "address", "value": &c_address },
                        { "type": "address", "value": &allowed_g },
                        { "type": "i128", "value": "10000000" }
                    ],
                    "estimated_value_stroops": "10000000"
                }),
            )),
        )
        .await
        .unwrap();
    assert_ne!(ok_res.is_error, Some(true));
    let ok_out: ProposeActionOutput =
        serde_json::from_value(ok_res.structured_content.unwrap()).unwrap();
    assert_eq!(ok_out.status, ApprovalStatus::PendingApproval);
    assert!(ok_out.risk_flags.contains(&RiskFlag::NewRecipient));
    let rec = harness
        .state
        .db
        .get_approval(&ok_out.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec.recipient.as_deref(), Some(allowed_g.as_str()));

    let _ = client.cancel().await;
}

fn mcp_initialize_payload() -> String {
    json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "probe", "version": "0.0.1" }
        }
    })
    .to_string()
}

async fn create_test_scoped_token(
    harness: &common::TestHarness,
    kp: &turq_crypto::TurqKeypair,
    c_address: &str,
    label: &str,
) -> (String, String) {
    let tok_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": label,
        "scopes": ["read:balances", "read:policy"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "100000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(kp, c_address, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    (
        tok_resp["token"]["token_id"].as_str().unwrap().to_owned(),
        tok_resp["raw_token"].as_str().unwrap().to_owned(),
    )
}

#[tokio::test]
async fn mcp_http_enforces_auth_body_limit_rate_limit_and_cors_preflight() {
    let harness = spawn_test_server(|cfg| {
        cfg.mcp_ip_hourly_limit = 6;
        cfg.mcp_global_hourly_limit = 20;
    })
    .await;

    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());
    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_address = deploy["c_address"].as_str().unwrap().to_owned();

    let (token_id, raw_token) =
        create_test_scoped_token(&harness, &kp, &c_address, "HTTP Guard Agent").await;
    let (expired_token_id, expired_raw_token) =
        create_test_scoped_token(&harness, &kp, &c_address, "Expired Agent").await;
    sqlx::query("UPDATE scoped_tokens SET expires_at = ? WHERE token_id = ?")
        .bind("2000-01-01T00:00:00Z")
        .bind(&expired_token_id)
        .execute(harness.state.db.pool())
        .await
        .unwrap();

    let mcp_url = format!("{}/mcp", harness.base_url);
    let init_payload = mcp_initialize_payload();

    // 1. CORS preflight OPTIONS /mcp succeeds without Authorization header.
    let preflight = harness
        .http
        .request(reqwest::Method::OPTIONS, &mcp_url)
        .header("Origin", "http://localhost:3000")
        .header("Access-Control-Request-Method", "POST")
        .header(
            "Access-Control-Request-Headers",
            "authorization, content-type",
        )
        .send()
        .await
        .unwrap();
    assert_eq!(preflight.status(), 200);
    assert_eq!(
        preflight
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:3000")
    );

    // 2. Oversized POST /mcp (> 256 KiB) returns 413 Payload Too Large (even with valid bearer).
    let oversized_padding = "a".repeat(300 * 1024);
    let oversized_payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": oversized_padding, "version": "0.0.1" }
        }
    })
    .to_string();
    let oversized_resp = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(oversized_payload)
        .send()
        .await
        .unwrap();
    assert_eq!(oversized_resp.status(), 413);

    // 3. Unauthenticated POST /mcp initialize returns 401 Unauthorized (request #1 of 6).
    let unauth_resp = harness
        .http
        .post(&mcp_url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_resp.status(), 401);
    assert!(unauth_resp.headers().get("mcp-session-id").is_none());
    let unauth_json: Value = unauth_resp.json().await.unwrap();
    assert_eq!(unauth_json["error"]["code"], "UNAUTHORIZED");

    // 4. Invalid bearer token returns 401 Unauthorized (request #2 of 6).
    let invalid_resp = harness
        .http
        .post(&mcp_url)
        .header(
            "Authorization",
            "Bearer turq_tok_00000000000000000000000000",
        )
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(invalid_resp.status(), 401);
    assert!(invalid_resp.headers().get("mcp-session-id").is_none());

    // 5. Expired bearer token returns 401 TOKEN_EXPIRED (request #3 of 6).
    let expired_resp = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {expired_raw_token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(expired_resp.status(), 401);
    assert!(expired_resp.headers().get("mcp-session-id").is_none());
    let expired_json: Value = expired_resp.json().await.unwrap();
    assert_eq!(expired_json["error"]["code"], "TOKEN_EXPIRED");

    // 6. Revoked bearer token returns 401 TOKEN_REVOKED (request #4 of 6).
    let revoke_resp = apply_headers(
        harness
            .http
            .delete(format!("{}/api/v1/tokens/{token_id}", harness.base_url)),
        sign_admin_headers(
            &kp,
            &c_address,
            "DELETE",
            &format!("/api/v1/tokens/{token_id}"),
            &[],
        ),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(revoke_resp.status(), 200);

    let revoked_resp = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(revoked_resp.status(), 401);
    assert!(revoked_resp.headers().get("mcp-session-id").is_none());
    let revoked_json: Value = revoked_resp.json().await.unwrap();
    assert_eq!(revoked_json["error"]["code"], "TOKEN_REVOKED");

    // 7. Exhaust remaining per-IP /mcp rate limit (requests #5 and #6), then verify #7 returns 429.
    for _ in 0..2 {
        let resp = harness
            .http
            .post(&mcp_url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .body(init_payload.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 401);
    }

    let rate_limited = harness
        .http
        .post(&mcp_url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload)
        .send()
        .await
        .unwrap();
    assert_eq!(rate_limited.status(), 429);
    assert!(rate_limited.headers().get("retry-after").is_some());
}

#[tokio::test]
async fn mcp_http_enforces_per_token_and_global_session_caps_and_releases_slots() {
    let harness = spawn_test_server(|cfg| {
        cfg.mcp_max_sessions_per_token = 2;
        cfg.mcp_max_sessions_global = 3;
        cfg.mcp_session_keep_alive_secs = 2;
    })
    .await;

    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());
    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_address = deploy["c_address"].as_str().unwrap().to_owned();

    let (_tok1_id, raw_tok1) =
        create_test_scoped_token(&harness, &kp, &c_address, "Session Cap Agent 1").await;
    let (_tok2_id, raw_tok2) =
        create_test_scoped_token(&harness, &kp, &c_address, "Session Cap Agent 2").await;

    let mcp_url = format!("{}/mcp", harness.base_url);
    let init_payload = mcp_initialize_payload();

    // Open 2 sessions with token 1 (hits per-token cap = 2).
    let mut tok1_sessions = Vec::new();
    for _ in 0..2 {
        let resp = harness
            .http
            .post(&mcp_url)
            .header("Authorization", format!("Bearer {raw_tok1}"))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .body(init_payload.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 200);
        let sid = resp
            .headers()
            .get("mcp-session-id")
            .expect("mcp-session-id header")
            .to_str()
            .unwrap()
            .to_owned();
        tok1_sessions.push(sid);
    }

    // 3rd concurrent session for token 1 is rejected with 429 Too Many Requests.
    let tok1_over_cap = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok1}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(tok1_over_cap.status(), 429);
    assert!(tok1_over_cap.headers().get("retry-after").is_some());

    // Cross-token use of token 1's session ID with token 2 is rejected with 401 Unauthorized.
    let hijack_resp = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok2}"))
        .header("Mcp-Session-Id", &tok1_sessions[0])
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(hijack_resp.status(), 401);

    // Token 2 can open 1 session (reaching global cap = 3).
    let tok2_resp = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok2}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(tok2_resp.status(), 200);
    let tok2_sid = tok2_resp
        .headers()
        .get("mcp-session-id")
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();

    // 2nd session for token 2 hits global cap (3) -> 503 Service Unavailable.
    let global_over_cap = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok2}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(global_over_cap.status(), 503);
    assert!(global_over_cap.headers().get("retry-after").is_some());

    // Closing one of token 1's sessions via DELETE /mcp immediately releases its slot.
    let delete_resp = harness
        .http
        .delete(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok1}"))
        .header("Mcp-Session-Id", &tok1_sessions[0])
        .send()
        .await
        .unwrap();
    assert!(delete_resp.status().is_success());

    // Now token 2 can open its 2nd session cleanly.
    let tok2_second = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok2}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(tok2_second.status(), 200);

    // Wait past the 2-second idle keep-alive timeout so all idle sessions expire and release slots.
    tokio::time::sleep(std::time::Duration::from_millis(2_400)).await;

    // After idle expiry, token 1 can open a fresh session even without explicit DELETEs.
    let post_expiry = harness
        .http
        .post(&mcp_url)
        .header("Authorization", format!("Bearer {raw_tok1}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(init_payload)
        .send()
        .await
        .unwrap();
    assert_eq!(post_expiry.status(), 200);

    // Silence unused warning if tok2_sid wasn't explicitly deleted before idle expiry.
    assert!(!tok2_sid.is_empty());
}

fn to_obj(v: Value) -> JsonObject {
    v.as_object().expect("json object").clone()
}
