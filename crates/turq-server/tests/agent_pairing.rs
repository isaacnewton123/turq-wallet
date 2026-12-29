//! Integration and security tests for browser-based AI assistant pairing sessions.

mod common;

use reqwest::StatusCode;
use serde_json::{json, Value};

use common::{apply_headers, generate_test_keypair, sign_admin_headers, spawn_test_server};

#[tokio::test]
async fn pairing_lifecycle_single_use_claim_no_disk_secret_and_mcp_access() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_resp: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("deploy json");
    let c_address = deploy_resp["c_address"]
        .as_str()
        .expect("c_address")
        .to_owned();

    // 1. Agent starts a pairing session.
    let start_res = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .json(&json!({
            "client_name": "Claude Code",
            "client_type": "claude-code",
            "requested_per_tx_limit_stroops": "250000000",
            "requested_daily_limit_stroops": "1000000000",
            "requested_ttl_seconds": 86400
        }))
        .send()
        .await
        .expect("start pairing");
    assert_eq!(start_res.status(), StatusCode::OK);
    let start_json: Value = start_res.json().await.expect("start json");
    let pairing_id = start_json["pairing_id"]
        .as_str()
        .expect("pairing_id")
        .to_owned();
    let user_code = start_json["user_code"]
        .as_str()
        .expect("user_code")
        .to_owned();
    let poll_secret = start_json["poll_secret"]
        .as_str()
        .expect("poll_secret")
        .to_owned();
    assert!(pairing_id.starts_with("pair_"));
    assert!(user_code.starts_with("TRQ-"));
    assert_eq!(poll_secret.len(), 64);
    assert_eq!(
        start_json["verification_url"]
            .as_str()
            .expect("verification_url"),
        format!("http://localhost:3000/pair/{pairing_id}?code={user_code}")
    );

    // 2. Public GET returns safe metadata and NEVER leaks poll_secret or raw_token.
    let get_resp = harness
        .http
        .get(format!("{}/api/v1/pairing/{pairing_id}", harness.base_url))
        .send()
        .await
        .expect("get pairing");
    assert_eq!(get_resp.status(), StatusCode::OK);
    let get_text = get_resp.text().await.expect("get text");
    assert!(!get_text.contains(&poll_secret));
    let get_json: Value = serde_json::from_str(&get_text).expect("get json");
    assert_eq!(get_json["status"], "PENDING");
    assert_eq!(get_json["client_name"], "Claude Code");

    // 3. Initial poll returns PENDING; wrong poll_secret is rejected with 401.
    let bad_poll = harness
        .http
        .post(format!(
            "{}/api/v1/pairing/{pairing_id}/poll",
            harness.base_url
        ))
        .json(&json!({ "poll_secret": "0".repeat(64) }))
        .send()
        .await
        .expect("bad poll");
    assert_eq!(bad_poll.status(), StatusCode::UNAUTHORIZED);

    let pending_poll: Value = harness
        .http
        .post(format!(
            "{}/api/v1/pairing/{pairing_id}/poll",
            harness.base_url
        ))
        .json(&json!({ "poll_secret": &poll_secret }))
        .send()
        .await
        .expect("pending poll")
        .json()
        .await
        .expect("pending poll json");
    assert_eq!(pending_poll["status"], "PENDING");
    assert!(pending_poll["raw_token"].is_null());

    // 4. Approving without valid ML-DSA-65 admin proof fails 401.
    let approve_path = format!("/api/v1/pairing/{pairing_id}/approve");
    let approve_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Claude Code CLI",
        "scopes": ["read:balances", "read:policy", "propose:transfer"],
        "per_tx_limit_stroops": "200000000",
        "daily_limit_stroops": "800000000",
        "ttl_seconds": 86400
    }))
    .expect("approve json");

    let unauth_approve = harness
        .http
        .post(format!("{}{approve_path}", harness.base_url))
        .header("content-type", "application/json")
        .body(approve_body.clone())
        .send()
        .await
        .expect("unauth approve");
    assert_eq!(unauth_approve.status(), StatusCode::UNAUTHORIZED);

    // 5. Approve with valid ML-DSA-65 admin proof succeeds.
    let hdrs = sign_admin_headers(&kp, &c_address, "POST", &approve_path, &approve_body);
    let approve_res = apply_headers(
        harness
            .http
            .post(format!("{}{approve_path}", harness.base_url))
            .header("content-type", "application/json")
            .body(approve_body),
        hdrs,
    )
    .send()
    .await
    .expect("approve pairing");
    assert_eq!(approve_res.status(), StatusCode::OK);
    let approve_json: Value = approve_res.json().await.expect("approve json");
    assert_eq!(approve_json["pairing"]["status"], "APPROVED");
    assert!(approve_json["token"]["token_id"]
        .as_str()
        .expect("token_id")
        .starts_with("tok_"));

    // 6. Agent polls once -> receives raw_token and mcp_url exactly once.
    let claim1_res = harness
        .http
        .post(format!(
            "{}/api/v1/pairing/{pairing_id}/poll",
            harness.base_url
        ))
        .json(&json!({ "poll_secret": &poll_secret }))
        .send()
        .await
        .expect("claim 1");
    assert_eq!(claim1_res.status(), StatusCode::OK);
    let claim1_json: Value = claim1_res.json().await.expect("claim 1 json");
    assert_eq!(claim1_json["status"], "APPROVED");
    let raw_token = claim1_json["raw_token"]
        .as_str()
        .expect("raw_token")
        .to_owned();
    assert!(raw_token.starts_with("turq_tok_"));
    assert_eq!(
        claim1_json["mcp_url"].as_str().expect("mcp_url"),
        format!("{}/mcp", harness.base_url)
    );

    // 7. Second poll MUST return CLAIMED with zero token leakage.
    let claim2_json: Value = harness
        .http
        .post(format!(
            "{}/api/v1/pairing/{pairing_id}/poll",
            harness.base_url
        ))
        .json(&json!({ "poll_secret": &poll_secret }))
        .send()
        .await
        .expect("claim 2")
        .json()
        .await
        .expect("claim 2 json");
    assert_eq!(claim2_json["status"], "CLAIMED");
    assert!(claim2_json["raw_token"].is_null());

    // 8. Verify raw_token is NEVER stored in SQLite tables.
    let count_in_tokens: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM scoped_tokens WHERE token_hash = ? OR token_id = ?",
    )
    .bind(&raw_token)
    .bind(&raw_token)
    .fetch_one(harness.state.db.pool())
    .await
    .expect("query scoped_tokens");
    assert_eq!(count_in_tokens, 0);

    // 9. Verify the paired raw_token authenticates real /mcp JSON-RPC traffic.
    let mcp_init = harness
        .http
        .post(format!("{}/mcp", harness.base_url))
        .bearer_auth(&raw_token)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "pairing-test-agent", "version": "1.0.0" }
            }
        }))
        .send()
        .await
        .expect("mcp init");
    assert_eq!(mcp_init.status(), StatusCode::OK);
}

