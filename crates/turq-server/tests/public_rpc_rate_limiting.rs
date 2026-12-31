//! Integration tests verifying pre-RPC per-IP and global rate limiting across all six public
//! RPC-proxying REST routes, zero outbound RPC/Horizon calls on HTTP 429 responses, idempotent
//! deploy retry preservation, and short-TTL `GET /api/v1/health` upstream RPC caching.

mod common;

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use axum::{
    extract::State,
    http::StatusCode as AxumStatus,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use reqwest::StatusCode;
use serde_json::{json, Value};

use common::{generate_test_keypair, spawn_test_server};

#[derive(Default)]
struct CountingUpstream {
    rpc_calls: AtomicUsize,
    get_ledger_entries_calls: AtomicUsize,
    horizon_calls: AtomicUsize,
}

async fn counting_rpc_handler(
    State(counter): State<Arc<CountingUpstream>>,
    Json(req): Json<common::RpcReq>,
) -> impl IntoResponse {
    counter.rpc_calls.fetch_add(1, Ordering::SeqCst);
    if req.method == "getLedgerEntries" {
        counter
            .get_ledger_entries_calls
            .fetch_add(1, Ordering::SeqCst);
    }

    let result: Result<Value, (i64, String)> = match req.method.as_str() {
        "getHealth" => Ok(json!({
            "status": "healthy",
            "latestLedger": 12_345,
            "oldestLedger": 1_000
        })),
        "getLatestLedger" => Ok(json!({
            "id": "0000000000000000000000000000000000000000000000000000000000000000",
            "protocolVersion": 30,
            "sequence": 12_345
        })),
        "getLedgerEntries" => Ok(json!({
            "entries": [],
            "latestLedger": 12_345
        })),
        "simulateTransaction" => Ok(json!({
            "latestLedger": 12_345,
            "minResourceFee": "100000",
            "results": []
        })),
        other => Err((-32601, format!("unexpected RPC method {other}"))),
    };

    common::json_rpc_response(req.id, result)
}

async fn counting_horizon_handler(
    State(counter): State<Arc<CountingUpstream>>,
) -> impl IntoResponse {
    counter.horizon_calls.fetch_add(1, Ordering::SeqCst);
    (
        AxumStatus::NOT_FOUND,
        Json(json!({
            "type": "https://stellar.org/horizon-errors/not_found",
            "title": "Resource Missing",
            "status": 404
        })),
    )
}

#[tokio::test]
async fn all_six_public_routes_enforce_pre_rpc_per_ip_and_global_limits_with_zero_upstream_calls() {
    let counter = Arc::new(CountingUpstream::default());
    let upstream_app = Router::new()
        .route("/rpc", post(counting_rpc_handler))
        .route("/accounts/{g_address}", get(counting_horizon_handler))
        .route(
            "/accounts/{g_address}/{rest}",
            get(counting_horizon_handler),
        )
        .route("/transactions", get(counting_horizon_handler))
        .with_state(counter.clone());

    let c_addr = common::dummy_c_address(0x42);
    let g_addr = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let factory_id = common::dummy_c_address(0x11);
    let pk_hex = "01".repeat(1952);

    // Per-IP limit = 1, global limit = 6 (so each of 6 distinct IPs can exhaust its own IP limit
    // on a different public route, and a 7th IP then hits the global limit).
    let harness = common::CustomMockHarnessBuilder::new(upstream_app, counter.clone())
        .db_filename("turq-public-rpc-rl.db")
        .spawn_with_config(move |cfg| {
            cfg.trust_proxy_headers = true;
            cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
            cfg.public_rpc_ip_hourly_limit = 1;
            cfg.public_rpc_global_hourly_limit = 6;
            cfg.health_cache_ttl_secs = 0;
            cfg.factory_contract_id = Some(factory_id);
        })
        .await;

    // Seed wallet locally so `fund` reaches the on-chain RPC check on its first (allowed) request.
    harness
        .state
        .db
        .upsert_wallet(&c_addr, &pk_hex)
        .await
        .expect("seed wallet");

    let routes: Vec<(&str, reqwest::Method, String, Option<Value>)> = vec![
        (
            "203.0.113.1",
            reqwest::Method::GET,
            format!("{}/api/v1/health", harness.base_url()),
            None,
        ),
        (
            "203.0.113.2",
            reqwest::Method::POST,
            format!("{}/api/v1/accounts/deploy", harness.base_url()),
            Some(json!({ "ml_dsa_public_key_hex": pk_hex })),
        ),
        (
            "203.0.113.3",
            reqwest::Method::POST,
            format!("{}/api/v1/accounts/{c_addr}/fund", harness.base_url()),
            None,
        ),
        (
            "203.0.113.4",
            reqwest::Method::GET,
            format!("{}/api/v1/accounts/{c_addr}", harness.base_url()),
            None,
        ),
        (
            "203.0.113.5",
            reqwest::Method::GET,
            format!("{}/api/v1/accounts/{c_addr}/activity", harness.base_url()),
            None,
        ),
        (
            "203.0.113.6",
            reqwest::Method::GET,
            format!("{}/api/v1/audit/{g_addr}", harness.base_url()),
            None,
        ),
    ];

    for (ip, method, url, body) in &routes {
        // 1st request from this IP is within public_rpc_ip_hourly_limit (1) -> NOT 429.
        let mut req1 = harness
            .http
            .request(method.clone(), url)
            .header("x-forwarded-for", *ip);
        if let Some(payload) = body {
            req1 = req1.json(payload);
        }
        let resp1 = req1.send().await.expect("first request");
        assert_ne!(
            resp1.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "first request to {url} from {ip} must not be rate-limited"
        );

        // 2nd request from the same IP MUST return 429 with Retry-After and ZERO upstream calls.
        let rpc_before = counter.rpc_calls.load(Ordering::SeqCst);
        let horizon_before = counter.horizon_calls.load(Ordering::SeqCst);

        let mut req2 = harness
            .http
            .request(method.clone(), url)
            .header("x-forwarded-for", *ip);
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
            counter.rpc_calls.load(Ordering::SeqCst),
            rpc_before,
            "rate-limited request to {url} must trigger zero outbound Soroban RPC calls"
        );
        assert_eq!(
            counter.horizon_calls.load(Ordering::SeqCst),
            horizon_before,
            "rate-limited request to {url} must trigger zero outbound Horizon calls"
        );
    }

    // Global cap (6) is now exhausted across the 6 IPs; a fresh 7th IP must get 429 on any public
    // route with zero outbound RPC/Horizon calls.
    let rpc_before_global = counter.rpc_calls.load(Ordering::SeqCst);
    let horizon_before_global = counter.horizon_calls.load(Ordering::SeqCst);
    let global_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .header("x-forwarded-for", "203.0.113.99")
        .send()
        .await
        .expect("global limited health");
    assert_eq!(global_resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(global_resp.headers().contains_key("retry-after"));
    assert_eq!(counter.rpc_calls.load(Ordering::SeqCst), rpc_before_global);
    assert_eq!(
        counter.horizon_calls.load(Ordering::SeqCst),
        horizon_before_global
    );
}

#[tokio::test]
async fn deploy_and_fund_rate_limited_requests_trigger_zero_soroban_rpc_calls() {
    let harness = spawn_test_server(|cfg| {
        cfg.deploy_ip_hourly_limit = 1;
        cfg.deploy_global_hourly_limit = 10;
        cfg.fund_ip_hourly_limit = 1;
        cfg.fund_global_hourly_limit = 10;
        cfg.fund_cooldown_secs = 3_600;
        cfg.public_rpc_ip_hourly_limit = 50;
        cfg.public_rpc_global_hourly_limit = 100;
    })
    .await;

    // 1. Deploy first account (consumes the 1/1 deploy_ip_hourly_limit slot).
    let kp1 = generate_test_keypair();
    let dep1 = harness.deploy_account(&kp1).await;
    let c1 = dep1["c_address"].as_str().expect("c1").to_owned();

    // 2. Five sequential deploy attempts for undeployed accounts must return HTTP 429 with
    //    ZERO outbound getLedgerEntries RPC calls (matching the local proof check).
    let mut rpc_calls_on_429 = 0usize;
    for _ in 0..5 {
        let kp_other = generate_test_keypair();
        let before = harness.stellar.get_ledger_entries_calls().await;
        let resp = harness
            .http
            .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
            .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp_other.public_key_bytes()) }))
            .send()
            .await
            .expect("rate-limited deploy");
        let delta = harness.stellar.get_ledger_entries_calls().await - before;
        assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(resp.headers().contains_key("retry-after"));
        rpc_calls_on_429 += delta;
    }
    assert_eq!(
        rpc_calls_on_429, 0,
        "rate-limited POST /api/v1/accounts/deploy requests must trigger zero getLedgerEntries calls"
    );

    // 3. Idempotent retry of already-deployed kp1 STILL succeeds with HTTP 200 even though
    //    deploy_ip_hourly_limit is exhausted (while within public_rpc_ip_hourly_limit).
    let retry = harness.deploy_account(&kp1).await;
    assert_eq!(retry["c_address"], c1);
    assert_eq!(retry["deployed"], true);
    assert_eq!(retry["already_deployed"], true);
    assert!(retry["tx_hash"].is_null());

    // 4. First faucet fund succeeds (200), then subsequent fund during cooldown returns HTTP 429
    //    with ZERO outbound getLedgerEntries calls.
    let f1 = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .expect("first fund");
    assert_eq!(f1.status(), StatusCode::OK);

    let before_f2 = harness.stellar.get_ledger_entries_calls().await;
    let f2 = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .expect("cooldown fund");
    let after_f2 = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(f2.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(f2.headers().contains_key("retry-after"));
    assert_eq!(
        after_f2 - before_f2,
        0,
        "rate-limited POST /api/v1/accounts/{{c_address}}/fund must trigger zero getLedgerEntries calls"
    );
}

