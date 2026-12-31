//! Concurrency, parallel split-bypass defense, sequence serialization (`tx_bad_seq` prevention),
//! and `429 Too Many Requests` rate-limit stress tests.

mod common;

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use futures::future::join_all;
use rmcp::{model::CallToolRequestParams, ServiceExt};
use serde_json::{json, Value};
use tokio::sync::Notify;
use turq_server::{
    tx_builder::{i128_to_scval, sign_soroban_auth_entries, strkey_to_sc_address},
    AppState,
};
use turq_types::{
    ApprovalStatus, McpErrorCode, McpErrorPayload, ProposeContractCallInput, ProposeTransferInput,
    StroopAmount, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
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

    // 25 concurrent requests of 20 XLM each: 5 fit within the 100 XLM daily cap, 20 fail.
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

    // Prepare 10 Recording Mode transactions, sign each with ML-DSA-65, and sponsor concurrently.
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

#[tokio::test]
async fn sponsor_endpoint_enforces_per_wallet_rate_limit_429() {
    let harness = spawn_test_server(|cfg| {
        cfg.sponsor_wallet_hourly_limit = 2;
        cfg.sponsor_ip_hourly_limit = 50;
        cfg.sponsor_global_hourly_limit = 50;
    })
    .await;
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 500_000_000)
        .await;

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let mut statuses = Vec::new();
    let mut retry_after = None;
    for _ in 0..3 {
        let (unsigned_xdr, _) = harness
            .state
            .relayer
            .prepare_recording_proposal_xdr(
                NATIVE_XLM_SAC_TESTNET,
                "transfer",
                vec![
                    stellar_xdr::ScVal::Address(strkey_to_sc_address(&c_address).unwrap()),
                    stellar_xdr::ScVal::Address(strkey_to_sc_address(recipient).unwrap()),
                    i128_to_scval(1_000_000),
                ],
            )
            .await
            .unwrap();
        let signed = sign_soroban_auth_entries(
            &unsigned_xdr,
            STELLAR_TESTNET_PASSPHRASE,
            &c_address,
            &kp,
            55_000,
        )
        .unwrap();
        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .json(&json!({ "signed_tx_xdr": signed }))
            .send()
            .await
            .unwrap();
        if resp.status() == 429 {
            retry_after = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .map(ToOwned::to_owned);
        }
        statuses.push(resp.status().as_u16());
    }

    assert_eq!(statuses, vec![200, 200, 429]);
    assert!(retry_after.is_some());
}

#[tokio::test]
async fn concurrent_double_submit_and_freeze_races_prevent_duplicate_settlement() {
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 1_000_000_000)
        .await;

    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Double Click Race Agent",
        "scopes": ["propose:transfer"],
        "per_tx_limit_stroops": "100000000",
        "daily_limit_stroops": "500000000",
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
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(tok_res["raw_token"].as_str().unwrap())
        .await
        .unwrap();

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".to_owned();
    let p1 = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: turq_types::StroopAmount(25_000_000),
                memo: Some("double click test".to_owned()),
            },
        )
        .await
        .unwrap();
    let item1_path = format!("/api/v1/approvals/item/{}", p1.approval_id);
    let item1: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item1_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item1_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let signed1 = sign_soroban_auth_entries(
        item1["unsigned_xdr"].as_str().unwrap(),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .unwrap();

    // 1. Fire 5 simultaneous double-click submissions for the same approval_id.
    let mut submit_tasks = Vec::with_capacity(5);
    for _ in 0..5 {
        let h = harness.clone();
        let aid = p1.approval_id.clone();
        let xdr = signed1.clone();
        submit_tasks.push(tokio::spawn(async move {
            let resp = h
                .http
                .post(format!("{}/api/v1/approvals/{aid}/submit", h.base_url))
                .json(&json!({ "signed_tx_xdr": xdr }))
                .send()
                .await
                .unwrap();
            resp.status().as_u16()
        }));
    }
    let statuses: Vec<u16> = join_all(submit_tasks)
        .await
        .into_iter()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(statuses.iter().filter(|&&s| s == 200).count(), 1);
    assert_eq!(statuses.iter().filter(|&&s| s == 409).count(), 4);
    assert_eq!(
        harness
            .stellar
            .get_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address)
            .await,
        975_000_000,
        "double-click must debit balance strictly once"
    );

    // 2. Race approval submission against concurrent Emergency Freeze.
    let p2 = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient,
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: turq_types::StroopAmount(10_000_000),
                memo: Some("freeze race test".to_owned()),
            },
        )
        .await
        .unwrap();
    let item2_path = format!("/api/v1/approvals/item/{}", p2.approval_id);
    let item2: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item2_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item2_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let signed2 = sign_soroban_auth_entries(
        item2["unsigned_xdr"].as_str().unwrap(),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .unwrap();

    let freeze_body = serde_json::to_vec(&json!({ "is_frozen": true })).unwrap();
    let freeze_headers = sign_admin_headers(
        &kp,
        &c_address,
        "POST",
        &format!("/api/v1/wallets/{c_address}/freeze"),
        &freeze_body,
    );

    let submit_fut = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, p2.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": signed2 }))
        .send();
    let freeze_fut = apply_headers(
        harness
            .http
            .post(format!(
                "{}/api/v1/wallets/{c_address}/freeze",
                harness.base_url
            ))
            .header("content-type", "application/json")
            .body(freeze_body),
        freeze_headers,
    )
    .send();

    let (sub_res, frz_res) = tokio::join!(submit_fut, freeze_fut);
    let sub_status = sub_res.unwrap().status().as_u16();
    let frz_resp = frz_res.unwrap();
    assert_eq!(frz_resp.status(), 200);
    let frz_json: Value = frz_resp.json().await.unwrap();
    let cancelled = frz_json["cancelled_approvals"].as_u64().unwrap();

    let final_rec = harness
        .state
        .db
        .get_approval(&p2.approval_id)
        .await
        .unwrap()
        .unwrap();
    let final_bal = harness
        .stellar
        .get_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address)
        .await;

    if sub_status == 200 {
        assert_eq!(
            final_rec.status,
            turq_types::ApprovalStatus::ApprovedSettled
        );
        assert!(final_rec.tx_hash.is_some());
        assert_eq!(cancelled, 0);
        assert_eq!(final_bal, 965_000_000);
    } else {
        assert!(matches!(sub_status, 403 | 409));
        assert_eq!(
            final_rec.status,
            turq_types::ApprovalStatus::CancelledByFreeze
        );
        assert_eq!(cancelled, 1);
        assert_eq!(final_bal, 975_000_000);
    }
}

