//! Concurrency, latency regression, and ledger-reset fallback tests for
//! `Relayer::submit_validated_xdr_internal`.

mod common;

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use stellar_xdr::{Limits, ScVal, SorobanTransactionData, WriteXdr};
use tokio::sync::{Barrier, RwLock};

#[derive(Clone, Debug)]
struct MockRelayerRpcBehavior {
    /// Artificial delay applied to `getLedgerEntries` and `simulateTransaction`.
    phase1_delay: Duration,
    /// Optional 2-party barrier shared between `getLedgerEntries` and `simulateTransaction`
    /// to prove both RPCs overlap in flight.
    phase1_barrier: Option<Arc<Barrier>>,
    /// If `true`, `simulateTransaction` returns `sim.error = Some(...)` when the relayer account
    /// is absent on-chain (emulating Soroban RPC rejecting a missing source account).
    fail_sim_when_account_absent: bool,
    /// If `true` (and `fail_sim_when_account_absent` is `true`), `simulateTransaction` returns a
    /// JSON-RPC transport error (`Err`) instead of `sim.error = Some(...)` when absent.
    fail_sim_with_rpc_error_when_absent: bool,
    /// If `true`, `simulateTransaction` always returns `sim.error = Some("contract trap")` even
    /// when the relayer account exists.
    force_sim_error: bool,
}

impl Default for MockRelayerRpcBehavior {
    fn default() -> Self {
        Self {
            phase1_delay: Duration::ZERO,
            phase1_barrier: None,
            fail_sim_when_account_absent: false,
            fail_sim_with_rpc_error_when_absent: false,
            force_sim_error: false,
        }
    }
}

struct MockRelayerRpcState {
    behavior: RwLock<MockRelayerRpcBehavior>,
    /// Classic `G...` accounts currently present on ledger: address -> seq_num.
    classic_accounts: RwLock<HashMap<String, i64>>,
    get_ledger_entries_calls: AtomicUsize,
    simulate_calls: AtomicUsize,
    friendbot_calls: AtomicUsize,
    send_tx_calls: AtomicUsize,
    metrics: common::RpcCallMetrics,
}

impl MockRelayerRpcState {
    fn new(behavior: MockRelayerRpcBehavior) -> Self {
        Self {
            behavior: RwLock::new(behavior),
            classic_accounts: RwLock::new(HashMap::new()),
            get_ledger_entries_calls: AtomicUsize::new(0),
            simulate_calls: AtomicUsize::new(0),
            friendbot_calls: AtomicUsize::new(0),
            send_tx_calls: AtomicUsize::new(0),
            metrics: common::RpcCallMetrics::new(),
        }
    }

    fn reset_metrics(&self) {
        self.get_ledger_entries_calls.store(0, Ordering::SeqCst);
        self.simulate_calls.store(0, Ordering::SeqCst);
        self.friendbot_calls.store(0, Ordering::SeqCst);
        self.send_tx_calls.store(0, Ordering::SeqCst);
        self.metrics.reset();
    }
}

async fn mock_friendbot_handler(
    State(rpc_state): State<Arc<MockRelayerRpcState>>,
    Query(q): Query<common::FriendbotQuery>,
) -> impl IntoResponse {
    rpc_state.friendbot_calls.fetch_add(1, Ordering::SeqCst);
    rpc_state
        .classic_accounts
        .write()
        .await
        .entry(q.addr)
        .or_insert(100);
    (StatusCode::OK, Json(json!({ "funded": true })))
}

