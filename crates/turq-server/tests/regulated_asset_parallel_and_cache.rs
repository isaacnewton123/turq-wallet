//! Deterministic regression tests for overlapped/parallel regulated-asset checks
//! in `AppState::propose_contract_call_action` and negative caching in
//! `ClassicAuditor::is_sac_regulated_asset`.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::{
    extract::Path,
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use stellar_strkey::{ed25519::PublicKey as StrkeyEd25519, Contract as StrkeyContract, Strkey};
use stellar_xdr::{
    AccountEntry, AccountEntryExt, ContractId, Hash, HostFunction, InvokeContractArgs,
    LedgerEntryData, LedgerKey, Limits, OperationBody, ReadXdr, ScAddress, ScSymbol, ScVal,
    SequenceNumber, SorobanAddressCredentials, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
    SorobanTransactionData, Thresholds, TransactionEnvelope, WriteXdr,
};
use tempfile::TempDir;
use tokio::sync::{Barrier, Mutex};
use turq_server::{
    auditor::ClassicAuditor,
    config::ServerConfig,
    db::{AuthenticatedToken, NewScopedTokenParams},
    stellar_rpc::StellarRpcClient,
    tx_builder::{i128_to_scval, sc_address_to_strkey, strkey_to_sc_address},
    AppState,
};
use turq_types::{
    ContractCallArg, McpErrorCode, ProposeContractCallInput, RiskFlag, StroopAmount, TokenScope,
    NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
};

fn c_addr(seed: u16) -> String {
    let mut bytes = [0u8; 32];
    bytes[0] = (seed & 0xff) as u8;
    bytes[1] = (seed >> 8) as u8;
    bytes[31] = 0xA5;
    Strkey::Contract(StrkeyContract(bytes))
        .to_string()
        .as_str()
        .to_owned()
}

fn g_addr(seed: u8) -> String {
    Strkey::PublicKeyEd25519(StrkeyEd25519([seed; 32]))
        .to_string()
        .as_str()
        .to_owned()
}

fn sc_addr(strkey: &str) -> ScVal {
    ScVal::Address(strkey_to_sc_address(strkey).expect("valid strkey"))
}

fn make_invocation(
    contract_id: &str,
    method: &str,
    args: Vec<ScVal>,
    sub_invocations: Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    let ScAddress::Contract(cid) = strkey_to_sc_address(contract_id).expect("contract addr") else {
        panic!("expected contract address");
    };
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: ScAddress::Contract(cid),
            function_name: ScSymbol(method.as_bytes().to_vec().try_into().unwrap()),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: sub_invocations.try_into().unwrap(),
    }
}

fn make_auth_entry(
    wallet_c: &str,
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: strkey_to_sc_address(wallet_c).expect("wallet addr"),
            nonce: 1,
            signature_expiration_ledger: 1200,
            signature: ScVal::Void,
        }),
        root_invocation,
    }
}

#[derive(Clone)]
enum AdminReply {
    ScVal(ScVal),
    SimError(String),
    Http500,
}

#[derive(Default)]
struct MockRpcState {
    admin_replies: HashMap<String, AdminReply>,
    admin_delays: HashMap<String, Duration>,
    default_admin_delay: Option<Duration>,
    admin_calls_by_contract: HashMap<String, usize>,
    total_admin_calls: usize,
    total_sim_calls: usize,
    sim_barrier: Option<Arc<Barrier>>,
    fail_non_admin_sim: bool,
    recorded_auth_by_method: HashMap<String, Vec<SorobanAuthorizationEntry>>,
    admin_in_flight: Arc<AtomicUsize>,
    max_admin_in_flight: Arc<AtomicUsize>,
    sim_in_flight: Arc<AtomicUsize>,
    max_sim_in_flight: Arc<AtomicUsize>,
}

struct InFlightGuard {
    counter: Arc<AtomicUsize>,
}

impl InFlightGuard {
    fn enter(counter: Arc<AtomicUsize>, max: &AtomicUsize) -> Self {
        let cur = counter.fetch_add(1, Ordering::SeqCst) + 1;
        max.fetch_max(cur, Ordering::SeqCst);
        Self { counter }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Default)]
struct MockHorizonState {
    regulated_issuers: HashSet<String>,
    return_invalid_json_once: HashSet<String>,
    account_calls: usize,
}