async fn issue_test_token(
    harness: &common::TestHarness,
    kp: &turq_crypto::TurqKeypair,
    c_address: &str,
    label: &str,
    scopes: &[&str],
) -> (String, turq_server::db::AuthenticatedToken) {
    let body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": label,
        "scopes": scopes,
        "per_tx_limit_stroops": "200000000",
        "daily_limit_stroops": "500000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let headers = sign_admin_headers(kp, c_address, "POST", "/api/v1/tokens", &body);
    let resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(body),
        headers,
    )
    .send()
    .await
    .unwrap();
    assert_eq!(resp.status(), 200);
    let tok_json: Value = resp.json().await.unwrap();
    let raw_token = tok_json["raw_token"].as_str().unwrap();
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(raw_token)
        .await
        .unwrap();
    (auth_tok.token_id.clone(), auth_tok)
}

#[tokio::test]
async fn slow_rpc_finality_polling_does_not_block_freeze_revoke_or_reject() {
    let harness = spawn_test_server(|_| {}).await;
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 1_000_000_000)
        .await;

    // Issue two scoped agent tokens for the same wallet.
    let (_tok1_id, auth_tok1) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Primary Agent",
        &["propose:transfer", "read:activity"],
    )
    .await;
    let (tok2_id, auth_tok2) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Secondary Agent",
        &["propose:transfer", "read:activity"],
    )
    .await;

    let recipient = common::dummy_g_address(0xD1);

    // Queue 4 approvals:
    // A (tok1): will be submitted and held in 2s RPC finality poll (SUBMITTING).
    // B (tok1): will be rejected while A is submitting.
    // C (tok2): will be cancelled when tok2 is revoked while A is submitting.
    // D (tok1): will be cancelled when wallet is frozen while A is submitting.
    let prop_a = harness
        .state
        .propose_transfer_action(
            &auth_tok1,
            &ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(50_000_000),
                memo: Some("slow submit A".to_owned()),
            },
        )
        .await
        .unwrap();
    let prop_b = harness
        .state
        .propose_transfer_action(
            &auth_tok1,
            &ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(10_000_000),
                memo: Some("reject B".to_owned()),
            },
        )
        .await
        .unwrap();
    let prop_c = harness
        .state
        .propose_transfer_action(
            &auth_tok2,
            &ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(10_000_000),
                memo: Some("revoke C".to_owned()),
            },
        )
        .await
        .unwrap();
    let prop_d = harness
        .state
        .propose_transfer_action(
            &auth_tok1,
            &ProposeTransferInput {
                recipient,
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(10_000_000),
                memo: Some("freeze D".to_owned()),
            },
        )
        .await
        .unwrap();

    let item_a_path = format!("/api/v1/approvals/item/{}", prop_a.approval_id);
    let item_a: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_a_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item_a_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let signed_a = sign_soroban_auth_entries(
        item_a["unsigned_xdr"].as_str().unwrap(),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .unwrap();

    // Hold mock RPC getTransaction finality polling at a deterministic release gate.
    let poll_started = Arc::new(Notify::new());
    let poll_gate = Arc::new(Notify::new());
    harness
        .stellar
        .set_get_tx_gate(Some(poll_started.clone()), Some(poll_gate.clone()))
        .await;

    let http_a = harness.http.clone();
    let url_a = format!(
        "{}/api/v1/approvals/{}/submit",
        harness.base_url, prop_a.approval_id
    );
    let signed_a_dup = signed_a.clone();
    let submit_a_handle = tokio::spawn(async move {
        http_a
            .post(url_a)
            .json(&json!({ "signed_tx_xdr": signed_a }))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    });

    // Wait deterministically until submission A is gated inside getTransaction finality polling.
    tokio::time::timeout(Duration::from_secs(5), poll_started.notified())
        .await
        .expect("timed out waiting for submit A to enter getTransaction poll");

    // Verify A is durably in SUBMITTING state and counted in rolling 24h budget.
    let mid_a = harness
        .state
        .db
        .get_approval(&prop_a.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mid_a.status, ApprovalStatus::Submitting);
    let used_while_submitting = harness
        .state
        .db
        .compute_rolling_24h_used(&auth_tok1.token_id, chrono::Utc::now())
        .await
        .unwrap();
    // A (50M SUBMITTING) + B (10M PENDING) + D (10M PENDING) = 70M.
    assert_eq!(used_while_submitting.as_i128(), 70_000_000);

    // Duplicate concurrent submit of A must fail fast with 409 while A is still gated.
    let dup_status = tokio::time::timeout(
        Duration::from_secs(5),
        harness
            .http
            .post(format!(
                "{}/api/v1/approvals/{}/submit",
                harness.base_url, prop_a.approval_id
            ))
            .json(&json!({ "signed_tx_xdr": signed_a_dup }))
            .send(),
    )
    .await
    .expect("duplicate submit timed out while getTransaction was gated")
    .unwrap()
    .status()
    .as_u16();
    assert_eq!(dup_status, 409);
    assert!(
        !submit_a_handle.is_finished(),
        "background submit A must still be gated in getTransaction during duplicate submit"
    );

    // 1. reject_approval_handler on B must complete while A is still gated in getTransaction.
    let reject_body = serde_json::to_vec(&json!({ "reason": "not needed" })).unwrap();
    let reject_path = format!("/api/v1/approvals/{}/reject", prop_b.approval_id);
    let reject_headers = sign_admin_headers(&kp, &c_address, "POST", &reject_path, &reject_body);
    let reject_resp = tokio::time::timeout(
        Duration::from_secs(5),
        apply_headers(
            harness
                .http
                .post(format!("{}{}", harness.base_url, reject_path))
                .header("content-type", "application/json")
                .body(reject_body),
            reject_headers,
        )
        .send(),
    )
    .await
    .expect("reject_approval_handler timed out while getTransaction was gated")
    .unwrap();
    assert_eq!(reject_resp.status(), 200);
    assert!(
        !submit_a_handle.is_finished(),
        "background submit A must still be gated in getTransaction after reject_approval_handler"
    );

    // 2. revoke_token on tok2 must complete while A is still gated in getTransaction.
    let revoke_path = format!("/api/v1/tokens/{tok2_id}");
    let revoke_headers = sign_admin_headers(&kp, &c_address, "DELETE", &revoke_path, b"");
    let revoke_resp = tokio::time::timeout(
        Duration::from_secs(5),
        apply_headers(
            harness
                .http
                .delete(format!("{}{}", harness.base_url, revoke_path)),
            revoke_headers,
        )
        .send(),
    )
    .await
    .expect("revoke_token timed out while getTransaction was gated")
    .unwrap();
    assert_eq!(revoke_resp.status(), 200);
    assert!(
        !submit_a_handle.is_finished(),
        "background submit A must still be gated in getTransaction after revoke_token"
    );
    let rec_c = harness
        .state
        .db
        .get_approval(&prop_c.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec_c.status, ApprovalStatus::CancelledByFreeze);

    // 3. set_wallet_frozen must complete while A is still gated, cancelling D but NOT A.
    let freeze_body = serde_json::to_vec(&json!({ "is_frozen": true })).unwrap();
    let freeze_path = format!("/api/v1/wallets/{c_address}/freeze");
    let freeze_headers = sign_admin_headers(&kp, &c_address, "POST", &freeze_path, &freeze_body);
    let freeze_resp = tokio::time::timeout(
        Duration::from_secs(5),
        apply_headers(
            harness
                .http
                .post(format!("{}{}", harness.base_url, freeze_path))
                .header("content-type", "application/json")
                .body(freeze_body),
            freeze_headers,
        )
        .send(),
    )
    .await
    .expect("set_wallet_frozen timed out while getTransaction was gated")
    .unwrap();
    assert_eq!(freeze_resp.status(), 200);
    assert!(
        !submit_a_handle.is_finished(),
        "background submit A must still be gated in getTransaction after set_wallet_frozen"
    );
    let freeze_json: Value = freeze_resp.json().await.unwrap();
    assert_eq!(
        freeze_json["cancelled_approvals"].as_u64().unwrap(),
        1,
        "only pending approval D should be cancelled; SUBMITTING approval A must be excluded"
    );

    let rec_d = harness
        .state
        .db
        .get_approval(&prop_d.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec_d.status, ApprovalStatus::CancelledByFreeze);

    // Release the getTransaction gate and confirm A settles cleanly as APPROVED_SETTLED.
    harness.stellar.set_get_tx_gate(None, None).await;
    poll_gate.notify_one();
    let sub_a_status = tokio::time::timeout(Duration::from_secs(5), submit_a_handle)
        .await
        .expect("timed out waiting for submit A to settle after releasing gate")
        .unwrap();
    assert_eq!(sub_a_status, 200);
    let final_a = harness
        .state
        .db
        .get_approval(&prop_a.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(final_a.status, ApprovalStatus::ApprovedSettled);
    assert!(final_a.tx_hash.is_some());
}

#[tokio::test]
async fn held_wallet_lock_regression_check_exceeds_latency_threshold() {
    // Regression control proving that if wallet_lock were held across a slow RPC poll
    // (as before the short-lock refactor), set_wallet_frozen would exceed the 100ms threshold.
    let harness = spawn_test_server(|_| {}).await;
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

    let lock = harness.state.db.wallet_lock(&c_address).await;
    let guard = lock.lock_owned().await;
    let holder = tokio::spawn(async move {
        let _held_across_poll = guard;
        tokio::time::sleep(Duration::from_millis(250)).await;
    });

    let start = Instant::now();
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, true, None)
        .await
        .unwrap();
    let elapsed = start.elapsed();
    holder.await.unwrap();

    assert!(
        elapsed >= Duration::from_millis(200),
        "holding wallet_lock across RPC I/O must stall set_wallet_frozen past 100ms (got {elapsed:?})"
    );
}

