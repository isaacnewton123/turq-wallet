//! Concurrency, latency regression, and fallback-semantics tests for
//! `AppState::fetch_account_snapshot` and `StellarRpcClient::read_turq_account_policy`.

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
    ContractDataDurability, ContractDataEntry, ContractExecutable, ExtensionPoint, Hash,
    HostFunction, LedgerEntryData, LedgerKey, Limits, OperationBody, ReadXdr, ScAddress, ScMap,
    ScMapEntry, ScSymbol, ScVal, ScVec, SorobanTransactionData, TransactionEnvelope, WriteXdr,
};
use tempfile::TempDir;
use tokio::sync::{Barrier, RwLock};
use turq_server::{build_router, config::ServerConfig, tx_builder::i128_to_scval, AppState};
use turq_types::{NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET};

#[derive(Clone, Debug)]
struct MockRpcBehavior {
    deployed: bool,
    populate_instance_storage: bool,
    forbid_policy_simulations: bool,
    chain_is_frozen: bool,
    chain_max_per_tx: Option<i128>,
    xlm_balance: i128,
    usdc_balance: i128,
    base_delay: Duration,
    xlm_extra_delay: Duration,
    simulate_barrier: Option<Arc<Barrier>>,
    fail_is_frozen: bool,
    fail_get_max_per_tx: bool,
    fail_xlm_balance: bool,
    fail_usdc_balance: bool,
}

impl Default for MockRpcBehavior {
    fn default() -> Self {
        Self {
            deployed: true,
            populate_instance_storage: true,
            forbid_policy_simulations: false,
            chain_is_frozen: false,
            chain_max_per_tx: Some(500_000_000),
            xlm_balance: 1_234_500_000,
            usdc_balance: 250_000_000,
            base_delay: Duration::from_millis(0),
            xlm_extra_delay: Duration::from_millis(0),
            simulate_barrier: None,
            fail_is_frozen: false,
            fail_get_max_per_tx: false,
            fail_xlm_balance: false,
            fail_usdc_balance: false,
        }
    }
}

struct MockRpcState {
    behavior: RwLock<MockRpcBehavior>,
    total_calls: AtomicUsize,
    policy_sim_calls: AtomicUsize,
    in_flight: AtomicUsize,
    max_in_flight: AtomicUsize,
}

impl MockRpcState {
    fn new(behavior: MockRpcBehavior) -> Self {
        Self {
            behavior: RwLock::new(behavior),
            total_calls: AtomicUsize::new(0),
            policy_sim_calls: AtomicUsize::new(0),
            in_flight: AtomicUsize::new(0),
            max_in_flight: AtomicUsize::new(0),
        }
    }

