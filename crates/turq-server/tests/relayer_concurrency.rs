//! Concurrency, latency regression, and ledger-reset fallback tests for
//! `Relayer::submit_validated_xdr_internal`.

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
use serde::Deserialize;
use serde_json::{json, Value};
use stellar_xdr::{
    AccountEntry, AccountEntryExt, LedgerEntryData, LedgerKey, Limits, ReadXdr, ScVal,
    SequenceNumber, SorobanTransactionData, String32, Thresholds, TransactionEnvelope, WriteXdr,
};
use tempfile::TempDir;
use tokio::sync::{Barrier, RwLock};
use turq_server::{config::ServerConfig, AppState};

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
    in_flight: AtomicUsize,
    max_in_flight: AtomicUsize,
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
            in_flight: AtomicUsize::new(0),
            max_in_flight: AtomicUsize::new(0),
        }
    }

    fn reset_metrics(&self) {
        self.get_ledger_entries_calls.store(0, Ordering::SeqCst);
        self.simulate_calls.store(0, Ordering::SeqCst);
        self.friendbot_calls.store(0, Ordering::SeqCst);
        self.send_tx_calls.store(0, Ordering::SeqCst);
        self.in_flight.store(0, Ordering::SeqCst);
        self.max_in_flight.store(0, Ordering::SeqCst);
    }
}

struct InFlightGuard {
    state: Arc<MockRelayerRpcState>,
}