async fn mock_relayer_rpc_handler(
    State(rpc_state): State<Arc<MockRelayerRpcState>>,
    Json(req): Json<common::RpcReq>,
) -> impl IntoResponse {
    let cfg = rpc_state.behavior.read().await.clone();

    let result: Result<Value, (i64, String)> = match req.method.as_str() {
        "getLedgerEntries" => {
            let _guard = rpc_state.metrics.enter_call();
            rpc_state
                .get_ledger_entries_calls
                .fetch_add(1, Ordering::SeqCst);

            if let Some(barrier) = &cfg.phase1_barrier {
                barrier.wait().await;
            }
            if !cfg.phase1_delay.is_zero() {
                tokio::time::sleep(cfg.phase1_delay).await;
            }

            let accounts = rpc_state.classic_accounts.read().await;
            Ok(common::get_ledger_account_entries_response(
                &req.params,
                50_000,
                |g_addr| accounts.get(g_addr).map(|&seq| (100_000_000_000, seq)),
            ))
        }
        "simulateTransaction" => {
            let _guard = rpc_state.metrics.enter_call();
            rpc_state.simulate_calls.fetch_add(1, Ordering::SeqCst);

            if let Some(barrier) = &cfg.phase1_barrier {
                barrier.wait().await;
            }
            if !cfg.phase1_delay.is_zero() {
                tokio::time::sleep(cfg.phase1_delay).await;
            }

            let v1 = common::decode_v1_envelope_from_params(&req.params);
            let source_g = common::muxed_to_g(&v1.tx.source_account);
            let account_present = rpc_state
                .classic_accounts
                .read()
                .await
                .contains_key(&source_g);

            if cfg.force_sim_error {
                Ok(json!({
                    "latestLedger": 50_000,
                    "error": "HostError: contract trap"
                }))
            } else if cfg.fail_sim_when_account_absent && !account_present {
                if cfg.fail_sim_with_rpc_error_when_absent {
                    Err((-32000, "source account not found".to_owned()))
                } else {
                    Ok(json!({
                        "latestLedger": 50_000,
                        "error": "source account not found"
                    }))
                }
            } else {
                let ret_b64 = ScVal::Void.to_xdr_base64(Limits::none()).expect("scval");
                let tx_data = SorobanTransactionData::default()
                    .to_xdr_base64(Limits::none())
                    .expect("tx_data");
                Ok(json!({
                    "latestLedger": 50_000,
                    "minResourceFee": "100000",
                    "transactionData": tx_data,
                    "results": [{
                        "xdr": ret_b64,
                        "auth": []
                    }]
                }))
            }
        }
        "sendTransaction" => {
            let n = rpc_state.send_tx_calls.fetch_add(1, Ordering::SeqCst) + 1;
            let v1 = common::decode_v1_envelope_from_params(&req.params);
            let source_g = common::muxed_to_g(&v1.tx.source_account);
            if let Some(seq) = rpc_state.classic_accounts.write().await.get_mut(&source_g) {
                *seq = v1.tx.seq_num.0;
            }
            Ok(json!({
                "status": "PENDING",
                "hash": format!("{n:064x}"),
                "latestLedger": 50_000
            }))
        }
        "getTransaction" => Ok(json!({
            "status": "SUCCESS",
            "ledger": 50_001,
            "latestLedger": 50_001
        })),
        other => Err((-32601, format!("unknown RPC method {other}"))),
    };

    common::json_rpc_response(req.id, result)
}

async fn spawn_relayer_harness(
    behavior: MockRelayerRpcBehavior,
) -> common::CustomMockHarness<Arc<MockRelayerRpcState>> {
    let rpc_state = Arc::new(MockRelayerRpcState::new(behavior));
    let rpc_app = Router::new()
        .route("/rpc", post(mock_relayer_rpc_handler))
        .route("/friendbot", get(mock_friendbot_handler))
        .with_state(rpc_state.clone());

    common::CustomMockHarnessBuilder::new(rpc_app, rpc_state)
        .db_filename("turq-relayer-concurrency.db")
        .with_friendbot(true)
        .with_http_server(false)
        .spawn()
        .await
}

#[tokio::test]
async fn steady_state_overlaps_sequence_lookup_and_simulation_with_barrier() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior::default()).await;
    let c_addr = common::dummy_c_address(0x11);

    // 1. Cold start: relayer funds via Friendbot and marks `funded = true`.
    let (receipt1, _) = harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("cold start faucet");
    assert!(!receipt1.tx_hash.is_empty());
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 1);

    // 2. Steady state: install a 2-party barrier shared by getLedgerEntries & simulateTransaction.
    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.phase1_barrier = Some(Arc::new(Barrier::new(2)));
    }
    harness.rpc_state.reset_metrics();

    let (receipt2, _) = tokio::time::timeout(
        Duration::from_secs(5),
        harness.state.relayer.fund_smart_account_faucet(&c_addr),
    )
    .await
    .expect("getLedgerEntries and simulateTransaction must overlap in steady state")
    .expect("steady-state faucet");

    assert!(!receipt2.tx_hash.is_empty());
    assert_eq!(
        harness
            .rpc_state
            .get_ledger_entries_calls
            .load(Ordering::SeqCst),
        1
    );
    assert_eq!(harness.rpc_state.simulate_calls.load(Ordering::SeqCst), 1);
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 0);
    assert!(
        harness.rpc_state.metrics.max_in_flight() >= 2,
        "expected getLedgerEntries and simulateTransaction to overlap in flight, observed max_in_flight={}",
        harness.rpc_state.metrics.max_in_flight()
    );
}

