//! Concurrency, latency regression, and partial-failure fallback tests for
//! `GET /api/v1/health` (`health_handler`).

use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use axum::{extract::State, response::IntoResponse, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use stellar_xdr::{
    AccountEntry, AccountEntryExt, LedgerEntryData, LedgerKey, Limits, ReadXdr, SequenceNumber,
    String32, Thresholds, WriteXdr,
};
use tempfile::TempDir;
use tokio::sync::RwLock;
use turq_server::{build_router, config::ServerConfig, AppState};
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
    total_calls: AtomicUsize,
    in_flight: AtomicUsize,
    max_in_flight: AtomicUsize,
}

impl MockRpcState {
    fn new(behavior: MockRpcBehavior) -> Self {
        Self {
            behavior: RwLock::new(behavior),
            total_calls: AtomicUsize::new(0),
            in_flight: AtomicUsize::new(0),
            max_in_flight: AtomicUsize::new(0),
        }
    }

    fn reset_metrics(&self) {
        self.total_calls.store(0, Ordering::SeqCst);
        self.in_flight.store(0, Ordering::SeqCst);
        self.max_in_flight.store(0, Ordering::SeqCst);
    }
}

struct InFlightGuard {
    state: Arc<MockRpcState>,
}

impl InFlightGuard {
    fn enter(state: Arc<MockRpcState>) -> Self {
        state.total_calls.fetch_add(1, Ordering::SeqCst);
        let current = state.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        state.max_in_flight.fetch_max(current, Ordering::SeqCst);
        Self { state }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.state.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Deserialize)]
struct RpcReq {
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

async fn delayed_mock_rpc_handler(
    State(rpc_state): State<Arc<MockRpcState>>,
    Json(req): Json<RpcReq>,
) -> impl IntoResponse {
    let _guard = InFlightGuard::enter(rpc_state.clone());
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
                let keys = req
                    .params
                    .get("keys")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut entries = Vec::new();
                for key_val in keys {
                    let Some(key_b64) = key_val.as_str() else {
                        continue;
                    };
                    if let Ok(LedgerKey::Account(acct_key)) =
                        LedgerKey::from_xdr_base64(key_b64, Limits::none())
                    {
                        let entry = LedgerEntryData::Account(AccountEntry {
                            account_id: acct_key.account_id,
                            balance: cfg.relayer_balance_stroops,
                            seq_num: SequenceNumber(42),
                            num_sub_entries: 0,
                            inflation_dest: None,
                            flags: 0,
                            home_domain: String32::default(),
                            thresholds: Thresholds([1, 0, 0, 0]),
                            signers: Vec::new().try_into().expect("signers"),
                            ext: AccountEntryExt::V0,
                        });
                        let xdr = entry.to_xdr_base64(Limits::none()).expect("entry xdr");
                        entries.push(json!({
                            "key": key_b64,
                            "xdr": xdr,
                            "lastModifiedLedgerSeq": cfg.latest_ledger_sequence
                        }));
                    }
                }
                Ok(json!({
                    "entries": entries,
                    "latestLedger": cfg.latest_ledger_sequence
                }))
            }
        }
        other => Err((-32601, format!("unknown RPC method {other}"))),
    };

    match result {
        Ok(res) => Json(json!({ "jsonrpc": "2.0", "id": req.id, "result": res })),
        Err((code, message)) => Json(json!({
            "jsonrpc": "2.0",
            "id": req.id,
            "error": { "code": code, "message": message }
        })),
    }
}

struct HealthHarness {
    base_url: String,
    state: Arc<AppState>,
    rpc_state: Arc<MockRpcState>,
    http: reqwest::Client,
    _tmp: TempDir,
}

async fn spawn_health_harness(behavior: MockRpcBehavior) -> HealthHarness {
    let rpc_state = Arc::new(MockRpcState::new(behavior));
    let rpc_app = Router::new()
        .route("/rpc", post(delayed_mock_rpc_handler))
        .with_state(rpc_state.clone());

    let rpc_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock rpc");
    let rpc_addr = rpc_listener.local_addr().expect("mock rpc addr");
    tokio::spawn(async move {
        let _ = axum::serve(rpc_listener, rpc_app).await;
    });

    let tmp = tempfile::tempdir().expect("tempdir");
    let cfg = ServerConfig {
        db_path: tmp
            .path()
            .join("turq-health-test.db")
            .to_string_lossy()
            .into_owned(),
        relayer_key_path: tmp.path().join("relayer.key"),
        stellar_rpc_url: format!("http://127.0.0.1:{}/rpc", rpc_addr.port()),
        stellar_horizon_url: format!("http://127.0.0.1:{}", rpc_addr.port()),
        friendbot_url: None,
        wallet_web_url: "http://localhost:3000".to_owned(),
        ..ServerConfig::default()
    };

    let state = AppState::initialize(cfg).await.expect("AppState init");
    let app = build_router(state.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind api server");
    let addr = listener.local_addr().expect("api addr");
    tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });

    HealthHarness {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        state,
        rpc_state,
        http: reqwest::Client::new(),
        _tmp: tmp,
    }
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

    let factory_id = stellar_strkey::Contract([0x11; 32])
        .to_string()
        .as_str()
        .to_owned();
    let pulse_id = stellar_strkey::Contract([0x22; 32])
        .to_string()
        .as_str()
        .to_owned();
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

    harness.rpc_state.reset_metrics();
    let started = Instant::now();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url))
        .send()
        .await
        .expect("GET /api/v1/health");
    let elapsed = started.elapsed();

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    let total_calls = harness.rpc_state.total_calls.load(Ordering::SeqCst);
    let max_in_flight = harness.rpc_state.max_in_flight.load(Ordering::SeqCst);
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

    harness.rpc_state.reset_metrics();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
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

    harness.rpc_state.reset_metrics();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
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

    harness.rpc_state.reset_metrics();
    let http_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url))
        .send()
        .await
        .expect("GET /api/v1/health");

    assert_eq!(http_resp.status(), reqwest::StatusCode::OK);
    let body: Value = http_resp.json().await.expect("health json");

    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["rpc_healthy"], true);
    assert_eq!(body["protocol_version"], 30);
    assert_eq!(body["latest_ledger"], 50_020);
    assert!(body["relayer_balance_stroops"].is_null());
}
