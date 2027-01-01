//! Concurrency, latency regression, and partial-failure fallback tests for
//! `GET /api/v1/health` (`health_handler`).

mod common;

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{extract::State, response::IntoResponse, routing::post, Json, Router};
use serde_json::{json, Value};
use tokio::sync::RwLock;
use turq_types::STELLAR_TESTNET_CAIP2;

#[derive(Clone, Debug)]
struct MockRpcBehavior {
    base_delay: Duration,
    health_status: String,
    health_latest_ledger: Option<u32>,
    latest_ledger_sequence: u32,
    protocol_version: u32,
    relayer_balance_stroops: i64,
    fail_get_health: bool,
    fail_get_latest_ledger: bool,
    fail_get_ledger_entries: bool,
}

impl Default for MockRpcBehavior {
    fn default() -> Self {
        Self {
            base_delay: Duration::from_millis(0),
            health_status: "healthy".to_owned(),
            health_latest_ledger: Some(50_000),
            latest_ledger_sequence: 50_010,
            protocol_version: 30,
            relayer_balance_stroops: 98_765_000_000,
            fail_get_health: false,
            fail_get_latest_ledger: false,
            fail_get_ledger_entries: false,
        }
    }
}

struct MockRpcState {
    behavior: RwLock<MockRpcBehavior>,
    metrics: common::RpcCallMetrics,
}

impl MockRpcState {
    fn new(behavior: MockRpcBehavior) -> Self {
        Self {
            behavior: RwLock::new(behavior),
            metrics: common::RpcCallMetrics::new(),
        }
    }
}

async fn delayed_mock_rpc_handler(
    State(rpc_state): State<Arc<MockRpcState>>,
    Json(req): Json<common::RpcReq>,
) -> impl IntoResponse {
    let _guard = rpc_state.metrics.enter_call();
    let cfg = rpc_state.behavior.read().await.clone();

    if !cfg.base_delay.is_zero() {
        tokio::time::sleep(cfg.base_delay).await;
    }

    let result: Result<Value, (i64, String)> = match req.method.as_str() {
        "getHealth" => {
            if cfg.fail_get_health {
                Err((-32000, "injected getHealth RPC failure".to_owned()))
            } else {
                Ok(json!({
                    "status": cfg.health_status,
                    "latestLedger": cfg.health_latest_ledger,
                    "oldestLedger": 1000
                }))
            }
        }
        "getLatestLedger" => {
            if cfg.fail_get_latest_ledger {
                Err((-32000, "injected getLatestLedger RPC failure".to_owned()))
            } else {
                Ok(json!({
                    "id": "0000000000000000000000000000000000000000000000000000000000000000",
                    "protocolVersion": cfg.protocol_version,
                    "sequence": cfg.latest_ledger_sequence
                }))
            }
        }
        "getLedgerEntries" => {
            if cfg.fail_get_ledger_entries {
                Err((-32000, "injected getLedgerEntries RPC failure".to_owned()))
            } else {
                Ok(common::get_ledger_account_entries_response(
                    &req.params,
                    cfg.latest_ledger_sequence,
                    |_| Some((cfg.relayer_balance_stroops, 42)),
                ))
            }
        }
        other => Err((-32601, format!("unknown RPC method {other}"))),
    };

    common::json_rpc_response(req.id, result)
}

async fn spawn_health_harness(
    behavior: MockRpcBehavior,
) -> common::CustomMockHarness<Arc<MockRpcState>> {
    let rpc_state = Arc::new(MockRpcState::new(behavior));
    let rpc_app = Router::new()
        .route("/rpc", post(delayed_mock_rpc_handler))
        .with_state(rpc_state.clone());

    common::CustomMockHarnessBuilder::new(rpc_app, rpc_state)
        .db_filename("turq-health-test.db")
        .spawn()
        .await
}