#[tokio::test]
async fn already_deployed_deploy_retries_do_not_consume_check_deploy_quota() {
    let harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
        cfg.deploy_ip_hourly_limit = 1;
        cfg.deploy_global_hourly_limit = 10;
        cfg.public_rpc_ip_hourly_limit = 10;
        cfg.public_rpc_global_hourly_limit = 100;
    })
    .await;

    // Deploy kp1 from IP 1 so it exists on-chain and in SQLite.
    let kp1 = generate_test_keypair();
    let dep1 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .header("x-forwarded-for", "198.51.100.1")
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp1.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy kp1");
    assert_eq!(dep1.status(), StatusCode::OK);

    // From fresh IP 2 (which has 1/1 deploy quota unused), retry already-deployed kp1 three times.
    for _ in 0..3 {
        let retry = harness
            .http
            .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
            .header("x-forwarded-for", "198.51.100.2")
            .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp1.public_key_bytes()) }))
            .send()
            .await
            .expect("idempotent retry from ip2");
        assert_eq!(retry.status(), StatusCode::OK);
        let body: Value = retry.json().await.expect("retry json");
        assert_eq!(body["already_deployed"], true);
    }

    // IP 2 must STILL have its 1/1 fee-paying deploy slot available for a fresh account kp2!
    let kp2 = generate_test_keypair();
    let dep2 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .header("x-forwarded-for", "198.51.100.2")
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp2.public_key_bytes()) }))
        .send()
        .await
        .expect("fresh deploy kp2 from ip2");
    assert_eq!(
        dep2.status(),
        StatusCode::OK,
        "already-deployed retries must not consume fee-paying deploy_ip_hourly_limit slots"
    );
    let body2: Value = dep2.json().await.expect("dep2 json");
    assert_eq!(body2["already_deployed"], false);
}