#[tokio::test]
async fn pairing_reject_and_rate_limit_enforced() {
    let harness = spawn_test_server(|cfg| {
        cfg.pairing_ip_hourly_limit = 2;
    })
    .await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_resp: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("deploy json");
    let c_address = deploy_resp["c_address"]
        .as_str()
        .expect("c_address")
        .to_owned();

    // Start session 1 -> reject with admin proof.
    let start1: Value = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .json(&json!({ "client_name": "Cursor" }))
        .send()
        .await
        .expect("start 1")
        .json()
        .await
        .expect("start 1 json");
    let pid1 = start1["pairing_id"].as_str().expect("pid1");
    let secret1 = start1["poll_secret"].as_str().expect("secret1");

    let reject_path = format!("/api/v1/pairing/{pid1}/reject");
    let reject_body = serde_json::to_vec(&json!({ "reason": "Did not initiate" })).expect("body");
    let hdrs = sign_admin_headers(&kp, &c_address, "POST", &reject_path, &reject_body);
    let reject_res = apply_headers(
        harness
            .http
            .post(format!("{}{reject_path}", harness.base_url))
            .header("content-type", "application/json")
            .body(reject_body),
        hdrs,
    )
    .send()
    .await
    .expect("reject");
    assert_eq!(reject_res.status(), StatusCode::OK);

    let poll1: Value = harness
        .http
        .post(format!("{}/api/v1/pairing/{pid1}/poll", harness.base_url))
        .json(&json!({ "poll_secret": secret1 }))
        .send()
        .await
        .expect("poll 1")
        .json()
        .await
        .expect("poll 1 json");
    assert_eq!(poll1["status"], "REJECTED");
    assert_eq!(poll1["rejection_reason"], "Did not initiate");

    // Start session 2 (hits limit = 2).
    let start2 = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .json(&json!({ "client_name": "Windsurf" }))
        .send()
        .await
        .expect("start 2");
    assert_eq!(start2.status(), StatusCode::OK);

    // Third session must be rate limited 429.
    let start3 = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .json(&json!({ "client_name": "Codex" }))
        .send()
        .await
        .expect("start 3");
    assert_eq!(start3.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn pairing_uses_public_api_url_and_trusted_proxy_ip_headers() {
    let harness = spawn_test_server(|cfg| {
        cfg.public_api_url = Some("https://api.turqwallet.xyz".to_owned());
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec![
            "127.0.0.1".parse().expect("localhost proxy"),
            "10.0.0.0/8".parse().expect("internal proxy cidr"),
        ];
        cfg.proxy_header_mode = turq_server::config::ProxyHeaderMode::XForwardedFor;
        cfg.pairing_ip_hourly_limit = 1;
    })
    .await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_resp: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("deploy json");
    let c_address = deploy_resp["c_address"].as_str().expect("c_address");

    // Exhaust the per-IP limit (1) for real client 198.51.100.10 behind a trusted proxy chain.
    let start1: Value = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .header("x-forwarded-for", "198.51.100.10, 10.0.0.5")
        .json(&json!({ "client_name": "Claude Code" }))
        .send()
        .await
        .expect("start 1")
        .json()
        .await
        .expect("start 1 json");
    let pid1 = start1["pairing_id"].as_str().expect("pid1");
    let secret1 = start1["poll_secret"].as_str().expect("secret1");

    // Repeating with the same real client IP hits 429.
    let start1_second = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .header("x-forwarded-for", "198.51.100.10")
        .json(&json!({ "client_name": "Claude Code" }))
        .send()
        .await
        .expect("start 1 repeat");
    assert_eq!(start1_second.status(), StatusCode::TOO_MANY_REQUESTS);

    // Spoofing a leftmost X-Forwarded-For entry must still bucket under rightmost untrusted 198.51.100.10.
    let spoofed_xff = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .header("x-forwarded-for", "203.0.113.1, 198.51.100.10, 10.0.0.7")
        .json(&json!({ "client_name": "Spoofed XFF" }))
        .send()
        .await
        .expect("spoofed xff");
    assert_eq!(spoofed_xff.status(), StatusCode::TOO_MANY_REQUESTS);

    // Spoofing CF-Connecting-IP behind a non-Cloudflare XFF proxy must be ignored and still hit 429.
    let spoofed_cf = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .header("x-forwarded-for", "198.51.100.10")
        .header("cf-connecting-ip", "198.51.100.201")
        .json(&json!({ "client_name": "Spoofed CF" }))
        .send()
        .await
        .expect("spoofed cf");
    assert_eq!(spoofed_cf.status(), StatusCode::TOO_MANY_REQUESTS);

    // A genuinely different client IP receives its own rate-limit bucket.
    let start2 = harness
        .http
        .post(format!("{}/api/v1/pairing/start", harness.base_url))
        .header("x-forwarded-for", "203.0.113.1, 198.51.100.11, 10.0.0.5")
        .json(&json!({ "client_name": "Cursor" }))
        .send()
        .await
        .expect("start 2");
    assert_eq!(start2.status(), StatusCode::OK);

    let approve_path = format!("/api/v1/pairing/{pid1}/approve");
    let approve_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "scopes": ["read:balances"],
        "per_tx_limit_stroops": "100000000",
        "daily_limit_stroops": "500000000",
        "ttl_seconds": 3600
    }))
    .expect("approve body");
    let hdrs = sign_admin_headers(&kp, c_address, "POST", &approve_path, &approve_body);
    let approve_res = apply_headers(
        harness
            .http
            .post(format!("{}{approve_path}", harness.base_url))
            .header("content-type", "application/json")
            .body(approve_body),
        hdrs,
    )
    .send()
    .await
    .expect("approve");
    assert_eq!(approve_res.status(), StatusCode::OK);

    let poll_json: Value = harness
        .http
        .post(format!("{}/api/v1/pairing/{pid1}/poll", harness.base_url))
        .json(&json!({ "poll_secret": secret1 }))
        .send()
        .await
        .expect("poll")
        .json()
        .await
        .expect("poll json");
    assert_eq!(poll_json["mcp_url"], "https://api.turqwallet.xyz/mcp");
}