async fn spawn_mock_rpc(state: Arc<Mutex<MockRpcState>>) -> (String, tokio::task::JoinHandle<()>) {
    let app = Router::new().route(
        "/",
        post(move |Json(req): Json<Value>| {
            let state = Arc::clone(&state);
            async move {
                let id = req["id"].clone();
                let method = req["method"].as_str().unwrap_or_default();
                match method {
                    "getLatestLedger" => (
                        StatusCode::OK,
                        Json(json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "id": "ledger", "protocolVersion": 30, "sequence": 1000 }
                        })),
                    )
                        .into_response(),
                    "getLedgerEntries" => {
                        let key_b64 = req["params"]["keys"][0].as_str().unwrap_or_default();
                        let key = LedgerKey::from_xdr_base64(key_b64, Limits::none())
                            .expect("ledger key");
                        let LedgerKey::Account(acct_key) = key else {
                            return (
                                StatusCode::OK,
                                Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": { "entries": [], "latestLedger": 1000 }
                                })),
                            )
                                .into_response();
                        };
                        let entry = LedgerEntryData::Account(AccountEntry {
                            account_id: acct_key.account_id,
                            balance: 100_000_000_000,
                            seq_num: SequenceNumber(10),
                            num_sub_entries: 0,
                            inflation_dest: None,
                            flags: 0,
                            home_domain: Default::default(),
                            thresholds: Thresholds([1, 0, 0, 0]),
                            signers: Default::default(),
                            ext: AccountEntryExt::V0,
                        });
                        (
                            StatusCode::OK,
                            Json(json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "entries": [{
                                        "key": key_b64,
                                        "xdr": entry.to_xdr_base64(Limits::none()).unwrap(),
                                        "lastModifiedLedgerSeq": 999
                                    }],
                                    "latestLedger": 1000
                                }
                            })),
                        )
                            .into_response()
                    }
                    "simulateTransaction" => {
                        let tx_b64 = req["params"]["transaction"].as_str().unwrap();
                        let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
                            .expect("tx env");
                        let TransactionEnvelope::Tx(v1) = env else {
                            panic!("expected v1 tx");
                        };
                        let OperationBody::InvokeHostFunction(ref ihf) = v1.tx.operations[0].body
                        else {
                            panic!("expected InvokeHostFunction");
                        };
                        let HostFunction::InvokeContract(ref invoke) = ihf.host_function else {
                            panic!("expected InvokeContract");
                        };
                        let contract = sc_address_to_strkey(&invoke.contract_address).unwrap();
                        let fn_name =
                            std::str::from_utf8(invoke.function_name.0.as_slice()).unwrap();

                        let (sim_in_flight, max_sim_in_flight, barrier) = {
                            let mut guard = state.lock().await;
                            guard.total_sim_calls += 1;
                            (
                                Arc::clone(&guard.sim_in_flight),
                                Arc::clone(&guard.max_sim_in_flight),
                                guard.sim_barrier.clone(),
                            )
                        };
                        let _sim_guard = InFlightGuard::enter(sim_in_flight, &max_sim_in_flight);

                        if let Some(b) = barrier {
                            b.wait().await;
                        }

                        if fn_name == "admin" {
                            let (admin_in_flight, max_admin_in_flight, reply, delay) = {
                                let mut guard = state.lock().await;
                                guard.total_admin_calls += 1;
                                *guard
                                    .admin_calls_by_contract
                                    .entry(contract.clone())
                                    .or_insert(0) += 1;
                                let reply = guard
                                    .admin_replies
                                    .get(&contract)
                                    .cloned()
                                    .unwrap_or(AdminReply::ScVal(ScVal::Void));
                                let delay = guard
                                    .admin_delays
                                    .get(&contract)
                                    .copied()
                                    .or(guard.default_admin_delay);
                                (
                                    Arc::clone(&guard.admin_in_flight),
                                    Arc::clone(&guard.max_admin_in_flight),
                                    reply,
                                    delay,
                                )
                            };
                            let _admin_guard =
                                InFlightGuard::enter(admin_in_flight, &max_admin_in_flight);
                            if let Some(d) = delay {
                                tokio::time::sleep(d).await;
                            }
                            return match reply {
                                AdminReply::Http500 => {
                                    (StatusCode::INTERNAL_SERVER_ERROR, "transient rpc failure")
                                        .into_response()
                                }
                                AdminReply::SimError(err_msg) => (
                                    StatusCode::OK,
                                    Json(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "error": err_msg,
                                            "latestLedger": 1000
                                        }
                                    })),
                                )
                                    .into_response(),
                                AdminReply::ScVal(val) => (
                                    StatusCode::OK,
                                    Json(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "results": [{
                                                "xdr": val.to_xdr_base64(Limits::none()).unwrap(),
                                                "auth": []
                                            }],
                                            "transactionData": SorobanTransactionData::default().to_xdr_base64(Limits::none()).unwrap(),
                                            "minResourceFee": "1000",
                                            "latestLedger": 1000
                                        }
                                    })),
                                )
                                    .into_response(),
                            };
                        }

                        let (fail_sim, custom_auth) = {
                            let guard = state.lock().await;
                            (
                                guard.fail_non_admin_sim,
                                guard.recorded_auth_by_method.get(fn_name).cloned(),
                            )
                        };
                        if fail_sim {
                            return (
                                StatusCode::OK,
                                Json(json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "error": "HostError: Error(Contract, #1)",
                                        "latestLedger": 1000
                                    }
                                })),
                            )
                                .into_response();
                        }

                        let auth_entries = custom_auth.unwrap_or_else(|| {
                            vec![SorobanAuthorizationEntry {
                                credentials: SorobanCredentials::Address(
                                    SorobanAddressCredentials {
                                        address: ScAddress::Contract(ContractId(Hash([80; 32]))),
                                        nonce: 1,
                                        signature_expiration_ledger: 1200,
                                        signature: ScVal::Void,
                                    },
                                ),
                                root_invocation: SorobanAuthorizedInvocation {
                                    function: SorobanAuthorizedFunction::ContractFn(invoke.clone()),
                                    sub_invocations: Vec::new().try_into().unwrap(),
                                },
                            }]
                        });
                        let auth_b64: Vec<String> = auth_entries
                            .iter()
                            .map(|e| e.to_xdr_base64(Limits::none()).unwrap())
                            .collect();
                        (
                            StatusCode::OK,
                            Json(json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "results": [{
                                        "xdr": ScVal::Void.to_xdr_base64(Limits::none()).unwrap(),
                                        "auth": auth_b64
                                    }],
                                    "transactionData": SorobanTransactionData::default().to_xdr_base64(Limits::none()).unwrap(),
                                    "minResourceFee": "1000",
                                    "latestLedger": 1000
                                }
                            })),
                        )
                            .into_response()
                    }
                    other => panic!("unexpected RPC method: {other}"),
                }
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock rpc");
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{addr}"), handle)
}