impl InFlightGuard {
    fn enter(state: Arc<MockRelayerRpcState>) -> Self {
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

#[derive(Deserialize)]
struct FriendbotQuery {
    addr: String,
}

fn account_id_to_g_address(account_id: &stellar_xdr::AccountId) -> Option<String> {
    match account_id {
        stellar_xdr::AccountId(stellar_xdr::PublicKey::PublicKeyTypeEd25519(u)) => Some(
            stellar_strkey::ed25519::PublicKey(u.0)
                .to_string()
                .as_str()
                .to_owned(),
        ),
    }
}

fn muxed_source_to_g_address(muxed: &stellar_xdr::MuxedAccount) -> Option<String> {
    match muxed {
        stellar_xdr::MuxedAccount::Ed25519(u) => Some(
            stellar_strkey::ed25519::PublicKey(u.0)
                .to_string()
                .as_str()
                .to_owned(),
        ),
        stellar_xdr::MuxedAccount::MuxedEd25519(m) => Some(
            stellar_strkey::ed25519::PublicKey(m.ed25519.0)
                .to_string()
                .as_str()
                .to_owned(),
        ),
    }
}

async fn mock_friendbot_handler(
    State(rpc_state): State<Arc<MockRelayerRpcState>>,
    Query(q): Query<FriendbotQuery>,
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
    Json(req): Json<RpcReq>,
) -> impl IntoResponse {
    let cfg = rpc_state.behavior.read().await.clone();

    let result: Result<Value, (i64, String)> = match req.method.as_str() {
        "getLedgerEntries" => {
            let _guard = InFlightGuard::enter(rpc_state.clone());
            rpc_state
                .get_ledger_entries_calls
                .fetch_add(1, Ordering::SeqCst);

            if let Some(barrier) = &cfg.phase1_barrier {
                barrier.wait().await;
            }
            if !cfg.phase1_delay.is_zero() {
                tokio::time::sleep(cfg.phase1_delay).await;
            }

            let keys = req
                .params
                .get("keys")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let accounts = rpc_state.classic_accounts.read().await;
            let mut entries = Vec::new();
            for key_val in keys {
                let Some(key_b64) = key_val.as_str() else {
                    continue;
                };
                if let Ok(LedgerKey::Account(acct_key)) =
                    LedgerKey::from_xdr_base64(key_b64, Limits::none())
                {
                    if let Some(g_addr) = account_id_to_g_address(&acct_key.account_id) {
                        if let Some(&seq) = accounts.get(&g_addr) {
                            let entry = LedgerEntryData::Account(AccountEntry {
                                account_id: acct_key.account_id,
                                balance: 100_000_000_000,
                                seq_num: SequenceNumber(seq),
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
                                "lastModifiedLedgerSeq": 50_000
                            }));
                        }
                    }
                }
            }
            Ok(json!({
                "entries": entries,
                "latestLedger": 50_000
            }))
        }
        "simulateTransaction" => {
            let _guard = InFlightGuard::enter(rpc_state.clone());
            rpc_state.simulate_calls.fetch_add(1, Ordering::SeqCst);

            if let Some(barrier) = &cfg.phase1_barrier {
                barrier.wait().await;
            }
            if !cfg.phase1_delay.is_zero() {
                tokio::time::sleep(cfg.phase1_delay).await;
            }

            let tx_b64 = req
                .params
                .get("transaction")
                .and_then(Value::as_str)
                .expect("transaction xdr");
            let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
                .expect("decode envelope");
            let TransactionEnvelope::Tx(v1) = env else {
                panic!("expected v1 envelope");
            };
            let source_g =
                muxed_source_to_g_address(&v1.tx.source_account).expect("source g_address");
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
            let tx_b64 = req
                .params
                .get("transaction")
                .and_then(Value::as_str)
                .expect("transaction xdr");
            let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
                .expect("decode envelope");
            if let TransactionEnvelope::Tx(v1) = env {
                if let Some(source_g) = muxed_source_to_g_address(&v1.tx.source_account) {
                    if let Some(seq) = rpc_state.classic_accounts.write().await.get_mut(&source_g) {
                        *seq = v1.tx.seq_num.0;
                    }
                }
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

    match result {
        Ok(res) => Json(json!({ "jsonrpc": "2.0", "id": req.id, "result": res })),
        Err((code, message)) => Json(json!({
            "jsonrpc": "2.0",
            "id": req.id,
            "error": { "code": code, "message": message }
        })),
    }
}

struct RelayerHarness {
    state: Arc<AppState>,
    rpc_state: Arc<MockRelayerRpcState>,
    _tmp: TempDir,
}

async fn spawn_relayer_harness(behavior: MockRelayerRpcBehavior) -> RelayerHarness {
    let rpc_state = Arc::new(MockRelayerRpcState::new(behavior));
    let rpc_app = Router::new()
        .route("/rpc", post(mock_relayer_rpc_handler))
        .route("/friendbot", get(mock_friendbot_handler))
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
            .join("turq-relayer-concurrency.db")
            .to_string_lossy()
            .into_owned(),
        relayer_key_path: tmp.path().join("relayer.key"),
        stellar_rpc_url: format!("http://127.0.0.1:{}/rpc", rpc_addr.port()),
        stellar_horizon_url: format!("http://127.0.0.1:{}", rpc_addr.port()),
        friendbot_url: Some(format!("http://127.0.0.1:{}/friendbot", rpc_addr.port())),
        wallet_web_url: "http://localhost:3000".to_owned(),
        ..ServerConfig::default()
    };

    let state = AppState::initialize(cfg).await.expect("AppState init");
    RelayerHarness {
        state,
        rpc_state,
        _tmp: tmp,
    }
}

fn test_c_address(seed: u8) -> String {
    stellar_strkey::Contract([seed; 32])
        .to_string()
        .as_str()
        .to_owned()
}

#[tokio::test]
async fn steady_state_overlaps_sequence_lookup_and_simulation_with_barrier() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior::default()).await;
    let c_addr = test_c_address(0x11);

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
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst) >= 2,
        "expected getLedgerEntries and simulateTransaction to overlap in flight, observed max_in_flight={}",
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst)
    );
}

#[tokio::test]
async fn cold_start_funds_relayer_before_simulation() {
    let harness = spawn_relayer_harness(MockRelayerRpcBehavior {
        fail_sim_when_account_absent: true,
        ..MockRelayerRpcBehavior::default()
    })
    .await;
    let c_addr = test_c_address(0x22);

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
    let c_addr = test_c_address(0x33);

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
    let c_addr = test_c_address(0x44);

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
    assert!(
        err.to_string().contains("contract trap"),
        "unexpected error: {err}"
    );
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
    let c_addr = test_c_address(0x55);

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