#[tokio::test]
async fn cold_start_funds_relayer_before_simulation() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior {
        fail_sim_when_account_absent: true,
        ..MockRelayerRpcBehavior::default()
    })
    .await;
    let c_addr = common::dummy_c_address(0x22);

    let (receipt, _) = harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("cold start should fund relayer before simulating");

    assert!(!receipt.tx_hash.is_empty());
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst),
        1,
        "simulation must run once after Friendbot funding on cold start"
    );
}

#[tokio::test]
async fn ledger_reset_retries_simulation_once_after_friendbot_recovery() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior {
        fail_sim_when_account_absent: true,
        ..MockRelayerRpcBehavior::default()
    })
    .await;
    let c_addr = common::dummy_c_address(0x33);

    // 1. Warm up so `relayer.funded == true`.
    harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("warm up");

    // 2. Simulate Testnet ledger reset wiping the relayer account while `funded == true`
    //    and simulation returns `sim.error = Some("source account not found")`.
    harness.rpc_state.classic_accounts.write().await.clear();
    harness.rpc_state.reset_metrics();

    let (receipt_sim_err, _) = harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("ledger reset should recover via Friendbot and retry simulation once");

    assert!(!receipt_sim_err.tx_hash.is_empty());
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 1);
    assert!(
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst) <= 2,
        "simulation should run at most twice (initial concurrent + 1 retry), got {}",
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst)
    );

    // 3. Repeat ledger reset where concurrent simulation returns a JSON-RPC `Err(...)`.
    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.fail_sim_with_rpc_error_when_absent = true;
    }
    harness.rpc_state.classic_accounts.write().await.clear();
    harness.rpc_state.reset_metrics();

    let (receipt_rpc_err, _) = harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("ledger reset with JSON-RPC sim error should also recover via Friendbot and retry");

    assert!(!receipt_rpc_err.tx_hash.is_empty());
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 1);
    assert!(
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst) <= 2,
        "simulation should run at most twice, got {}",
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst)
    );
}

#[tokio::test]
async fn steady_state_simulation_error_does_not_retry_when_account_is_funded() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior::default()).await;
    let c_addr = common::dummy_c_address(0x44);

    // Warm up so `relayer.funded == true`.
    harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("warm up");

    // Inject a genuine contract simulation failure while account remains funded.
    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.force_sim_error = true;
    }
    harness.rpc_state.reset_metrics();

    let err = harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect_err("forced simulation error must fail");
    match err {
        turq_server::error::AppError::Unprocessable {
            code: "SIMULATION_FAILED",
            message,
            technical_detail: Some(detail),
        } => {
            assert!(
                !message.contains("contract trap"),
                "expected plain user-facing message, got: {message}"
            );
            assert!(
                detail.contains("contract trap"),
                "expected contract trap in technical_detail, got: {detail}"
            );
        }
        other => panic!("unexpected error: {other:?}"),
    }
    assert_eq!(
        harness.rpc_state.simulate_calls.load(Ordering::SeqCst),
        1,
        "steady-state simulation error must not be retried"
    );
    assert_eq!(harness.rpc_state.friendbot_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn bench_relayer_phase1_latency_40ms_mock_rtt() {
    let rtt = Duration::from_millis(40);
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior {
        phase1_delay: rtt,
        ..MockRelayerRpcBehavior::default()
    })
    .await;
    let c_addr = common::dummy_c_address(0x55);

    // Warm up cold start so `relayer.funded == true`.
    harness
        .state
        .relayer
        .fund_smart_account_faucet(&c_addr)
        .await
        .expect("warm up");

    let mut samples_ms = Vec::with_capacity(5);
    for _ in 0..5 {
        harness.rpc_state.reset_metrics();
        let started = Instant::now();
        let (receipt, _) = harness
            .state
            .relayer
            .fund_smart_account_faucet(&c_addr)
            .await
            .expect("steady-state faucet");
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert!(!receipt.tx_hash.is_empty());
        assert_eq!(
            harness
                .rpc_state
                .get_ledger_entries_calls
                .load(Ordering::SeqCst),
            1
        );
        assert_eq!(harness.rpc_state.simulate_calls.load(Ordering::SeqCst), 1);
        samples_ms.push(elapsed_ms);
    }

    samples_ms.sort_by(|a, b| a.total_cmp(b));
    let median_ms = samples_ms[samples_ms.len() / 2];
    eprintln!(
        "bench_relayer_phase1_latency (40ms mock RTT, 5 runs): samples_ms={samples_ms:?}, median_ms={median_ms:.2}"
    );
    assert!(
        median_ms < 75.0,
        "expected overlapped Phase 1 (~40ms) well below sequential floor (>=80ms), observed median_ms={median_ms:.2}"
    );
}