    fn reset_metrics(&self) {
        self.total_calls.store(0, Ordering::SeqCst);
        self.policy_sim_calls.store(0, Ordering::SeqCst);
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

fn sc_address_to_str(addr: &ScAddress) -> Option<String> {
    match addr {
        ScAddress::Contract(c) => Some(
            stellar_strkey::Contract(c.0 .0)
                .to_string()
                .as_str()
                .to_owned(),
        ),
        ScAddress::Account(stellar_xdr::AccountId(
            stellar_xdr::PublicKey::PublicKeyTypeEd25519(u),
        )) => Some(
            stellar_strkey::ed25519::PublicKey(u.0)
                .to_string()
                .as_str()
                .to_owned(),
        ),
        _ => None,
    }
}

fn mock_data_key(variant: &str) -> ScVal {
    ScVal::Vec(Some(ScVec(
        vec![ScVal::Symbol(ScSymbol(variant.try_into().expect("sym")))]
            .try_into()
            .expect("ScVec"),
    )))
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
        "getLedgerEntries" => {
            let keys = req
                .params
                .get("keys")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut entries = Vec::new();
            if cfg.deployed {
                for key_val in keys {
                    let Some(key_b64) = key_val.as_str() else {
                        continue;
                    };
                    if let Ok(LedgerKey::ContractData(cd_key)) =
                        LedgerKey::from_xdr_base64(key_b64, Limits::none())
                    {
                        let storage = if cfg.populate_instance_storage {
                            let mut map_entries = vec![ScMapEntry {
                                key: mock_data_key("Frozen"),
                                val: ScVal::Bool(cfg.chain_is_frozen),
                            }];
                            if let Some(cap) = cfg.chain_max_per_tx {
                                map_entries.push(ScMapEntry {
                                    key: mock_data_key("MaxPerTx"),
                                    val: i128_to_scval(cap),
                                });
                            }
                            Some(ScMap(map_entries.try_into().expect("ScMap")))
                        } else {
                            None
                        };
                        let entry = LedgerEntryData::ContractData(ContractDataEntry {
                            ext: ExtensionPoint::V0,
                            contract: cd_key.contract,
                            key: ScVal::LedgerKeyContractInstance,
                            durability: ContractDataDurability::Persistent,
                            val: ScVal::ContractInstance(stellar_xdr::ScContractInstance {
                                executable: ContractExecutable::Wasm(Hash([9u8; 32])),
                                storage,
                            }),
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
            Ok(json!({
                "entries": entries,
                "latestLedger": 50_000
            }))
        }
        "simulateTransaction" => {
            if let Some(barrier) = &cfg.simulate_barrier {
                barrier.wait().await;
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
            let op = v1.tx.operations.first().expect("operation");
            let OperationBody::InvokeHostFunction(ihf) = &op.body else {
                panic!("expected InvokeHostFunction");
            };
            let HostFunction::InvokeContract(invoke) = &ihf.host_function else {
                panic!("expected InvokeContract");
            };
            let target = sc_address_to_str(&invoke.contract_address).expect("contract address");
            let method = String::from_utf8_lossy(invoke.function_name.0.as_slice()).to_string();

            let sim_res: Result<ScVal, (i64, String)> = match method.as_str() {
                "is_frozen" => {
                    rpc_state.policy_sim_calls.fetch_add(1, Ordering::SeqCst);
                    assert!(
                        !cfg.forbid_policy_simulations,
                        "unexpected is_frozen simulation when instance storage policy is populated"
                    );
                    if cfg.fail_is_frozen {
                        Err((-32000, "injected is_frozen RPC failure".to_owned()))
                    } else {
                        Ok(ScVal::Bool(cfg.chain_is_frozen))
                    }
                }
                "get_max_per_tx" => {
                    rpc_state.policy_sim_calls.fetch_add(1, Ordering::SeqCst);
                    assert!(
                        !cfg.forbid_policy_simulations,
                        "unexpected get_max_per_tx simulation when instance storage policy is populated"
                    );
                    if cfg.fail_get_max_per_tx {
                        Err((-32000, "injected get_max_per_tx RPC failure".to_owned()))
                    } else {
                        Ok(cfg.chain_max_per_tx.map_or(ScVal::Void, i128_to_scval))
                    }
                }
                "balance" if target == NATIVE_XLM_SAC_TESTNET => {
                    if !cfg.xlm_extra_delay.is_zero() {
                        tokio::time::sleep(cfg.xlm_extra_delay).await;
                    }
                    if cfg.fail_xlm_balance {
                        Err((-32000, "injected XLM balance RPC failure".to_owned()))
                    } else {
                        Ok(i128_to_scval(cfg.xlm_balance))
                    }
                }
                "balance" if target == USDC_SAC_TESTNET => {
                    if cfg.fail_usdc_balance {
                        Err((-32000, "injected USDC balance RPC failure".to_owned()))
                    } else {
                        Ok(i128_to_scval(cfg.usdc_balance))
                    }
                }
                other => Err((-32601, format!("unexpected contract call {target}.{other}"))),
            };

            sim_res.map(|ret_val| {
                let ret_b64 = ret_val.to_xdr_base64(Limits::none()).expect("scval xdr");
                let tx_data = SorobanTransactionData::default()
                    .to_xdr_base64(Limits::none())
                    .expect("tx_data");
                json!({
                    "latestLedger": 50_000,
                    "minResourceFee": "100000",
                    "transactionData": tx_data,
                    "results": [{
                        "xdr": ret_b64,
                        "auth": []
                    }]
                })
            })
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

struct SnapshotHarness {
    base_url: String,
    state: Arc<AppState>,
    rpc_state: Arc<MockRpcState>,
    http: reqwest::Client,
    _tmp: TempDir,
}

async fn spawn_snapshot_harness(behavior: MockRpcBehavior) -> SnapshotHarness {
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
            .join("turq-snapshot-test.db")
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

    SnapshotHarness {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        state,
        rpc_state,
        http: reqwest::Client::new(),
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
async fn deployed_account_with_instance_storage_skips_policy_simulations() {
    let rtt = Duration::from_millis(25);
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        populate_instance_storage: true,
        forbid_policy_simulations: true,
        chain_is_frozen: true,
        chain_max_per_tx: Some(750_000_000),
        xlm_balance: 2_500_000_000,
        usdc_balance: 400_000_000,
        base_delay: rtt,
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x10);
    let pk_hex = "aa".repeat(32);
    harness
        .state
        .db
        .upsert_wallet(&c_address, &pk_hex)
        .await
        .expect("upsert wallet");

    // 1. REST GET /api/v1/accounts/{c_address} uses 3 RPC calls (1 getLedgerEntries + 2 balance sims).
    harness.rpc_state.reset_metrics();
    let resp: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("GET account")
        .json()
        .await
        .expect("json");

    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
    assert_eq!(harness.rpc_state.policy_sim_calls.load(Ordering::SeqCst), 0);
    assert!(
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst) >= 2,
        "expected both SAC balance simulations to overlap in flight, observed max_in_flight={}",
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst)
    );
    assert_eq!(resp["c_address"], c_address);
    assert_eq!(resp["deployed"], true);
    assert_eq!(resp["is_frozen"], true);
    assert_eq!(resp["max_per_tx_stroops"], "750000000");
    assert_eq!(resp["ml_dsa_public_key_hex"], pk_hex);
    let balances = resp["balances"].as_array().expect("balances array");
    assert_eq!(balances.len(), 2);
    assert_eq!(balances[0]["asset"], "XLM");
    assert_eq!(balances[0]["amount_stroops"], "2500000000");
    assert_eq!(balances[1]["asset"], "USDC");
    assert_eq!(balances[1]["amount_stroops"], "400000000");

    // 2. fetch_wallet_overview also completes in 3 RPC calls with zero policy simulations,
    // and preserves local SQLite freeze OR-semantics + absent MaxPerTx -> None.
    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.chain_is_frozen = false;
        cfg.chain_max_per_tx = None;
    }
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, true, Some("local emergency freeze"))
        .await
        .expect("freeze wallet locally");

    harness.rpc_state.reset_metrics();
    let overview = harness
        .state
        .fetch_wallet_overview(&c_address)
        .await
        .expect("overview");
    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
    assert_eq!(harness.rpc_state.policy_sim_calls.load(Ordering::SeqCst), 0);
    assert!(overview.deployed);
    assert!(overview.is_frozen);
    assert_eq!(overview.balances.len(), 2);
    assert_eq!(overview.balances[0].asset, "XLM");
    assert_eq!(overview.balances[1].asset, "USDC");

    // Confirm REST returns null max_per_tx_stroops when DataKey::MaxPerTx is absent in storage.
    harness.rpc_state.reset_metrics();
    let resp_no_cap: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("GET account no cap")
        .json()
        .await
        .expect("json");
    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
    assert_eq!(harness.rpc_state.policy_sim_calls.load(Ordering::SeqCst), 0);
    assert_eq!(resp_no_cap["is_frozen"], true);
    assert!(resp_no_cap["max_per_tx_stroops"].is_null());
}

#[tokio::test]
async fn deployed_account_snapshot_runs_policy_and_balance_rpcs_concurrently() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        populate_instance_storage: false,
        chain_is_frozen: true,
        chain_max_per_tx: Some(750_000_000),
        xlm_balance: 2_500_000_000,
        usdc_balance: 400_000_000,
        simulate_barrier: Some(Arc::new(Barrier::new(4))),
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x11);
    let pk_hex = "ab".repeat(32);
    harness
        .state
        .db
        .upsert_wallet(&c_address, &pk_hex)
        .await
        .expect("upsert wallet");

    harness.rpc_state.reset_metrics();
    let resp: Value = tokio::time::timeout(
        Duration::from_secs(5),
        harness
            .http
            .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
            .send(),
    )
    .await
    .expect("all 4 phase-2 simulations must run concurrently and release the 4-party barrier")
    .expect("GET account")
    .json()
    .await
    .expect("json");

    // 5 total RPCs: 1 deployment check + 4 concurrent simulations (is_frozen, get_max_per_tx, XLM, USDC).
    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 5);
    assert!(
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst) >= 4,
        "expected all 4 phase-2 simulations to overlap in flight, observed max_in_flight={}",
        harness.rpc_state.max_in_flight.load(Ordering::SeqCst)
    );

    assert_eq!(resp["c_address"], c_address);
    assert_eq!(resp["deployed"], true);
    assert_eq!(resp["is_frozen"], true);
    assert_eq!(resp["max_per_tx_stroops"], "750000000");
    assert_eq!(resp["ml_dsa_public_key_hex"], pk_hex);

    let balances = resp["balances"].as_array().expect("balances array");
    assert_eq!(balances.len(), 2);
    assert_eq!(balances[0]["asset"], "XLM");
    assert_eq!(balances[0]["amount_stroops"], "2500000000");
    assert_eq!(balances[1]["asset"], "USDC");
    assert_eq!(balances[1]["amount_stroops"], "400000000");
}

#[tokio::test]
async fn balance_ordering_is_deterministic_even_when_usdc_finishes_before_xlm() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        xlm_balance: 100_000_000,
        usdc_balance: 50_000_000,
        base_delay: Duration::from_millis(5),
        xlm_extra_delay: Duration::from_millis(45),
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x22);
    let overview = harness
        .state
        .fetch_wallet_overview(&c_address)
        .await
        .expect("overview");

    assert!(overview.deployed);
    assert_eq!(overview.balances.len(), 2);
    assert_eq!(overview.balances[0].asset, "XLM");
    assert_eq!(overview.balances[1].asset, "USDC");
}

#[tokio::test]
async fn undeployed_wallet_executes_only_deployment_check_and_preserves_local_freeze() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: false,
        chain_is_frozen: false,
        chain_max_per_tx: Some(999_000_000),
        xlm_balance: 1_000_000_000,
        usdc_balance: 1_000_000_000,
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x33);
    harness
        .state
        .db
        .upsert_wallet(&c_address, &"cd".repeat(32))
        .await
        .expect("upsert wallet");
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, true, Some("test local freeze"))
        .await
        .expect("freeze wallet");

    harness.rpc_state.reset_metrics();
    let resp: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("GET account")
        .json()
        .await
        .expect("json");

    assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 1);
    assert_eq!(resp["deployed"], false);
    assert_eq!(resp["is_frozen"], true);
    assert!(resp["max_per_tx_stroops"].is_null());
    assert_eq!(resp["balances"].as_array().expect("balances").len(), 0);
}