async fn spawn_mock_horizon(
    state: Arc<Mutex<MockHorizonState>>,
) -> (String, tokio::task::JoinHandle<()>) {
    let app = Router::new().route(
        "/accounts/{id}",
        get(move |Path(acct): Path<String>| {
            let state = Arc::clone(&state);
            async move {
                let (invalid_json, is_regulated) = {
                    let mut guard = state.lock().await;
                    guard.account_calls += 1;
                    let invalid = guard.return_invalid_json_once.remove(&acct);
                    let reg = guard.regulated_issuers.contains(&acct);
                    (invalid, reg)
                };
                if invalid_json {
                    return (StatusCode::OK, "not-valid-json").into_response();
                }
                let flags = if is_regulated {
                    json!({
                        "auth_required": false,
                        "auth_revocable": true,
                        "auth_immutable": false,
                        "auth_clawback_enabled": false
                    })
                } else {
                    json!({})
                };
                (
                    StatusCode::OK,
                    Json(json!({
                        "subentry_count": 0,
                        "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                        "flags": flags,
                        "signers": [],
                        "balances": []
                    })),
                )
                    .into_response()
            }
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock horizon");
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{addr}"), handle)
}

async fn build_test_app_state(
    rpc_url: String,
    horizon_url: String,
    wallet_c: &str,
) -> (TempDir, Arc<AppState>, AuthenticatedToken) {
    let tmp = TempDir::new().expect("tempdir");
    let config = ServerConfig {
        db_path: ":memory:".to_owned(),
        relayer_key_path: tmp.path().join("relayer.key"),
        stellar_rpc_url: rpc_url,
        stellar_horizon_url: horizon_url,
        friendbot_url: None,
        ..ServerConfig::default()
    };

    let state = AppState::initialize(config).await.expect("init state");
    state
        .db
        .upsert_wallet(wallet_c, &"cd".repeat(turq_crypto::ML_DSA_65_PK_LEN))
        .await
        .expect("upsert wallet");

    let raw_token = "turq_tok_parallel_reg_test_token_0001";
    let token_hash = hex::encode(turq_crypto::hash_scoped_token(raw_token));
    state
        .db
        .create_scoped_token(
            NewScopedTokenParams {
                c_address: wallet_c.to_owned(),
                label: "Parallel Reg Test Agent".to_owned(),
                scopes: vec![TokenScope::ProposeContractCall],
                per_tx_limit_stroops: StroopAmount(500_000_000),
                daily_limit_stroops: StroopAmount(2_000_000_000),
                allowed_recipients: vec![],
                allowed_contracts: vec![],
                ttl_seconds: 3600,
            },
            &token_hash,
        )
        .await
        .expect("create token");
    let auth_token = state
        .db
        .authenticate_bearer_token(raw_token)
        .await
        .expect("auth token");
    (tmp, state, auth_token)
}

#[tokio::test]
async fn propose_contract_call_overlaps_top_level_regulated_check_and_simulation() {
    let wallet = c_addr(10);
    let top_sac = c_addr(11);
    let nested_sac = c_addr(12);
    let reg_issuer = g_addr(21);
    let recipient = g_addr(22);

    let rpc_state = Arc::new(Mutex::new(MockRpcState::default()));
    let horizon_state = Arc::new(Mutex::new(MockHorizonState::default()));

    {
        let mut rpc = rpc_state.lock().await;
        rpc.admin_replies
            .insert(top_sac.clone(), AdminReply::ScVal(sc_addr(&reg_issuer)));
        rpc.admin_replies
            .insert(nested_sac.clone(), AdminReply::ScVal(ScVal::Void));
        // Recorded auth includes BOTH top-level transfer and a nested transfer on `nested_sac`.
        rpc.recorded_auth_by_method.insert(
            "transfer".to_owned(),
            vec![make_auth_entry(
                &wallet,
                make_invocation(
                    &top_sac,
                    "transfer",
                    vec![
                        sc_addr(&wallet),
                        sc_addr(&recipient),
                        i128_to_scval(10_000_000),
                    ],
                    vec![make_invocation(
                        &nested_sac,
                        "transfer",
                        vec![
                            sc_addr(&wallet),
                            sc_addr(&recipient),
                            i128_to_scval(5_000_000),
                        ],
                        vec![],
                    )],
                ),
            )],
        );
        // 2-party barrier forces `is_sac_regulated_asset(top_sac)` and
        // `prepare_recording_proposal_with_auth(top_sac, "transfer")` to overlap;
        // sequential execution would deterministically time out.
        rpc.sim_barrier = Some(Arc::new(Barrier::new(2)));
    }
    horizon_state
        .lock()
        .await
        .regulated_issuers
        .insert(reg_issuer.clone());

    let (rpc_url, rpc_handle) = spawn_mock_rpc(Arc::clone(&rpc_state)).await;
    let (horizon_url, horizon_handle) = spawn_mock_horizon(Arc::clone(&horizon_state)).await;
    let (_tmp, state, auth_token) = build_test_app_state(rpc_url, horizon_url, &wallet).await;

    let transfer_input = ProposeContractCallInput {
        contract_id: top_sac.clone(),
        method: "transfer".to_owned(),
        args: vec![
            ContractCallArg {
                arg_type: "address".to_owned(),
                value: json!(&wallet),
            },
            ContractCallArg {
                arg_type: "address".to_owned(),
                value: json!(&recipient),
            },
            ContractCallArg {
                arg_type: "i128".to_owned(),
                value: json!("10000000"),
            },
        ],
        estimated_value_stroops: StroopAmount(10_000_000),
        reason: None,
    };

    let out = tokio::time::timeout(
        Duration::from_secs(5),
        state.propose_contract_call_action(&auth_token, &transfer_input),
    )
    .await
    .expect("top-level regulated check and Recording Mode simulation must overlap")
    .expect("proposal must succeed");

    assert!(
        out.risk_flags.contains(&RiskFlag::RegulatedAssetFlag),
        "regulated flag must be preserved"
    );
    {
        let rpc = rpc_state.lock().await;
        assert!(
            rpc.max_sim_in_flight.load(Ordering::SeqCst) >= 2,
            "expected >= 2 overlapping simulateTransaction calls"
        );
        assert_eq!(
            rpc.admin_calls_by_contract
                .get(&nested_sac)
                .copied()
                .unwrap_or(0),
            0,
            "nested regulated-asset probes must be skipped when top-level is already regulated"
        );
    }

    // Remove barrier and verify simulation error still fails without creating a proposal.
    {
        let mut rpc = rpc_state.lock().await;
        rpc.sim_barrier = None;
        rpc.fail_non_admin_sim = true;
    }
    let approvals_before = state
        .db
        .list_approvals_for_wallet(&wallet, None, 50)
        .await
        .expect("list approvals")
        .len();
    let err = state
        .propose_contract_call_action(&auth_token, &transfer_input)
        .await
        .expect_err("failed simulation must return error");
    assert_eq!(err.0, McpErrorCode::SimulationFailed);
    assert_eq!(err.1, "Stellar RPC Recording Mode simulation failed");
    let approvals_after = state
        .db
        .list_approvals_for_wallet(&wallet, None, 50)
        .await
        .expect("list approvals")
        .len();
    assert_eq!(approvals_before, approvals_after);

    // Native XLM SEP-41 call must skip top-level regulated-asset check.
    {
        let mut rpc = rpc_state.lock().await;
        rpc.fail_non_admin_sim = false;
        rpc.recorded_auth_by_method.insert(
            "transfer".to_owned(),
            vec![make_auth_entry(
                &wallet,
                make_invocation(
                    NATIVE_XLM_SAC_TESTNET,
                    "transfer",
                    vec![
                        sc_addr(&wallet),
                        sc_addr(&recipient),
                        i128_to_scval(10_000_000),
                    ],
                    vec![],
                ),
            )],
        );
    }
    let admin_calls_before = rpc_state.lock().await.total_admin_calls;
    let xlm_out = state
        .propose_contract_call_action(
            &auth_token,
            &ProposeContractCallInput {
                contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
                method: "transfer".to_owned(),
                args: transfer_input.args.clone(),
                estimated_value_stroops: StroopAmount(10_000_000),
                reason: None,
            },
        )
        .await
        .expect("native xlm contract call");
    assert!(!xlm_out.risk_flags.contains(&RiskFlag::RegulatedAssetFlag));
    assert_eq!(
        rpc_state.lock().await.total_admin_calls,
        admin_calls_before,
        "native XLM SEP-41 call must not invoke admin()"
    );

    rpc_handle.abort();
    horizon_handle.abort();
}

#[tokio::test]
async fn propose_contract_call_probes_nested_contracts_concurrently_bounded_with_early_exit() {
    let wallet = c_addr(30);
    let router_c = c_addr(31);
    let recipient = g_addr(32);

    // 10 unique non-native SEP-41 contracts (exceeds MAX_CONCURRENT_ISSUER_FETCHES = 8).
    let nested_tokens: Vec<String> = (100..110).map(c_addr).collect();

    let rpc_state = Arc::new(Mutex::new(MockRpcState::default()));
    let horizon_state = Arc::new(Mutex::new(MockHorizonState::default()));

    {
        let mut rpc = rpc_state.lock().await;
        rpc.default_admin_delay = Some(Duration::from_millis(80));
        let mut subs = Vec::new();
        for tok in &nested_tokens {
            subs.push(make_invocation(
                tok,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(1_000_000),
                ],
                vec![],
            ));
        }
        // Add a duplicate non-native token and native XLM to verify deduplication & filtering.
        subs.push(make_invocation(
            &nested_tokens[0],
            "transfer",
            vec![
                sc_addr(&wallet),
                sc_addr(&recipient),
                i128_to_scval(1_000_000),
            ],
            vec![],
        ));
        subs.push(make_invocation(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                sc_addr(&wallet),
                sc_addr(&recipient),
                i128_to_scval(1_000_000),
            ],
            vec![],
        ));
        rpc.recorded_auth_by_method.insert(
            "multi_swap".to_owned(),
            vec![make_auth_entry(
                &wallet,
                make_invocation(&router_c, "multi_swap", vec![sc_addr(&wallet)], subs),
            )],
        );
    }

    let (rpc_url, rpc_handle) = spawn_mock_rpc(Arc::clone(&rpc_state)).await;
    let (horizon_url, horizon_handle) = spawn_mock_horizon(Arc::clone(&horizon_state)).await;
    let (_tmp, state, auth_token) = build_test_app_state(rpc_url, horizon_url, &wallet).await;

    let out = state
        .propose_contract_call_action(
            &auth_token,
            &ProposeContractCallInput {
                contract_id: router_c.clone(),
                method: "multi_swap".to_owned(),
                args: vec![ContractCallArg {
                    arg_type: "address".to_owned(),
                    value: json!(&wallet),
                }],
                estimated_value_stroops: StroopAmount(12_000_000),
                reason: None,
            },
        )
        .await
        .expect("multi_swap proposal must succeed");
    assert!(!out.risk_flags.contains(&RiskFlag::RegulatedAssetFlag));

    {
        let rpc = rpc_state.lock().await;
        let max_conc = rpc.max_admin_in_flight.load(Ordering::SeqCst);
        assert!(
            max_conc >= 2,
            "nested regulated-asset probes must run concurrently, observed max_admin_in_flight={max_conc}"
        );
        assert!(
            max_conc <= 8,
            "nested regulated-asset probes must be bounded by MAX_CONCURRENT_ISSUER_FETCHES (8), observed {max_conc}"
        );
        assert_eq!(
            rpc.total_admin_calls, 10,
            "expected exactly 10 unique non-native admin() probes"
        );
    }

    // Early exit: 1 fast regulated contract among 12 slow non-regulated contracts.
    let fast_reg_token = c_addr(200);
    let fast_reg_issuer = g_addr(44);
    let slow_tokens: Vec<String> = (201..213).map(c_addr).collect();
    horizon_state
        .lock()
        .await
        .regulated_issuers
        .insert(fast_reg_issuer.clone());
    {
        let mut rpc = rpc_state.lock().await;
        rpc.default_admin_delay = None;
        rpc.admin_replies.insert(
            fast_reg_token.clone(),
            AdminReply::ScVal(sc_addr(&fast_reg_issuer)),
        );
        rpc.admin_delays
            .insert(fast_reg_token.clone(), Duration::from_millis(5));
        let mut subs = vec![make_invocation(
            &fast_reg_token,
            "transfer",
            vec![
                sc_addr(&wallet),
                sc_addr(&recipient),
                i128_to_scval(1_000_000),
            ],
            vec![],
        )];
        for tok in &slow_tokens {
            rpc.admin_delays.insert(tok.clone(), Duration::from_secs(5));
            subs.push(make_invocation(
                tok,
                "transfer",
                vec![
                    sc_addr(&wallet),
                    sc_addr(&recipient),
                    i128_to_scval(1_000_000),
                ],
                vec![],
            ));
        }
        rpc.recorded_auth_by_method.insert(
            "early_exit_swap".to_owned(),
            vec![make_auth_entry(
                &wallet,
                make_invocation(&router_c, "early_exit_swap", vec![sc_addr(&wallet)], subs),
            )],
        );
    }

    let early_out = tokio::time::timeout(
        Duration::from_secs(1),
        state.propose_contract_call_action(
            &auth_token,
            &ProposeContractCallInput {
                contract_id: router_c.clone(),
                method: "early_exit_swap".to_owned(),
                args: vec![ContractCallArg {
                    arg_type: "address".to_owned(),
                    value: json!(&wallet),
                }],
                estimated_value_stroops: StroopAmount(13_000_000),
                reason: None,
            },
        ),
    )
    .await
    .expect("nested probe must exit early as soon as a regulated contract responds")
    .expect("early_exit_swap proposal must succeed");
    assert!(early_out.risk_flags.contains(&RiskFlag::RegulatedAssetFlag));

    // Top-level non-regulated contract appearing in recorded auth must not be re-probed.
    let custom_token = c_addr(250);
    {
        let mut rpc = rpc_state.lock().await;
        rpc.admin_replies.insert(
            custom_token.clone(),
            AdminReply::ScVal(sc_addr(&c_addr(251))),
        );
        rpc.recorded_auth_by_method.insert(
            "transfer".to_owned(),
            vec![make_auth_entry(
                &wallet,
                make_invocation(
                    &custom_token,
                    "transfer",
                    vec![
                        sc_addr(&wallet),
                        sc_addr(&recipient),
                        i128_to_scval(1_000_000),
                    ],
                    vec![],
                ),
            )],
        );
    }
    let _ = state
        .propose_contract_call_action(
            &auth_token,
            &ProposeContractCallInput {
                contract_id: custom_token.clone(),
                method: "transfer".to_owned(),
                args: vec![
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&wallet),
                    },
                    ContractCallArg {
                        arg_type: "address".to_owned(),
                        value: json!(&recipient),
                    },
                    ContractCallArg {
                        arg_type: "i128".to_owned(),
                        value: json!("1000000"),
                    },
                ],
                estimated_value_stroops: StroopAmount(1_000_000),
                reason: None,
            },
        )
        .await
        .expect("custom token transfer");
    assert_eq!(
        rpc_state
            .lock()
            .await
            .admin_calls_by_contract
            .get(&custom_token)
            .copied()
            .unwrap_or(0),
        1,
        "already-checked top-level contract must not be probed again in nested pass"
    );

    rpc_handle.abort();
    horizon_handle.abort();
}

