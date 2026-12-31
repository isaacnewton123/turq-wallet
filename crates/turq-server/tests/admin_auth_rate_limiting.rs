//! Integration tests verifying pre-authentication per-IP and global rate limiting across all 10
//! admin routes, `POST /api/v1/tx/sponsor`, and `POST /api/v1/approvals/{target}/submit`,
//! confirming zero outbound Soroban RPC `getLedgerEntries` calls on HTTP 429 responses,
//! independent preservation of post-auth `check_sponsor` budgets, and fail-closed proxy header
//! handling.

mod common;

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use chrono::{TimeDelta, Utc};
use reqwest::StatusCode;
use serde_json::{json, Value};
use stellar_xdr::ScVal;
use turq_crypto::{TurqKeypair, ML_DSA_65_SIG_LEN};
use turq_server::{
    db::{format_rfc3339, NewPairingSessionParams},
    test_fixtures::{contract_invocation, sc_addr, AuthEntryBuilder},
    tx_builder::{
        build_invoke_contract_envelope_b64, i128_to_scval, sign_soroban_auth_entries,
        strkey_to_sc_address,
    },
};
use turq_types::{StroopAmount, TokenScope, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE};

use common::{
    db_fixtures::{seed_token, ApprovalRowSeed, TokenSeed},
    dummy_c_address, dummy_g_address, generate_test_keypair, spawn_test_server, MockSmartAccount,
    TestHarness,
};

async fn register_mock_smart_account(harness: &TestHarness, c_address: &str, kp: &TurqKeypair) {
    let pk_bytes = *kp.public_key_bytes();
    let pk_hex = hex::encode(pk_bytes);
    harness
        .state
        .db
        .upsert_wallet(c_address, &pk_hex)
        .await
        .expect("upsert wallet");
    let mut ledger = harness.stellar.ledger.lock().await;
    ledger.deployed_contracts.insert(c_address.to_owned());
    ledger.smart_accounts.insert(
        c_address.to_owned(),
        MockSmartAccount {
            owner_pk: pk_bytes,
            is_frozen: false,
            max_per_tx: None,
        },
    );
}

fn build_dummy_signed_transfer_xdr(
    relayer_g: &str,
    c_address: &str,
    recipient_g: &str,
    nonce: i64,
) -> String {
    let dummy_sig = vec![0u8; ML_DSA_65_SIG_LEN];
    let auth_entry = AuthEntryBuilder::address_v2(
        c_address,
        contract_invocation(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                sc_addr(c_address),
                sc_addr(recipient_g),
                i128_to_scval(10_000_000),
            ],
            vec![],
        ),
    )
    .with_nonce(nonce)
    .with_expiration_ledger(60_000)
    .with_signature(ScVal::Bytes(stellar_xdr::ScBytes(
        dummy_sig.try_into().expect("dummy sig bytes"),
    )))
    .build();

    build_invoke_contract_envelope_b64(
        relayer_g,
        10,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(c_address).expect("c_address")),
            ScVal::Address(strkey_to_sc_address(recipient_g).expect("recipient_g")),
            i128_to_scval(10_000_000),
        ],
        vec![auth_entry],
        100,
    )
    .expect("build dummy signed transfer xdr")
}

fn build_valid_signed_transfer_xdr(
    relayer_g: &str,
    c_address: &str,
    recipient_g: &str,
    kp: &TurqKeypair,
    nonce: i64,
) -> String {
    let unsigned_xdr = build_invoke_contract_envelope_b64(
        relayer_g,
        10,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(c_address).expect("c_address")),
            ScVal::Address(strkey_to_sc_address(recipient_g).expect("recipient_g")),
            i128_to_scval(10_000_000),
        ],
        vec![AuthEntryBuilder::address_v2(
            c_address,
            contract_invocation(
                NATIVE_XLM_SAC_TESTNET,
                "transfer",
                vec![
                    sc_addr(c_address),
                    sc_addr(recipient_g),
                    i128_to_scval(10_000_000),
                ],
                vec![],
            ),
        )
        .with_nonce(nonce)
        .with_expiration_ledger(60_000)
        .build()],
        100,
    )
    .expect("build unsigned transfer xdr");

    sign_soroban_auth_entries(
        &unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        c_address,
        kp,
        60_000,
    )
    .expect("sign soroban auth entries")
}