#[tokio::test]
async fn failed_policy_simulation_preserves_local_freeze_and_returns_balances() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        populate_instance_storage: false,
        chain_is_frozen: false,
        chain_max_per_tx: Some(999_000_000),
        xlm_balance: 300_000_000,
        usdc_balance: 150_000_000,
        fail_get_max_per_tx: true,
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x44);
    harness
        .state
        .db
        .upsert_wallet(&c_address, &"ef".repeat(32))
        .await
        .expect("upsert wallet");
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, true, Some("local freeze before rpc failure"))
        .await
        .expect("freeze wallet");

    // Case 1: get_max_per_tx fails while local wallet is frozen.
    let resp: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("GET account")
        .json()
        .await
        .expect("json");
    assert_eq!(resp["deployed"], true);
    assert_eq!(resp["is_frozen"], true);
    assert!(resp["max_per_tx_stroops"].is_null());
    let balances = resp["balances"].as_array().expect("balances");
    assert_eq!(balances.len(), 2);
    assert_eq!(balances[0]["asset"], "XLM");
    assert_eq!(balances[1]["asset"], "USDC");

    // Case 2: is_frozen fails while local wallet is unfrozen.
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, false, Some("unfreeze"))
        .await
        .expect("unfreeze wallet");
    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.fail_get_max_per_tx = false;
        cfg.fail_is_frozen = true;
    }

    let resp2: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("GET account")
        .json()
        .await
        .expect("json");
    assert_eq!(resp2["deployed"], true);
    assert_eq!(resp2["is_frozen"], false);
    assert!(resp2["max_per_tx_stroops"].is_null());
    assert_eq!(resp2["balances"].as_array().expect("balances").len(), 2);
}