#[tokio::test]
async fn is_sac_regulated_asset_negative_caches_deterministic_non_sac_outcomes() {
    let caller_g = g_addr(1);
    let custom_c_admin_token = c_addr(300);
    let admin_contract = c_addr(301);
    let void_return_token = c_addr(302);
    let u32_return_token = c_addr(303);

    let rpc_state = Arc::new(Mutex::new(MockRpcState::default()));
    let horizon_state = Arc::new(Mutex::new(MockHorizonState::default()));

    {
        let mut rpc = rpc_state.lock().await;
        rpc.admin_replies.insert(
            custom_c_admin_token.clone(),
            AdminReply::ScVal(sc_addr(&admin_contract)),
        );
        rpc.admin_replies
            .insert(void_return_token.clone(), AdminReply::ScVal(ScVal::Void));
        rpc.admin_replies
            .insert(u32_return_token.clone(), AdminReply::ScVal(ScVal::U32(42)));
    }

    let (rpc_url, rpc_handle) = spawn_mock_rpc(Arc::clone(&rpc_state)).await;
    let (horizon_url, horizon_handle) = spawn_mock_horizon(Arc::clone(&horizon_state)).await;

    let rpc = StellarRpcClient::new(rpc_url, None).expect("rpc client");
    let auditor = ClassicAuditor::new(horizon_url, STELLAR_TESTNET_PASSPHRASE.to_owned(), rpc)
        .expect("auditor");

    for contract in [&custom_c_admin_token, &void_return_token, &u32_return_token] {
        assert!(!auditor.is_sac_regulated_asset(&caller_g, contract).await);
        assert_eq!(
            rpc_state
                .lock()
                .await
                .admin_calls_by_contract
                .get(contract)
                .copied()
                .unwrap_or(0),
            1,
            "first call for {contract} must invoke RPC admin()"
        );

        // Second call within FLAG_CACHE_TTL must be served from negative cache with 0 RPC calls.
        assert!(!auditor.is_sac_regulated_asset(&caller_g, contract).await);
        assert_eq!(
            rpc_state
                .lock()
                .await
                .admin_calls_by_contract
                .get(contract)
                .copied()
                .unwrap_or(0),
            1,
            "second call for {contract} must hit sac_flags_cache with zero RPC simulations"
        );
    }

    assert_eq!(horizon_state.lock().await.account_calls, 0);

    rpc_handle.abort();
    horizon_handle.abort();
}