fn dummy_admin_headers(c_address: &str, nonce: &str) -> Vec<(&'static str, String)> {
    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs()
        .to_string();
    let dummy_sig_b64 = base64::engine::general_purpose::STANDARD.encode([0u8; ML_DSA_65_SIG_LEN]);
    vec![
        ("x-turq-address", c_address.to_owned()),
        ("x-turq-timestamp", now_ts),
        ("x-turq-nonce", nonce.to_owned()),
        ("x-turq-signature", dummy_sig_b64),
    ]
}

async fn seed_pending_approval(
    harness: &TestHarness,
    c_address: &str,
    token_id: &str,
    approval_id: &str,
    unsigned_xdr: &str,
) {
    seed_token(&harness.state.db, &TokenSeed::new(c_address, token_id)).await;
    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let expires_at = format_rfc3339(now + TimeDelta::minutes(10));
    let row = ApprovalRowSeed {
        approval_id,
        c_address,
        token_id,
        unsigned_xdr,
        created_at: &created_at,
        expires_at: &expires_at,
        ..ApprovalRowSeed::default()
    };
    sqlx::query(
        "INSERT INTO approval_requests (
            approval_id, c_address, token_id, kind, status, asset_or_contract, method,
            recipient, amount_stroops, args_json, unsigned_xdr, risk_flags_json, summary,
            tx_hash, error_message, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(row.approval_id)
    .bind(row.c_address)
    .bind(row.token_id)
    .bind(row.kind)
    .bind(row.status)
    .bind(row.asset_or_contract)
    .bind(row.method)
    .bind(row.recipient)
    .bind(row.amount_stroops)
    .bind(row.args_json)
    .bind(row.unsigned_xdr)
    .bind(row.risk_flags_json)
    .bind(row.summary)
    .bind(row.tx_hash)
    .bind(row.error_message)
    .bind(row.expires_at)
    .bind(row.created_at)
    .bind(row.updated_at.unwrap_or(row.created_at))
    .execute(harness.state.db.pool())
    .await
    .expect("insert approval");
}

#[tokio::test]
async fn all_twelve_admin_and_sponsor_routes_enforce_pre_auth_per_ip_and_global_limits_with_zero_rpc_calls(
) {
    let harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
        cfg.admin_auth_ip_hourly_limit = 1;
        cfg.admin_auth_global_hourly_limit = 12;
    })
    .await;

    let kp = generate_test_keypair();
    let c_addr = dummy_c_address(0x51);
    let recipient_g = dummy_g_address(0x52);
    register_mock_smart_account(&harness, &c_addr, &kp).await;

    let relayer_g = harness.state.relayer.g_address().to_owned();
    let dummy_signed_xdr = build_dummy_signed_transfer_xdr(&relayer_g, &c_addr, &recipient_g, 1);

    let approval_id = "apr_rate_limit_all_12";
    seed_pending_approval(
        &harness,
        &c_addr,
        "tok_rate_limit_all_12",
        approval_id,
        &dummy_signed_xdr,
    )
    .await;

    let pairing = harness
        .state
        .db
        .create_pairing_session(
            NewPairingSessionParams {
                user_code: "TRQ-RL12".to_owned(),
                client_name: "RateLimit Test Client".to_owned(),
                client_type: Some("cli".to_owned()),
                requested_scopes: vec![TokenScope::ReadBalances],
                requested_per_tx_limit_stroops: StroopAmount(100_000_000),
                requested_daily_limit_stroops: StroopAmount(500_000_000),
                requested_ttl_seconds: 3_600,
                pairing_ttl_seconds: 600,
            },
            "poll_secret_hash_rl12",
        )
        .await
        .expect("seed pairing session");
    let pairing_id = pairing.pairing_id;

    let create_token_body = json!({
        "label": "Agent",
        "c_address": c_addr,
        "scopes": ["read:balances"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "50000000",
        "ttl_seconds": 3600
    });
    let approve_pairing_body = json!({
        "label": "Paired Agent",
        "c_address": c_addr,
        "scopes": ["read:balances"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "50000000",
        "ttl_seconds": 3600
    });

    // (ip, method, url, body, needs_admin_headers)
    let routes: Vec<(&str, reqwest::Method, String, Option<Value>, bool)> = vec![
        (
            "203.0.113.1",
            reqwest::Method::POST,
            format!("{}/api/v1/tx/sponsor", harness.base_url),
            Some(json!({ "signed_tx_xdr": dummy_signed_xdr })),
            false,
        ),
        (
            "203.0.113.2",
            reqwest::Method::POST,
            format!("{}/api/v1/tokens", harness.base_url),
            Some(create_token_body),
            true,
        ),
        (
            "203.0.113.3",
            reqwest::Method::GET,
            format!("{}/api/v1/tokens/{c_addr}", harness.base_url),
            None,
            true,
        ),
        (
            "203.0.113.4",
            reqwest::Method::DELETE,
            format!("{}/api/v1/tokens/tok_rate_limit_all_12", harness.base_url),
            None,
            true,
        ),
        (
            "203.0.113.5",
            reqwest::Method::GET,
            format!("{}/api/v1/approvals/{c_addr}", harness.base_url),
            None,
            true,
        ),
        (
            "203.0.113.6",
            reqwest::Method::GET,
            format!("{}/api/v1/approvals/{c_addr}/stream", harness.base_url),
            None,
            true,
        ),
        (
            "203.0.113.7",
            reqwest::Method::GET,
            format!("{}/api/v1/approvals/item/{approval_id}", harness.base_url),
            None,
            true,
        ),
        (
            "203.0.113.8",
            reqwest::Method::POST,
            format!("{}/api/v1/approvals/{approval_id}/submit", harness.base_url),
            Some(json!({ "signed_tx_xdr": dummy_signed_xdr })),
            false,
        ),
        (
            "203.0.113.9",
            reqwest::Method::POST,
            format!("{}/api/v1/approvals/{approval_id}/reject", harness.base_url),
            Some(json!({ "reason": "test" })),
            true,
        ),
        (
            "203.0.113.10",
            reqwest::Method::POST,
            format!("{}/api/v1/wallets/{c_addr}/freeze", harness.base_url),
            Some(json!({ "is_frozen": true })),
            true,
        ),
        (
            "203.0.113.11",
            reqwest::Method::POST,
            format!("{}/api/v1/pairing/{pairing_id}/approve", harness.base_url),
            Some(approve_pairing_body),
            true,
        ),
        (
            "203.0.113.12",
            reqwest::Method::POST,
            format!("{}/api/v1/pairing/{pairing_id}/reject", harness.base_url),
            Some(json!({ "reason": "test" })),
            true,
        ),
    ];

    for (idx, (ip, method, url, body, use_admin_headers)) in routes.iter().enumerate() {
        // 1st request from this IP is within admin_auth_ip_hourly_limit (1) -> reaches
        // resolve_active_wallet_pk and fails signature verification with 401 (NOT 429).
        let rpc_before_1 = harness.stellar.get_ledger_entries_calls().await;
        let mut req1 = harness
            .http
            .request(method.clone(), url)
            .header("x-forwarded-for", *ip);
        if *use_admin_headers {
            for (k, v) in dummy_admin_headers(&c_addr, &format!("nonce1_{idx:04}")) {
                req1 = req1.header(k, v);
            }
        }
        if let Some(payload) = body {
            req1 = req1.json(payload);
        }
        let resp1 = req1.send().await.expect("first request");
        assert_eq!(
            resp1.status(),
            StatusCode::UNAUTHORIZED,
            "first dummy-signature request to {url} from {ip} must reach auth check and return 401"
        );
        assert_eq!(
            harness.stellar.get_ledger_entries_calls().await - rpc_before_1,
            1,
            "first request to {url} must have reached resolve_active_wallet_pk"
        );

        // 2nd request from the same IP MUST return 429 with Retry-After and ZERO getLedgerEntries calls.
        let rpc_before_2 = harness.stellar.get_ledger_entries_calls().await;
        let mut req2 = harness
            .http
            .request(method.clone(), url)
            .header("x-forwarded-for", *ip);
        if *use_admin_headers {
            for (k, v) in dummy_admin_headers(&c_addr, &format!("nonce2_{idx:04}")) {
                req2 = req2.header(k, v);
            }
        }
        if let Some(payload) = body {
            req2 = req2.json(payload);
        }
        let resp2 = req2.send().await.expect("second request");
        assert_eq!(
            resp2.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "second request to {url} from {ip} must return 429"
        );
        assert!(
            resp2.headers().contains_key("retry-after"),
            "429 response for {url} must include Retry-After header"
        );
        let err_json: Value = resp2.json().await.expect("429 json");
        assert_eq!(err_json["error"]["code"], "RATE_LIMITED");
        assert_eq!(
            harness.stellar.get_ledger_entries_calls().await,
            rpc_before_2,
            "rate-limited request to {url} must trigger zero outbound getLedgerEntries calls"
        );
    }

    // Global cap (12) is now exhausted across the 12 IPs; a fresh 13th IP must get 429 with
    // Retry-After and zero outbound getLedgerEntries calls.
    let rpc_before_global = harness.stellar.get_ledger_entries_calls().await;
    let mut global_req = harness
        .http
        .get(format!("{}/api/v1/tokens/{c_addr}", harness.base_url))
        .header("x-forwarded-for", "203.0.113.99");
    for (k, v) in dummy_admin_headers(&c_addr, "nonce_global_99") {
        global_req = global_req.header(k, v);
    }
    let global_resp = global_req.send().await.expect("global limited request");
    assert_eq!(global_resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(global_resp.headers().contains_key("retry-after"));
    let global_err: Value = global_resp.json().await.expect("global 429 json");
    assert_eq!(global_err["error"]["code"], "RATE_LIMITED");
    assert_eq!(
        harness.stellar.get_ledger_entries_calls().await,
        rpc_before_global,
        "globally rate-limited request must trigger zero outbound getLedgerEntries calls"
    );
}

#[tokio::test]
async fn dummy_signature_flood_on_tokens_sponsor_and_approval_submit_is_bounded_by_per_ip_limit() {
    const PER_IP_LIMIT: usize = 5;
    const FLOOD_REQUESTS: usize = 12;

    let harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
        cfg.admin_auth_ip_hourly_limit = PER_IP_LIMIT;
        cfg.admin_auth_global_hourly_limit = 100;
    })
    .await;

    let kp = generate_test_keypair();
    let c_addr = dummy_c_address(0x61);
    let recipient_g = dummy_g_address(0x62);
    register_mock_smart_account(&harness, &c_addr, &kp).await;

    let relayer_g = harness.state.relayer.g_address().to_owned();
    let dummy_signed_xdr = build_dummy_signed_transfer_xdr(&relayer_g, &c_addr, &recipient_g, 7);
    let approval_id = "apr_flood_test";
    seed_pending_approval(
        &harness,
        &c_addr,
        "tok_flood_test",
        approval_id,
        &dummy_signed_xdr,
    )
    .await;

    // 1. Flood GET /api/v1/tokens/{target} from IP 1.
    let rpc_start = harness.stellar.get_ledger_entries_calls().await;
    let mut count_401 = 0usize;
    let mut count_429 = 0usize;
    for i in 0..FLOOD_REQUESTS {
        let mut req = harness
            .http
            .get(format!("{}/api/v1/tokens/{c_addr}", harness.base_url))
            .header("x-forwarded-for", "198.51.100.11");
        for (k, v) in dummy_admin_headers(&c_addr, &format!("floodtok{i:05}")) {
            req = req.header(k, v);
        }
        let resp = req.send().await.expect("flood tokens");
        match resp.status() {
            StatusCode::UNAUTHORIZED => count_401 += 1,
            StatusCode::TOO_MANY_REQUESTS => {
                assert!(resp.headers().contains_key("retry-after"));
                count_429 += 1;
            }
            other => panic!("unexpected status {other} on tokens flood"),
        }
    }
    assert_eq!(count_401, PER_IP_LIMIT);
    assert_eq!(count_429, FLOOD_REQUESTS - PER_IP_LIMIT);
    assert_eq!(
        harness.stellar.get_ledger_entries_calls().await - rpc_start,
        PER_IP_LIMIT
    );

    // 2. Flood POST /api/v1/tx/sponsor from IP 2.
    let rpc_start = harness.stellar.get_ledger_entries_calls().await;
    let mut count_401 = 0usize;
    let mut count_429 = 0usize;
    for _ in 0..FLOOD_REQUESTS {
        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("x-forwarded-for", "198.51.100.12")
            .json(&json!({ "signed_tx_xdr": dummy_signed_xdr }))
            .send()
            .await
            .expect("flood sponsor");
        match resp.status() {
            StatusCode::UNAUTHORIZED => count_401 += 1,
            StatusCode::TOO_MANY_REQUESTS => {
                assert!(resp.headers().contains_key("retry-after"));
                count_429 += 1;
            }
            other => panic!("unexpected status {other} on sponsor flood"),
        }
    }
    assert_eq!(count_401, PER_IP_LIMIT);
    assert_eq!(count_429, FLOOD_REQUESTS - PER_IP_LIMIT);
    assert_eq!(
        harness.stellar.get_ledger_entries_calls().await - rpc_start,
        PER_IP_LIMIT
    );

    // 3. Flood POST /api/v1/approvals/{target}/submit from IP 3.
    let rpc_start = harness.stellar.get_ledger_entries_calls().await;
    let mut count_401 = 0usize;
    let mut count_429 = 0usize;
    for _ in 0..FLOOD_REQUESTS {
        let resp = harness
            .http
            .post(format!(
                "{}/api/v1/approvals/{approval_id}/submit",
                harness.base_url
            ))
            .header("x-forwarded-for", "198.51.100.13")
            .json(&json!({ "signed_tx_xdr": dummy_signed_xdr }))
            .send()
            .await
            .expect("flood submit approval");
        match resp.status() {
            StatusCode::UNAUTHORIZED => count_401 += 1,
            StatusCode::TOO_MANY_REQUESTS => {
                assert!(resp.headers().contains_key("retry-after"));
                count_429 += 1;
            }
            other => panic!("unexpected status {other} on submit approval flood"),
        }
    }
    assert_eq!(count_401, PER_IP_LIMIT);
    assert_eq!(count_429, FLOOD_REQUESTS - PER_IP_LIMIT);
    assert_eq!(
        harness.stellar.get_ledger_entries_calls().await - rpc_start,
        PER_IP_LIMIT
    );
}