#[tokio::test]
async fn failed_xlm_read_omits_xlm_and_keeps_positive_usdc() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        xlm_balance: 500_000_000,
        usdc_balance: 250_000_000,
        fail_xlm_balance: true,
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x55);
    let overview = harness
        .state
        .fetch_wallet_overview(&c_address)
        .await
        .expect("overview");

    assert_eq!(overview.balances.len(), 1);
    assert_eq!(overview.balances[0].asset, "USDC");
    assert_eq!(overview.balances[0].amount_stroops.as_i128(), 250_000_000);
}

#[tokio::test]
async fn zero_or_failed_usdc_read_omits_usdc_and_keeps_xlm() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        xlm_balance: 800_000_000,
        usdc_balance: 0,
        fail_usdc_balance: false,
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x66);
    let overview_zero = harness
        .state
        .fetch_wallet_overview(&c_address)
        .await
        .expect("overview zero usdc");
    assert_eq!(overview_zero.balances.len(), 1);
    assert_eq!(overview_zero.balances[0].asset, "XLM");
    assert_eq!(
        overview_zero.balances[0].amount_stroops.as_i128(),
        800_000_000
    );

    {
        let mut cfg = harness.rpc_state.behavior.write().await;
        cfg.usdc_balance = 500_000_000;
        cfg.fail_usdc_balance = true;
    }

    let overview_err = harness
        .state
        .fetch_wallet_overview(&c_address)
        .await
        .expect("overview failed usdc");
    assert_eq!(overview_err.balances.len(), 1);
    assert_eq!(overview_err.balances[0].asset, "XLM");
    assert_eq!(
        overview_err.balances[0].amount_stroops.as_i128(),
        800_000_000
    );
}