#[tokio::test]
async fn slow_recording_simulation_does_not_block_token_revocation_and_fails_final_policy_check() {
    let harness = spawn_test_server(|_| {}).await;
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 1_000_000_000)
        .await;

    let recipient = common::dummy_g_address(0xE1);

    // 1. Slow transfer Recording Mode simulation vs immediate revoke_token.
    let (tok1_id, auth_tok1) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Slow Transfer Agent",
        &["propose:transfer", "propose:contract_call"],
    )
    .await;

    let sim_started = Arc::new(Notify::new());
    let sim_gate = Arc::new(Notify::new());
    harness
        .stellar
        .set_simulate_tx_gate(Some(sim_started.clone()), Some(sim_gate.clone()))
        .await;

    let state_clone = harness.state.clone();
    let recipient_clone = recipient.clone();
    let propose_handle = tokio::spawn(async move {
        state_clone
            .propose_transfer_action(
                &auth_tok1,
                &ProposeTransferInput {
                    recipient: recipient_clone,
                    asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                    amount_stroops: StroopAmount(25_000_000),
                    memo: Some("slow sim transfer".to_owned()),
                },
            )
            .await
    });

    tokio::time::timeout(Duration::from_secs(5), sim_started.notified())
        .await
        .expect("timed out waiting for transfer simulation to enter gate");

    tokio::time::timeout(
        Duration::from_secs(5),
        harness.state.db.revoke_token(&c_address, &tok1_id),
    )
    .await
    .expect("revoke_token timed out while transfer simulation was gated")
    .unwrap();
    assert!(
        !propose_handle.is_finished(),
        "background transfer simulation must still be gated after revoke_token completes"
    );

    harness.stellar.set_simulate_tx_gate(None, None).await;
    sim_gate.notify_one();
    let err = tokio::time::timeout(Duration::from_secs(5), propose_handle)
        .await
        .expect("timed out waiting for transfer proposal after releasing gate")
        .unwrap()
        .expect_err("in-flight transfer proposal must fail final policy check after revocation");
    assert_eq!(err.0, McpErrorCode::TokenRevoked);
    assert!(harness
        .state
        .db
        .list_approvals_for_wallet(&c_address, None, 20)
        .await
        .unwrap()
        .is_empty());

    // 2. Slow contract_call Recording Mode simulation vs immediate revoke_token.
    let (tok2_id, auth_tok2) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Slow Contract Agent",
        &["propose:contract_call"],
    )
    .await;

    let sim2_started = Arc::new(Notify::new());
    let sim2_gate = Arc::new(Notify::new());
    harness
        .stellar
        .set_simulate_tx_gate(Some(sim2_started.clone()), Some(sim2_gate.clone()))
        .await;

    let state_clone2 = harness.state.clone();
    let c_addr_clone = c_address.clone();
    let call_handle = tokio::spawn(async move {
        state_clone2
            .propose_contract_call_action(
                &auth_tok2,
                &ProposeContractCallInput {
                    contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
                    method: "transfer".to_owned(),
                    args: vec![
                        turq_types::ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(c_addr_clone),
                        },
                        turq_types::ContractCallArg {
                            arg_type: "address".to_owned(),
                            value: json!(recipient),
                        },
                        turq_types::ContractCallArg {
                            arg_type: "i128".to_owned(),
                            value: json!("10000000"),
                        },
                    ],
                    estimated_value_stroops: StroopAmount(10_000_000),
                    reason: Some("slow sim contract call".to_owned()),
                },
            )
            .await
    });

    tokio::time::timeout(Duration::from_secs(5), sim2_started.notified())
        .await
        .expect("timed out waiting for contract call simulation to enter gate");

    tokio::time::timeout(
        Duration::from_secs(5),
        harness.state.db.revoke_token(&c_address, &tok2_id),
    )
    .await
    .expect("revoke_token timed out while contract call simulation was gated")
    .unwrap();
    assert!(
        !call_handle.is_finished(),
        "background contract call simulation must still be gated after revoke_token completes"
    );

    harness.stellar.set_simulate_tx_gate(None, None).await;
    sim2_gate.notify_one();
    let err2 = tokio::time::timeout(Duration::from_secs(5), call_handle)
        .await
        .expect("timed out waiting for contract call proposal after releasing gate")
        .unwrap()
        .expect_err("in-flight contract call proposal must fail final policy check");
    assert_eq!(err2.0, McpErrorCode::TokenRevoked);
    assert!(harness
        .state
        .db
        .list_approvals_for_wallet(&c_address, None, 20)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn pre_broadcast_rpc_error_reverts_submitting_to_pending_for_clean_retry() {
    let harness = spawn_test_server(|_| {}).await;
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 1_000_000_000)
        .await;

    let (_tok_id, auth_tok) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Retry Agent",
        &["propose:transfer"],
    )
    .await;

    let prop = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &ProposeTransferInput {
                recipient: common::dummy_g_address(0xF1),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(20_000_000),
                memo: Some("retry test".to_owned()),
            },
        )
        .await
        .unwrap();

    let item_path = format!("/api/v1/approvals/item/{}", prop.approval_id);
    let item: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let signed_xdr = sign_soroban_auth_entries(
        item["unsigned_xdr"].as_str().unwrap(),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .unwrap();

    // Inject a transient pre-broadcast simulation outage.
    harness.stellar.set_fail_next_simulate_rpc(true).await;

    let first_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": signed_xdr }))
        .send()
        .await
        .unwrap();
    assert_eq!(first_resp.status(), 502);

    // Must have reverted cleanly from SUBMITTING back to PENDING_APPROVAL.
    let after_err = harness
        .state
        .db
        .get_approval(&prop.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after_err.status, ApprovalStatus::PendingApproval);
    assert!(after_err.tx_hash.is_none());

    // Retrying now succeeds and settles on-chain.
    let retry_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": signed_xdr }))
        .send()
        .await
        .unwrap();
    assert_eq!(retry_resp.status(), 200);
    let settled = harness
        .state
        .db
        .get_approval(&prop.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(settled.status, ApprovalStatus::ApprovedSettled);
    assert!(settled.tx_hash.is_some());
}

#[tokio::test]
async fn startup_recovery_reconciles_and_reverts_submitting_approvals_without_double_spend() {
    let harness = spawn_test_server(|_| {}).await;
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
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 1_000_000_000)
        .await;

    let (_tok_id, auth_tok) = issue_test_token(
        &harness,
        &kp,
        &c_address,
        "Recovery Agent",
        &["propose:transfer"],
    )
    .await;

    let recipient = common::dummy_g_address(0xF2);

    // Create 3 approvals and leave them in SUBMITTING to simulate an unexpected restart:
    // 1. apr_settled: tx_hash recorded and confirmed SUCCESS on ledger -> APPROVED_SETTLED.
    // 2. apr_unknown: tx_hash recorded but NOT_FOUND on ledger -> FAILED_ONCHAIN (no double-spend).
    // 3. apr_pre_broadcast: no tx_hash recorded (crashed before broadcast) -> PENDING_APPROVAL.
    let apr_settled = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(15_000_000),
                memo: Some("settled crash".to_owned()),
            },
        )
        .await
        .unwrap();
    let apr_unknown = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(15_000_000),
                memo: Some("unknown crash".to_owned()),
            },
        )
        .await
        .unwrap();
    let apr_pre_broadcast = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &ProposeTransferInput {
                recipient,
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(15_000_000),
                memo: Some("pre-broadcast crash".to_owned()),
            },
        )
        .await
        .unwrap();

    let settled_hash = "a".repeat(64);
    let unknown_hash = "b".repeat(64);
    harness
        .stellar
        .record_settled_tx(&settled_hash, 50_010)
        .await;

    for id in [
        &apr_settled.approval_id,
        &apr_unknown.approval_id,
        &apr_pre_broadcast.approval_id,
    ] {
        harness
            .state
            .db
            .transition_approval(id, ApprovalStatus::Submitting, None, None, "owner")
            .await
            .unwrap();
    }
    harness
        .state
        .db
        .record_submitting_tx_hash(&apr_settled.approval_id, &settled_hash)
        .await
        .unwrap();
    harness
        .state
        .db
        .record_submitting_tx_hash(&apr_unknown.approval_id, &unknown_hash)
        .await
        .unwrap();

    // Simulate server restart by initializing a fresh AppState against the same SQLite DB & mock RPC.
    let restarted_state = AppState::initialize(harness.state.config.clone())
        .await
        .expect("AppState restart");

    let rec_settled = restarted_state
        .db
        .get_approval(&apr_settled.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec_settled.status, ApprovalStatus::ApprovedSettled);
    assert_eq!(rec_settled.tx_hash.as_deref(), Some(settled_hash.as_str()));

    let rec_unknown = restarted_state
        .db
        .get_approval(&apr_unknown.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec_unknown.status, ApprovalStatus::FailedOnchain);
    assert_eq!(rec_unknown.tx_hash.as_deref(), Some(unknown_hash.as_str()));

    let rec_pre = restarted_state
        .db
        .get_approval(&apr_pre_broadcast.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec_pre.status, ApprovalStatus::PendingApproval);
    assert!(rec_pre.tx_hash.is_none());

    // Verify no SUBMITTING rows remain after startup recovery.
    assert!(restarted_state
        .db
        .list_submitting_approvals()
        .await
        .unwrap()
        .is_empty());

    // Verify settled and failed-unknown approvals cannot be double-submitted (409).
    let item_settled_path = format!("/api/v1/approvals/item/{}", apr_settled.approval_id);
    let item_settled: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_settled_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item_settled_path, b""),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let signed_settled = sign_soroban_auth_entries(
        item_settled["unsigned_xdr"].as_str().unwrap(),
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .unwrap();
    let dup_after_restart = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, apr_settled.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": signed_settled }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_after_restart.status(), 409);
}