#[tokio::test]
async fn is_sac_regulated_asset_does_not_negative_cache_transient_errors() {
    let caller_g = g_addr(2);
    let rpc_err_sac = c_addr(310);
    let sim_err_sac = c_addr(311);
    let horizon_err_sac = c_addr(312);
    let reg_issuer = g_addr(55);

    let rpc_state = Arc::new(Mutex::new(MockRpcState::default()));
    let horizon_state = Arc::new(Mutex::new(MockHorizonState::default()));

    {
        let mut rpc = rpc_state.lock().await;
        rpc.admin_replies
            .insert(rpc_err_sac.clone(), AdminReply::Http500);
        rpc.admin_replies.insert(
            sim_err_sac.clone(),
            AdminReply::SimError("transient simulation error".to_owned()),
        );
        rpc.admin_replies.insert(
            horizon_err_sac.clone(),
            AdminReply::ScVal(sc_addr(&reg_issuer)),
        );
    }
    {
        let mut hz = horizon_state.lock().await;
        hz.regulated_issuers.insert(reg_issuer.clone());
    }

    let (rpc_url, rpc_handle) = spawn_mock_rpc(Arc::clone(&rpc_state)).await;
    let (horizon_url, horizon_handle) = spawn_mock_horizon(Arc::clone(&horizon_state)).await;

    let rpc = StellarRpcClient::new(rpc_url, None).expect("rpc client");
    let auditor = ClassicAuditor::new(horizon_url, STELLAR_TESTNET_PASSPHRASE.to_owned(), rpc)
        .expect("auditor");

    // 1. Transient Soroban RPC HTTP 500 -> returns false, no negative cache; next call retries.
    assert!(
        !auditor
            .is_sac_regulated_asset(&caller_g, &rpc_err_sac)
            .await
    );
    rpc_state
        .lock()
        .await
        .admin_replies
        .insert(rpc_err_sac.clone(), AdminReply::ScVal(sc_addr(&reg_issuer)));
    assert!(
        auditor
            .is_sac_regulated_asset(&caller_g, &rpc_err_sac)
            .await,
        "transient RPC HTTP error must not be negatively cached"
    );

    // 2. Transient simulation `error` -> returns false, no negative cache; next call retries.
    assert!(
        !auditor
            .is_sac_regulated_asset(&caller_g, &sim_err_sac)
            .await
    );
    rpc_state
        .lock()
        .await
        .admin_replies
        .insert(sim_err_sac.clone(), AdminReply::ScVal(sc_addr(&reg_issuer)));
    assert!(
        auditor
            .is_sac_regulated_asset(&caller_g, &sim_err_sac)
            .await,
        "simulation error must not be negatively cached"
    );

    // 3. Transient Horizon upstream error on fetch_issuer_flags -> returns false, no negative cache.
    // Reset return_invalid_json_once specifically for a distinct issuer so calls 1 & 2 didn't consume it.
    let reg_issuer_hz = g_addr(56);
    {
        let mut hz = horizon_state.lock().await;
        hz.regulated_issuers.insert(reg_issuer_hz.clone());
        hz.return_invalid_json_once.insert(reg_issuer_hz.clone());
    }
    rpc_state.lock().await.admin_replies.insert(
        horizon_err_sac.clone(),
        AdminReply::ScVal(sc_addr(&reg_issuer_hz)),
    );
    assert!(
        !auditor
            .is_sac_regulated_asset(&caller_g, &horizon_err_sac)
            .await
    );
    assert!(
        auditor
            .is_sac_regulated_asset(&caller_g, &horizon_err_sac)
            .await,
        "transient Horizon error must not be negatively cached"
    );

    rpc_handle.abort();
    horizon_handle.abort();
}