#[tokio::test]
async fn bench_account_snapshot_25ms_mock_rtt() {
    let harness = spawn_snapshot_harness(MockRpcBehavior {
        deployed: true,
        populate_instance_storage: true,
        forbid_policy_simulations: true,
        chain_is_frozen: false,
        chain_max_per_tx: Some(500_000_000),
        xlm_balance: 1_000_000_000,
        usdc_balance: 250_000_000,
        base_delay: Duration::from_millis(25),
        ..MockRpcBehavior::default()
    })
    .await;

    let c_address = test_c_address(0x77);
    harness
        .state
        .db
        .upsert_wallet(&c_address, &"12".repeat(32))
        .await
        .expect("upsert wallet");

    let mut samples_ms = Vec::with_capacity(5);
    for _ in 0..5 {
        harness.rpc_state.reset_metrics();
        let started = Instant::now();
        let overview = harness
            .state
            .fetch_wallet_overview(&c_address)
            .await
            .expect("overview");
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert!(overview.deployed);
        assert!(!overview.is_frozen);
        assert_eq!(overview.balances.len(), 2);
        assert_eq!(overview.balances[0].asset, "XLM");
        assert_eq!(overview.balances[0].amount_stroops.as_i128(), 1_000_000_000);
        assert_eq!(overview.balances[1].asset, "USDC");
        assert_eq!(overview.balances[1].amount_stroops.as_i128(), 250_000_000);
        assert_eq!(harness.rpc_state.total_calls.load(Ordering::SeqCst), 3);
        assert_eq!(harness.rpc_state.policy_sim_calls.load(Ordering::SeqCst), 0);
        samples_ms.push(elapsed_ms);
    }

    samples_ms.sort_by(|a, b| a.total_cmp(b));
    let median_ms = samples_ms[samples_ms.len() / 2];
    eprintln!(
        "bench_account_snapshot (25ms mock RTT, 5 runs, 3 RPC calls / 2 sims): samples_ms={samples_ms:?}, median_ms={median_ms:.2}"
    );
    assert!(
        median_ms < 100.0,
        "expected 2-RTT parallel median well below sequential 5-RTT (~125-153ms), got {median_ms:.2}ms"
    );
}