#[tokio::test]
async fn health_handler_caches_upstream_rpc_probes_within_ttl() {
    let counter = Arc::new(CountingUpstream::default());
    let upstream_app = Router::new()
        .route("/rpc", post(counting_rpc_handler))
        .with_state(counter.clone());

    let harness = common::CustomMockHarnessBuilder::new(upstream_app, counter.clone())
        .db_filename("turq-health-cache.db")
        .spawn_with_config(|cfg| {
            cfg.health_cache_ttl_secs = 10;
            cfg.public_rpc_ip_hourly_limit = 50;
            cfg.public_rpc_global_hourly_limit = 100;
        })
        .await;

    counter.rpc_calls.store(0, Ordering::SeqCst);

    // 1st probe populates the short-TTL cache (3 upstream RPC calls).
    let r1 = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .send()
        .await
        .expect("first health");
    assert_eq!(r1.status(), StatusCode::OK);
    let b1: Value = r1.json().await.expect("r1 json");
    assert_eq!(b1["rpc_healthy"], true);
    assert_eq!(b1["latest_ledger"], 12_345);
    assert_eq!(counter.rpc_calls.load(Ordering::SeqCst), 3);

    // 2nd and 3rd probes within TTL reuse the cached upstream snapshot (0 additional RPC calls).
    for _ in 0..2 {
        let r = harness
            .http
            .get(format!("{}/api/v1/health", harness.base_url()))
            .send()
            .await
            .expect("cached health");
        assert_eq!(r.status(), StatusCode::OK);
        let b: Value = r.json().await.expect("cached json");
        assert_eq!(b["rpc_healthy"], true);
        assert_eq!(b["latest_ledger"], 12_345);
    }
    assert_eq!(
        counter.rpc_calls.load(Ordering::SeqCst),
        3,
        "repeated /api/v1/health probes within TTL must not fan out additional upstream RPC calls"
    );
}
