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
use turq_agent_demo::{run_demo_flow, DemoConfig};
use turq_server::{mcp::TurqMcpServer, tx_builder::sign_soroban_auth_entries};
use turq_types::{
    ApprovalStatus, GetWalletOverviewOutput, McpErrorCode, McpErrorPayload, RiskFlag, StroopAmount,
    NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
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

    let revoked_call = client
        .call_tool(CallToolRequestParams::new("turq_get_wallet_overview"))
        .await
        .unwrap();
    assert_eq!(revoked_call.is_error, Some(true));
    let revoked_err: McpErrorPayload =
        serde_json::from_value(revoked_call.structured_content.unwrap()).unwrap();
    assert_eq!(revoked_err.error_code, McpErrorCode::TokenRevoked);

    let _ = client.cancel().await;
}

fn to_obj(v: Value) -> JsonObject {
    v.as_object().expect("json object").clone()
}