#[tokio::test]
async fn pairing_ignores_proxy_headers_when_peer_untrusted_and_honors_explicit_cloudflare_mode() {
    // 1. trust_proxy_headers=true without matching trusted_proxies ignores forwarded headers.
    let untrusted_harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["10.0.0.0/8".parse().expect("non-localhost cidr")];
        cfg.pairing_ip_hourly_limit = 1;
    })
    .await;

    let first = untrusted_harness
        .http
        .post(format!(
            "{}/api/v1/pairing/start",
            untrusted_harness.base_url
        ))
        .header("x-forwarded-for", "198.51.100.10")
        .json(&json!({ "client_name": "Direct 1" }))
        .send()
        .await
        .expect("first");
    assert_eq!(first.status(), StatusCode::OK);

    // Different XFF and CF-Connecting-IP headers still share the direct 127.0.0.1 peer bucket.
    let second = untrusted_harness
        .http
        .post(format!(
            "{}/api/v1/pairing/start",
            untrusted_harness.base_url
        ))
        .header("x-forwarded-for", "198.51.100.11")
        .header("cf-connecting-ip", "198.51.100.12")
        .json(&json!({ "client_name": "Direct 2" }))
        .send()
        .await
        .expect("second");
    assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS);

    // 2. Explicit Cloudflare mode with trusted peer honors CF-Connecting-IP.
    let cf_harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
        cfg.proxy_header_mode = turq_server::config::ProxyHeaderMode::CfConnectingIp;
        cfg.pairing_ip_hourly_limit = 1;
    })
    .await;

    let cf1 = cf_harness
        .http
        .post(format!("{}/api/v1/pairing/start", cf_harness.base_url))
        .header("cf-connecting-ip", "198.51.100.10")
        .json(&json!({ "client_name": "CF 1" }))
        .send()
        .await
        .expect("cf1");
    assert_eq!(cf1.status(), StatusCode::OK);

    let cf1_repeat = cf_harness
        .http
        .post(format!("{}/api/v1/pairing/start", cf_harness.base_url))
        .header("cf-connecting-ip", "198.51.100.10")
        .header("x-forwarded-for", "198.51.100.99")
        .json(&json!({ "client_name": "CF 1 repeat" }))
        .send()
        .await
        .expect("cf1 repeat");
    assert_eq!(cf1_repeat.status(), StatusCode::TOO_MANY_REQUESTS);

    let cf2 = cf_harness
        .http
        .post(format!("{}/api/v1/pairing/start", cf_harness.base_url))
        .header("cf-connecting-ip", "198.51.100.11")
        .json(&json!({ "client_name": "CF 2" }))
        .send()
        .await
        .expect("cf2");
    assert_eq!(cf2.status(), StatusCode::OK);
}