async fn prepare_signed_transfer_xdr(
    harness: &common::TestHarness,
    kp: &turq_crypto::TurqKeypair,
    c_address: &str,
    recipient: &str,
    amount_stroops: i128,
) -> String {
    let (unsigned_xdr, _) = harness
        .state
        .relayer
        .prepare_recording_proposal_xdr(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                stellar_xdr::ScVal::Address(strkey_to_sc_address(c_address).unwrap()),
                stellar_xdr::ScVal::Address(strkey_to_sc_address(recipient).unwrap()),
                i128_to_scval(amount_stroops),
            ],
        )
        .await
        .expect("recording");
    sign_soroban_auth_entries(
        &unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        c_address,
        kp,
        55_000,
    )
    .expect("sign")
}

#[tokio::test]
async fn ten_concurrent_sponsored_submissions_poll_finality_concurrently() {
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

    let mut signed_xdrs = Vec::with_capacity(10);
    for _ in 0..10 {
        signed_xdrs.push(
            prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await,
        );
    }

    // Configure a 2-second mock RPC finality delay: serialized polling across 10 txs would take >= 20s.
    let finality_delay = Duration::from_secs(2);
    harness.stellar.set_finality_delay(finality_delay).await;

    let started = Instant::now();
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
    let elapsed = started.elapsed();

    for res in settled {
        let body = res.expect("join");
        assert_eq!(body["status"], "SUCCESS");
    }

    let serialized_lower_bound = finality_delay * 10;
    let speedup = serialized_lower_bound.as_secs_f64() / elapsed.as_secs_f64();
    assert!(
        elapsed < Duration::from_secs(5),
        "10 concurrent submissions with 2s finality delay took {elapsed:?} (expected < 5s)"
    );
    assert!(
        speedup > 3.0,
        "concurrent finality polling speedup was {speedup:.2}x (expected > 3.0x over {serialized_lower_bound:?} serialized baseline)"
    );

    let (seq_after, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(seq_after, seq_before + 10);
}

#[tokio::test]
async fn slow_poll_transaction_does_not_block_second_send_transaction() {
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
    let signed1 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;
    let signed2 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;

    harness.stellar.clear_send_tx_timestamps().await;
    harness
        .stellar
        .set_finality_delay(Duration::from_secs(2))
        .await;

    // Launch Tx 1 and wait until it has been accepted by `sendTransaction` and is polling `getTransaction`.
    let h1 = harness.clone();
    let tx1_handle = tokio::spawn(async move {
        let resp = h1
            .http
            .post(format!("{}/api/v1/tx/sponsor", h1.base_url))
            .json(&json!({ "signed_tx_xdr": signed1 }))
            .send()
            .await
            .expect("tx1");
        assert_eq!(resp.status(), 200);
        resp.json::<Value>().await.expect("tx1 json")
    });

    let wait_tx1 = tokio::time::timeout(Duration::from_secs(2), async {
        while harness.stellar.send_tx_count().await < 1 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(
        wait_tx1.is_ok(),
        "tx1 did not reach sendTransaction in time"
    );

    // Launch Tx 2 while Tx 1 is stuck in its 2-second poll_transaction loop.
    let h2 = harness.clone();
    let tx2_handle = tokio::spawn(async move {
        let resp = h2
            .http
            .post(format!("{}/api/v1/tx/sponsor", h2.base_url))
            .json(&json!({ "signed_tx_xdr": signed2 }))
            .send()
            .await
            .expect("tx2");
        assert_eq!(resp.status(), 200);
        resp.json::<Value>().await.expect("tx2 json")
    });

    // If `submit_mutex` were held across `poll_transaction`, Tx 2 could not reach `sendTransaction`
    // until after Tx 1's 2-second finality poll finished.
    let wait_tx2 = tokio::time::timeout(Duration::from_millis(1000), async {
        while harness.stellar.send_tx_count().await < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(
        wait_tx2.is_ok(),
        "tx2 was blocked from entering sendTransaction while tx1 was polling finality"
    );
    assert!(
        !tx1_handle.is_finished(),
        "tx2 should enter sendTransaction before tx1 finishes polling"
    );

    let (r1, r2) = tokio::join!(tx1_handle, tx2_handle);
    assert_eq!(r1.unwrap()["status"], "SUCCESS");
    assert_eq!(r2.unwrap()["status"], "SUCCESS");
}

#[tokio::test]
async fn tx_bad_seq_resynchronizes_sequence_cache_from_get_ledger_entries_and_retries() {
    let harness = spawn_test_server(|_| {}).await;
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

    // Submit Tx 1 normally to warm the relayer's local `last_accepted_seq` cache.
    let signed1 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;
    let resp1 = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": signed1 }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp1.status(), 200);

    let (seq_after_tx1, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();

    // Inject a `tx_bad_seq` response with +5 external sequence drift on the next sendTransaction.
    let signed2 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;
    let ledger_calls_before = harness.stellar.get_ledger_entries_calls().await;
    harness.stellar.inject_bad_seq_with_drift(5).await;

    let resp2 = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": signed2 }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp2.status(), 200);
    let body2: Value = resp2.json().await.unwrap();
    assert_eq!(body2["status"], "SUCCESS");

    let ledger_calls_after = harness.stellar.get_ledger_entries_calls().await;
    assert!(
        ledger_calls_after >= ledger_calls_before + 2,
        "expected getLedgerEntries to be called both initially and on tx_bad_seq resync (before={ledger_calls_before}, after={ledger_calls_after})"
    );

    let (seq_after_tx2, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        seq_after_tx2,
        seq_after_tx1 + 5 + 1,
        "relayer must resynchronize sequence from getLedgerEntries after tx_bad_seq drift"
    );
}

#[tokio::test]
async fn propose_contract_call_enforces_recorded_auth_and_daily_limits_with_single_locked_policy_load(
) {
    let harness = spawn_test_server(|_| {}).await;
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

    let router_contract = common::dummy_c_address(0x77);
    let recipient = common::dummy_g_address(0x78);

    // Issue scoped token with 10 XLM per-tx limit and 15 XLM daily limit.
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Single Load Contract Agent",
        "scopes": ["propose:contract_call"],
        "per_tx_limit_stroops": "100000000",
        "daily_limit_stroops": "150000000",
        "allowed_recipients": [],
        "allowed_contracts": [&router_contract, NATIVE_XLM_SAC_TESTNET],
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
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(tok_res["raw_token"].as_str().unwrap())
        .await
        .unwrap();

    let wallet_sc = strkey_to_sc_address(&c_address).unwrap();
    let other_sc = strkey_to_sc_address(&recipient).unwrap();
    let make_recorded_auth = |method: &str, transfer_stroops: i128| {
        vec![stellar_xdr::SorobanAuthorizationEntry {
            credentials: stellar_xdr::SorobanCredentials::AddressV2(
                stellar_xdr::SorobanAddressCredentials {
                    address: wallet_sc.clone(),
                    nonce: 777,
                    signature_expiration_ledger: 60_000,
                    signature: stellar_xdr::ScVal::Void,
                },
            ),
            root_invocation: stellar_xdr::SorobanAuthorizedInvocation {
                function: stellar_xdr::SorobanAuthorizedFunction::ContractFn(
                    stellar_xdr::InvokeContractArgs {
                        contract_address: strkey_to_sc_address(&router_contract).unwrap(),
                        function_name: stellar_xdr::ScSymbol(method.try_into().unwrap()),
                        args: vec![stellar_xdr::ScVal::Address(wallet_sc.clone())]
                            .try_into()
                            .unwrap(),
                    },
                ),
                sub_invocations: vec![stellar_xdr::SorobanAuthorizedInvocation {
                    function: stellar_xdr::SorobanAuthorizedFunction::ContractFn(
                        stellar_xdr::InvokeContractArgs {
                            contract_address: strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).unwrap(),
                            function_name: stellar_xdr::ScSymbol("transfer".try_into().unwrap()),
                            args: vec![
                                stellar_xdr::ScVal::Address(wallet_sc.clone()),
                                stellar_xdr::ScVal::Address(other_sc.clone()),
                                i128_to_scval(transfer_stroops),
                            ]
                            .try_into()
                            .unwrap(),
                        },
                    ),
                    sub_invocations: Vec::new().try_into().unwrap(),
                }]
                .try_into()
                .unwrap(),
            },
        }]
    };

    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "swap_80m",
            make_recorded_auth("swap_80m", 80_000_000),
        )
        .await;
    harness
        .stellar
        .set_custom_recorded_auth(
            &router_contract,
            "swap_70m",
            make_recorded_auth("swap_70m", 70_000_000),
        )
        .await;

    let make_input = |method: &str| ProposeContractCallInput {
        contract_id: router_contract.clone(),
        method: method.to_owned(),
        args: vec![turq_types::ContractCallArg {
            arg_type: "address".to_owned(),
            value: json!(c_address),
        }],
        estimated_value_stroops: StroopAmount::ZERO,
        reason: Some("recorded auth budget check".to_owned()),
    };

    // 1. First call: 80M recorded auth (with 0 estimated_value_stroops) succeeds and consumes 80M.
    // Expected policy loads: 0 preflight (in-memory) + 1 under wallet_lock = 1 total.
    let loads_before_1 = harness.state.db.policy_load_count();
    let prop1 = harness
        .state
        .propose_contract_call_action(&auth_tok, &make_input("swap_80m"))
        .await
        .expect("first 80M contract call should succeed");
    let loads_delta_1 = harness.state.db.policy_load_count() - loads_before_1;
    assert_eq!(
        loads_delta_1, 1,
        "expected 1 locked policy load for propose_contract_call_action, got {loads_delta_1}"
    );
    let rec1 = harness
        .state
        .db
        .get_approval(&prop1.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec1.amount_stroops, StroopAmount(80_000_000));

    // 2. Second call: another 80M recorded auth would total 160M > 150M daily limit -> rejected.
    let loads_before_2 = harness.state.db.policy_load_count();
    let err2 = harness
        .state
        .propose_contract_call_action(&auth_tok, &make_input("swap_80m"))
        .await
        .expect_err("second 80M contract call must exceed 150M daily limit");
    assert_eq!(err2.0, McpErrorCode::PolicyLimitExceeded);
    let loads_delta_2 = harness.state.db.policy_load_count() - loads_before_2;
    assert_eq!(
        loads_delta_2, 1,
        "expected 1 locked policy load for rejected propose_contract_call_action, got {loads_delta_2}"
    );

    // 3. Third call: 70M recorded auth brings rolling 24h total to exact 150M daily limit -> succeeds.
    let loads_before_3 = harness.state.db.policy_load_count();
    let prop3 = harness
        .state
        .propose_contract_call_action(&auth_tok, &make_input("swap_70m"))
        .await
        .expect("70M contract call reaching exact 150M daily limit should succeed");
    let loads_delta_3 = harness.state.db.policy_load_count() - loads_before_3;
    assert_eq!(
        loads_delta_3, 1,
        "expected 1 locked policy load for propose_contract_call_action, got {loads_delta_3}"
    );
    let rec3 = harness
        .state
        .db
        .get_approval(&prop3.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec3.amount_stroops, StroopAmount(70_000_000));
}

#[tokio::test]
async fn propose_transfer_enforces_daily_limits_with_single_locked_policy_load() {
    let harness = spawn_test_server(|_| {}).await;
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

    let recipient = common::dummy_g_address(0x79);

    // Issue scoped token with 10 XLM per-tx limit and 15 XLM daily limit.
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Single Load Transfer Agent",
        "scopes": ["propose:transfer"],
        "per_tx_limit_stroops": "100000000",
        "daily_limit_stroops": "150000000",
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
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(tok_res["raw_token"].as_str().unwrap())
        .await
        .unwrap();

    let make_input = |amount_stroops: i128| ProposeTransferInput {
        recipient: recipient.clone(),
        asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
        amount_stroops: StroopAmount(amount_stroops),
        memo: Some("single locked policy load check".to_owned()),
    };

    // 1. First transfer: 80M stroops succeeds and consumes 80M of the 150M daily limit.
    // Expected policy loads: 0 preflight (in-memory) + 1 under wallet_lock = 1 total.
    let loads_before_1 = harness.state.db.policy_load_count();
    let prop1 = harness
        .state
        .propose_transfer_action(&auth_tok, &make_input(80_000_000))
        .await
        .expect("first 80M transfer should succeed");
    let loads_delta_1 = harness.state.db.policy_load_count() - loads_before_1;
    assert_eq!(
        loads_delta_1, 1,
        "expected 1 locked policy load for propose_transfer_action, got {loads_delta_1}"
    );
    let rec1 = harness
        .state
        .db
        .get_approval(&prop1.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec1.amount_stroops, StroopAmount(80_000_000));

    // 2. Second transfer: another 80M stroops would total 160M > 150M daily limit -> rejected.
    let loads_before_2 = harness.state.db.policy_load_count();
    let err2 = harness
        .state
        .propose_transfer_action(&auth_tok, &make_input(80_000_000))
        .await
        .expect_err("second 80M transfer must exceed 150M daily limit");
    assert_eq!(err2.0, McpErrorCode::PolicyLimitExceeded);
    let loads_delta_2 = harness.state.db.policy_load_count() - loads_before_2;
    assert_eq!(
        loads_delta_2, 1,
        "expected 1 locked policy load for rejected propose_transfer_action, got {loads_delta_2}"
    );

    // 3. Third transfer: 70M stroops brings rolling 24h total to exact 150M daily limit -> succeeds.
    let loads_before_3 = harness.state.db.policy_load_count();
    let prop3 = harness
        .state
        .propose_transfer_action(&auth_tok, &make_input(70_000_000))
        .await
        .expect("70M transfer reaching exact 150M daily limit should succeed");
    let loads_delta_3 = harness.state.db.policy_load_count() - loads_before_3;
    assert_eq!(
        loads_delta_3, 1,
        "expected 1 locked policy load for boundary propose_transfer_action, got {loads_delta_3}"
    );
    let rec3 = harness
        .state
        .db
        .get_approval(&prop3.approval_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rec3.amount_stroops, StroopAmount(70_000_000));
}

#[tokio::test]
async fn try_again_later_backoff_does_not_block_second_send_transaction() {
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
    let signed1 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;
    let signed2 =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;

    let (seq_before, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();

    harness.stellar.clear_send_tx_timestamps().await;
    let try_again_started = Arc::new(tokio::sync::Notify::new());
    harness
        .stellar
        .inject_try_again_later_for_first_tx(3, Some(try_again_started.clone()))
        .await;

    // Launch Tx 1, which will hit TRY_AGAIN_LATER on its first 3 attempts (400ms + 800ms + 1200ms).
    let h1 = harness.clone();
    let tx1_handle = tokio::spawn(async move {
        let resp = h1
            .http
            .post(format!("{}/api/v1/tx/sponsor", h1.base_url))
            .json(&json!({ "signed_tx_xdr": signed1 }))
            .send()
            .await
            .expect("tx1");
        assert_eq!(resp.status(), 200);
        resp.json::<Value>().await.expect("tx1 json")
    });

    tokio::time::timeout(Duration::from_secs(2), try_again_started.notified())
        .await
        .expect("tx1 did not hit TRY_AGAIN_LATER in time");

    // Immediately launch Tx 2 while Tx 1 is backing off after TRY_AGAIN_LATER.
    let tx2_started = tokio::time::Instant::now();
    let h2 = harness.clone();
    let tx2_handle = tokio::spawn(async move {
        let resp = h2
            .http
            .post(format!("{}/api/v1/tx/sponsor", h2.base_url))
            .json(&json!({ "signed_tx_xdr": signed2 }))
            .send()
            .await
            .expect("tx2");
        assert_eq!(resp.status(), 200);
        resp.json::<Value>().await.expect("tx2 json")
    });

    // If `send_transaction` sleeps inside `submit_mutex`, Tx 2 cannot reach `sendTransaction`
    // until Tx 1 finishes its 400ms + 800ms + 1200ms = 2.4s backoff loop.
    let wait_tx2 = tokio::time::timeout(Duration::from_millis(300), async {
        while harness.stellar.send_tx_count().await < 1 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    let tx2_reached_send_elapsed = tx2_started.elapsed();
    eprintln!(
        "[benchmark] tx2 reached sendTransaction in {:?} while tx1 was backing off on TRY_AGAIN_LATER",
        tx2_reached_send_elapsed
    );

    assert!(
        wait_tx2.is_ok(),
        "tx2 was blocked from reaching sendTransaction while tx1 backed off on TRY_AGAIN_LATER (elapsed={tx2_reached_send_elapsed:?})"
    );
    assert!(
        !tx1_handle.is_finished(),
        "tx2 should reach sendTransaction before tx1 finishes its TRY_AGAIN_LATER backoff"
    );

    let r2 = tx2_handle.await.expect("tx2 join");
    let tx2_total_elapsed = tx2_started.elapsed();
    eprintln!(
        "[benchmark] tx2 settled in {:?} (tx1_finished={})",
        tx2_total_elapsed,
        tx1_handle.is_finished()
    );
    assert_eq!(r2["status"], "SUCCESS");

    let r1 = tx1_handle.await.expect("tx1 join");
    assert_eq!(r1["status"], "SUCCESS");

    let (seq_after, _) = harness
        .state
        .rpc
        .get_account_seq_and_balance(harness.state.relayer.g_address())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        seq_after,
        seq_before + 2,
        "both concurrent transactions must settle with distinct sequential relayer sequence numbers"
    );
}

#[tokio::test]
async fn send_transaction_returns_try_again_later_in_single_rpc_call_without_sleeping() {
    let harness = spawn_test_server(|_| {}).await;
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
    let signed =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;

    let calls_before = harness.stellar.send_tx_rpc_calls().await;
    harness
        .stellar
        .inject_try_again_later_for_first_tx(5, None)
        .await;

    let started = tokio::time::Instant::now();
    let res = harness
        .state
        .rpc
        .send_transaction(&signed)
        .await
        .expect("single-attempt send_transaction should return SendTransactionResult");
    let elapsed = started.elapsed();
    let calls_after = harness.stellar.send_tx_rpc_calls().await;

    assert_eq!(res.status, "TRY_AGAIN_LATER");
    assert_eq!(
        calls_after - calls_before,
        1,
        "StellarRpcClient::send_transaction must issue exactly one sendTransaction RPC call"
    );
    assert!(
        elapsed < Duration::from_millis(250),
        "StellarRpcClient::send_transaction must return immediately without sleeping (took {elapsed:?})"
    );
}

#[tokio::test]
async fn try_again_later_exhaustion_is_bounded_to_four_attempts() {
    let harness = spawn_test_server(|_| {}).await;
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
    let signed =
        prepare_signed_transfer_xdr(&harness, &kp, &c_address, recipient, 10_000_000).await;

    let calls_before = harness.stellar.send_tx_rpc_calls().await;
    harness
        .stellar
        .inject_try_again_later_for_first_tx(10, None)
        .await;

    let resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": signed }))
        .send()
        .await
        .expect("sponsor request");
    assert_eq!(resp.status(), 502);
    let body: Value = resp.json().await.expect("error json");
    assert!(
        body["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("TRY_AGAIN_LATER"),
        "expected TRY_AGAIN_LATER in error message, got {body}"
    );

    let calls_after = harness.stellar.send_tx_rpc_calls().await;
    assert_eq!(
        calls_after - calls_before,
        4,
        "relayer must cap TRY_AGAIN_LATER retries at 4 total attempts (not nested 4x4)"
    );
}