#[tokio::test]
async fn sac_flags_cache_stays_bounded_under_negative_caching() {
    let caller_g = g_addr(3);
    let rpc_state = Arc::new(Mutex::new(MockRpcState::default()));
    let horizon_state = Arc::new(Mutex::new(MockHorizonState::default()));

    let (rpc_url, rpc_handle) = spawn_mock_rpc(Arc::clone(&rpc_state)).await;
    let (horizon_url, horizon_handle) = spawn_mock_horizon(Arc::clone(&horizon_state)).await;

    let rpc = StellarRpcClient::new(rpc_url, None).expect("rpc client");
    let auditor = ClassicAuditor::new(horizon_url, STELLAR_TESTNET_PASSPHRASE.to_owned(), rpc)
        .expect("auditor");

    // Populate 260 distinct non-SAC contracts (> FLAG_CACHE_MAX_ENTRIES = 256).
    let contracts: Vec<String> = (1000..1260).map(c_addr).collect();
    for c in &contracts {
        assert!(!auditor.is_sac_regulated_asset(&caller_g, c).await);
    }

    // Most recent entry must still be cached (0 additional RPC calls).
    let last = contracts.last().unwrap();
    let calls_before_last = rpc_state.lock().await.total_admin_calls;
    assert!(!auditor.is_sac_regulated_asset(&caller_g, last).await);
    assert_eq!(rpc_state.lock().await.total_admin_calls, calls_before_last);

    // Oldest entry must have been evicted to keep cache size <= 256 (1 additional RPC call).
    let first = &contracts[0];
    let calls_before_first = rpc_state.lock().await.total_admin_calls;
    assert!(!auditor.is_sac_regulated_asset(&caller_g, first).await);
    assert_eq!(
        rpc_state.lock().await.total_admin_calls,
        calls_before_first + 1,
        "oldest entry must be evicted once FLAG_CACHE_MAX_ENTRIES (256) is reached"
    );

    rpc_handle.abort();
    horizon_handle.abort();
}