#[tokio::test]
async fn failed_unauthenticated_sponsor_attempts_do_not_consume_post_auth_sponsor_budget() {
    let harness = spawn_test_server(|cfg| {
        cfg.admin_auth_ip_hourly_limit = 5;
        cfg.admin_auth_global_hourly_limit = 50;
        cfg.sponsor_ip_hourly_limit = 1;
        cfg.sponsor_wallet_hourly_limit = 1;
        cfg.sponsor_global_hourly_limit = 10;
    })
    .await;

    let kp = generate_test_keypair();
    let c_addr = dummy_c_address(0x71);
    let recipient_g = dummy_g_address(0x72);
    register_mock_smart_account(&harness, &c_addr, &kp).await;
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_addr, 500_000_000)
        .await;

    let relayer_g = harness.state.relayer.g_address().to_owned();
    let dummy_signed_xdr = build_dummy_signed_transfer_xdr(&relayer_g, &c_addr, &recipient_g, 11);

    // 3 invalid-signature sponsor attempts fail with 401 (consuming 3/5 admin_auth slots, 0/1 sponsor slots).
    for _ in 0..3 {
        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .json(&json!({ "signed_tx_xdr": dummy_signed_xdr }))
            .send()
            .await
            .expect("invalid sponsor");
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    // 1st valid ML-DSA-65 signed sponsor tx succeeds (4/5 admin_auth, 1/1 sponsor).
    let valid_xdr_1 = build_valid_signed_transfer_xdr(&relayer_g, &c_addr, &recipient_g, &kp, 12);
    let ok_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": valid_xdr_1 }))
        .send()
        .await
        .expect("valid sponsor 1");
    assert_eq!(
        ok_resp.status(),
        StatusCode::OK,
        "failed unauthenticated sponsor attempts must not consume post-auth sponsor quota"
    );

    // 2nd valid ML-DSA-65 signed sponsor tx is within admin_auth (5/5) but hits post-auth check_sponsor (1/1).
    let valid_xdr_2 = build_valid_signed_transfer_xdr(&relayer_g, &c_addr, &recipient_g, &kp, 13);
    let sponsor_limited = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": valid_xdr_2 }))
        .send()
        .await
        .expect("valid sponsor 2");
    assert_eq!(sponsor_limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(sponsor_limited.headers().contains_key("retry-after"));
    let body: Value = sponsor_limited.json().await.expect("sponsor 429 json");
    assert_eq!(body["error"]["code"], "RATE_LIMITED");
    assert!(
        body["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("transaction sponsorship rate limit exceeded"),
        "expected post-auth sponsor rate limit message, got: {body}"
    );
}

#[tokio::test]
async fn spoofed_proxy_headers_cannot_bypass_pre_auth_per_ip_rate_limit() {
    let harness = spawn_test_server(|cfg| {
        // Proxy headers are untrusted by default.
        cfg.trust_proxy_headers = false;
        cfg.admin_auth_ip_hourly_limit = 2;
        cfg.admin_auth_global_hourly_limit = 100;
    })
    .await;

    let kp = generate_test_keypair();
    let c_addr = dummy_c_address(0x81);
    register_mock_smart_account(&harness, &c_addr, &kp).await;

    for i in 0..2 {
        let mut req = harness
            .http
            .get(format!("{}/api/v1/tokens/{c_addr}", harness.base_url))
            .header("x-forwarded-for", format!("198.51.100.{}", i + 1))
            .header("cf-connecting-ip", format!("203.0.113.{}", i + 1));
        for (k, v) in dummy_admin_headers(&c_addr, &format!("spoofok_{i:04}")) {
            req = req.header(k, v);
        }
        let resp = req.send().await.expect("spoofed within limit");
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    let rpc_before = harness.stellar.get_ledger_entries_calls().await;
    let mut req3 = harness
        .http
        .get(format!("{}/api/v1/tokens/{c_addr}", harness.base_url))
        .header("x-forwarded-for", "198.51.100.99")
        .header("cf-connecting-ip", "203.0.113.99");
    for (k, v) in dummy_admin_headers(&c_addr, "spoofblocked") {
        req3 = req3.header(k, v);
    }
    let resp3 = req3.send().await.expect("spoofed over limit");
    assert_eq!(resp3.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(resp3.headers().contains_key("retry-after"));
    assert_eq!(
        harness.stellar.get_ledger_entries_calls().await,
        rpc_before,
        "spoofed proxy headers must not bypass per-IP rate limit or trigger RPC calls"
    );
}
