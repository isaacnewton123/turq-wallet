//! Concurrency, parallel split-bypass defense, sequence serialization (`tx_bad_seq` prevention),
//! and `429 Too Many Requests` rate-limit stress tests.

mod common;

use std::sync::Arc;

use futures::future::join_all;
use rmcp::{model::CallToolRequestParams, ServiceExt};
use serde_json::{json, Value};
use turq_server::tx_builder::{
    build_invoke_contract_envelope_b64, i128_to_scval, sign_soroban_auth_entries,
    strkey_to_sc_address,
};
use turq_types::{
    McpErrorCode, McpErrorPayload, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
};

use common::{apply_headers, generate_test_keypair, sign_admin_headers, spawn_test_server};

#[tokio::test]
async fn twenty_five_parallel_split_bypass_proposals_enforce_exact_daily_cap() {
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

    // Give wallet 1000 XLM on-chain so simulation never runs out of funds.
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 10_000_000_000)
        .await;

    // Issue token with per_tx = 30 XLM (300_000_000) and daily = 100 XLM (1_000_000_000).
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Parallel Stress Agent",
        "scopes": ["propose:transfer", "read:policy"],
        "per_tx_limit_stroops": "300000000",
        "daily_limit_stroops": "1000000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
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
    .unwrap()
    .json()
    .await
    .unwrap();
    let raw_token = tok_res["raw_token"].as_str().unwrap().to_owned();

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".to_owned();
    let mcp_url = format!("{}/mcp", harness.base_url);

    // Launch 25 concurrent MCP tasks each requesting 20 XLM (200_000_000 stroops).
    // Exactly 5 MUST succeed (= 100 XLM total), and 20 MUST fail with POLICY_LIMIT_EXCEEDED!
    let mut handles = Vec::with_capacity(25);
    for idx in 0..25u32 {
        let url = mcp_url.clone();
        let tok = raw_token.clone();
        let rec = recipient.clone();
        handles.push(tokio::spawn(async move {
            let cfg = rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(url)
                .auth_header(tok);
            let client = ()
                .serve(rmcp::transport::streamable_http_client::StreamableHttpClientTransport::from_config(cfg))
                .await
                .expect("mcp connect");
            let args = json!({
                "recipient": rec,
                "asset_sac": NATIVE_XLM_SAC_TESTNET,
                "amount_stroops": "200000000",
                "memo": format!("Concurrent proposal #{idx}")
            })
            .as_object()
            .unwrap()
            .clone();
            let res = client
                .call_tool(CallToolRequestParams::new("turq_propose_transfer").with_arguments(args))
                .await
                .expect("call_tool");
            let _ = client.cancel().await;
            res
        }));
    }

    let results = join_all(handles).await;
    let mut accepted = 0usize;
    let mut policy_rejected = 0usize;
    for joined in results {
        let call_res = joined.expect("task join");
        if call_res.is_error == Some(true) {
            let err: McpErrorPayload =
                serde_json::from_value(call_res.structured_content.expect("sc")).unwrap();
            assert_eq!(err.error_code, McpErrorCode::PolicyLimitExceeded);
            policy_rejected += 1;
        } else {
            accepted += 1;
        }
    }

    assert_eq!(
        accepted, 5,
        "exact integer daily cap allows only 5 x 20 XLM"
    );
    assert_eq!(policy_rejected, 20);

    // Double check persisted total in SQLite is exactly 100.0000000 XLM (`1000000000` stroops).
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT amount_stroops FROM approval_requests WHERE c_address = ? AND status = 'PENDING_APPROVAL'",
    )
    .bind(&c_address)
    .fetch_all(harness.state.db.pool())
    .await
    .unwrap();
    assert_eq!(rows.len(), 5);
    let total_i128: i128 = rows.iter().map(|(s,)| s.parse::<i128>().unwrap()).sum();
    assert_eq!(total_i128, 1_000_000_000);
}