#[tokio::test]
async fn health_endpoint_runs_rpc_calls_concurrently_within_one_rtt() {
    let rtt = Duration::from_millis(150);
    let harness = spawn_health_harness(MockRpcBehavior {
        base_delay: rtt,
        health_status: "healthy".to_owned(),
        health_latest_ledger: Some(50_000),
        latest_ledger_sequence: 50_010,
        protocol_version: 30,
        relayer_balance_stroops: 98_765_000_000,
        ..MockRpcBehavior::default()
    })
    .await;

    let factory_id = common::dummy_c_address(0x11);
    let pulse_id = common::dummy_c_address(0x22);
    harness
        .state
        .db
        .set_meta("factory_contract_id", &factory_id)
        .await
        .expect("set factory_contract_id");
    harness
        .state
        .db
        .set_meta("pulse_contract_id", &pulse_id)
        .await
        .expect("set pulse_contract_id");

    harness.rpc_state.metrics.reset();
    let started = Instant::now();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .send()
        .await
        .expect("GET /api/v1/health");
    let elapsed = started.elapsed();

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    let total_calls = harness.rpc_state.metrics.total_calls();
    let max_in_flight = harness.rpc_state.metrics.max_in_flight();
    eprintln!(
        "health_endpoint_runs_rpc_calls_concurrently_within_one_rtt: total_calls={total_calls}, max_in_flight={max_in_flight}, elapsed_ms={:.2}",
        elapsed.as_secs_f64() * 1000.0
    );

    assert_eq!(total_calls, 3);
    assert_eq!(
        max_in_flight, 3,
        "expected getHealth, getLatestLedger, and getLedgerEntries to overlap in flight"
    );
    assert!(
        elapsed < Duration::from_millis(280),
        "expected GET /api/v1/health to complete within ~1 RTT (< 280ms with 150ms mock delay), elapsed={elapsed:?}"
    );

    assert_eq!(body["status"], "ok");
    assert_eq!(body["network"], STELLAR_TESTNET_CAIP2);
    assert_eq!(body["rpc_healthy"], true);
    assert_eq!(body["protocol_version"], 30);
    assert_eq!(body["latest_ledger"], 50_010);
    assert_eq!(body["relayer_address"], harness.state.relayer.g_address());
    assert_eq!(body["relayer_balance_stroops"], "98765000000");
    assert_eq!(body["factory_contract_id"], factory_id);
    assert_eq!(body["pulse_contract_id"], pulse_id);
}

#[tokio::test]
async fn health_endpoint_falls_back_to_rpc_health_latest_ledger_when_get_latest_ledger_fails() {
    let harness = spawn_health_harness(MockRpcBehavior {
        health_status: "healthy".to_owned(),
        health_latest_ledger: Some(42_123),
        latest_ledger_sequence: 99_999,
        protocol_version: 30,
        relayer_balance_stroops: 12_345_000_000,
        fail_get_latest_ledger: true,
        ..MockRpcBehavior::default()
    })
    .await;

    harness.rpc_state.metrics.reset();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.metrics.total_calls(), 3);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["rpc_healthy"], true);
    assert!(body["protocol_version"].is_null());
    assert_eq!(body["latest_ledger"], 42_123);
    assert_eq!(body["relayer_balance_stroops"], "12345000000");
}

#[tokio::test]
async fn health_endpoint_sets_rpc_healthy_false_when_get_health_fails() {
    let harness = spawn_health_harness(MockRpcBehavior {
        health_status: "healthy".to_owned(),
        health_latest_ledger: Some(42_123),
        latest_ledger_sequence: 55_555,
        protocol_version: 30,
        relayer_balance_stroops: 54_321_000_000,
        fail_get_health: true,
        ..MockRpcBehavior::default()
    })
    .await;

    harness.rpc_state.metrics.reset();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.metrics.total_calls(), 3);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["rpc_healthy"], false);
    assert_eq!(body["protocol_version"], 30);
    assert_eq!(body["latest_ledger"], 55_555);
    assert_eq!(body["relayer_balance_stroops"], "54321000000");
}

#[tokio::test]
async fn health_endpoint_preserves_partial_fields_when_relayer_status_fails() {
    let harness = spawn_health_harness(MockRpcBehavior {
        health_status: "healthy".to_owned(),
        health_latest_ledger: Some(50_000),
        latest_ledger_sequence: 50_020,
        protocol_version: 30,
        fail_get_ledger_entries: true,
        ..MockRpcBehavior::default()
    })
    .await;

    harness.rpc_state.metrics.reset();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url()))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.metrics.total_calls(), 3);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["rpc_healthy"], true);
    assert_eq!(body["protocol_version"], 30);
    assert_eq!(body["latest_ledger"], 50_020);
    assert!(body["relayer_balance_stroops"].is_null());
}