#[tokio::test]
async fn ten_concurrent_sponsored_submissions_serialize_sequences_without_tx_bad_seq() {
    let harness = Arc::new(spawn_test_server(|_| {}).await);
    let kp = generate_test_keypair();
    let dep: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_address = dep["c_address"].as_str().unwrap().to_owned();
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 5_000_000_000)
        .await;

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let (seq_before, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();

    // Prepare 10 independent Recording Mode transactions, sign each with ML-DSA-65, and sponsor all 10 concurrently!
    let mut signed_xdrs = Vec::with_capacity(10);
    for _ in 0..10 {
        let (unsigned_xdr, _) = harness
            .state
            .relayer
            .prepare_recording_proposal_xdr(
                NATIVE_XLM_SAC_TESTNET,
                "transfer",
                vec![
                    stellar_xdr::ScVal::Address(strkey_to_sc_address(&c_address).unwrap()),
                    stellar_xdr::ScVal::Address(strkey_to_sc_address(recipient).unwrap()),
                    i128_to_scval(10_000_000),
                ],
            )
            .await
            .expect("recording");
        let signed = sign_soroban_auth_entries(
            &unsigned_xdr,
            STELLAR_TESTNET_PASSPHRASE,
            &c_address,
            &kp,
            55_000,
        )
        .expect("sign");
        signed_xdrs.push(signed);
    }

    let futs = signed_xdrs.into_iter().map(|xdr| {
        let h = harness.clone();
        tokio::spawn(async move {
            let resp = h
                .http
                .post(format!("{}/api/v1/tx/sponsor", h.base_url))
                .json(&json!({ "signed_tx_xdr": xdr }))
                .send()
                .await
                .expect("sponsor");
            assert_eq!(resp.status(), 200);
            resp.json::<Value>().await.expect("json")
        })
    });

    let settled = join_all(futs).await;
    let mut hashes = Vec::new();
    for res in settled {
        let body = res.expect("join");
        assert_eq!(body["status"], "SUCCESS");
        hashes.push(body["tx_hash"].as_str().unwrap().to_owned());
    }
    assert_eq!(hashes.len(), 10);

    let (seq_after, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        seq_after,
        seq_before + 10,
        "relayer mutex must produce strictly sequential nonces"
    );

    // Unused helper check clean
    let _ = build_invoke_contract_envelope_b64;
}

#[tokio::test]
async fn rate_limiter_returns_429_for_deploy_and_fund_floods() {
    let harness = spawn_test_server(|cfg| {
        cfg.deploy_ip_hourly_limit = 2;
        cfg.deploy_global_hourly_limit = 5;
        cfg.fund_ip_hourly_limit = 3;
        cfg.fund_cooldown_secs = 3600;
    })
    .await;

    let kp1 = generate_test_keypair();
    let kp2 = generate_test_keypair();
    let kp3 = generate_test_keypair();

    // First two deploys succeed (200)
    let dep1 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp1.public_key_bytes()) }))
        .send()
        .await
        .unwrap();
    assert_eq!(dep1.status(), 200);
    let c1 = dep1.json::<Value>().await.unwrap()["c_address"]
        .as_str()
        .unwrap()
        .to_owned();

    let dep2 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp2.public_key_bytes()) }))
        .send()
        .await
        .unwrap();
    assert_eq!(dep2.status(), 200);

    // Third NEW deploy from same IP hits 429 Too Many Requests
    let dep3 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp3.public_key_bytes()) }))
        .send()
        .await
        .unwrap();
    assert_eq!(dep3.status(), 429);

    // Idempotent re-deploy of already-deployed kp1 STILL short-circuits with 200 OK!
    let dep1_again = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp1.public_key_bytes()) }))
        .send()
        .await
        .unwrap();
    assert_eq!(dep1_again.status(), 200);

    // Faucet fund succeeds once for c1, second immediate drip returns 429 cooldown
    let f1 = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(f1.status(), 200);

    let f2 = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(f2.status(), 429);
}
