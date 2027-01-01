//! Shared offline Mock Stellar Testnet (Soroban RPC v30 + Horizon + Friendbot)
//! and helper utilities for `turq-server` security, E2E, and stress tests.

#![allow(dead_code)]

pub mod db_fixtures;
pub mod xdr_fixtures;

use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    extract::{Path as AxumPath, Query, State as AxumState},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use ed25519_dalek::{Signature as EdSignature, Verifier, VerifyingKey};
use serde::Deserialize;
use serde_json::{json, Value};
use stellar_xdr::{
    AccountEntry, AccountEntryExt, AccountId, ContractDataDurability, ContractDataEntry,
    ContractExecutable, ExtensionPoint, Hash, HostFunction, InvokeContractArgs, LedgerEntryData,
    LedgerKey, Limits, OperationBody, PublicKey, ReadXdr, ScVal, SequenceNumber,
    SorobanAuthorizationEntry, SorobanCredentials, SorobanTransactionData, String32, Thresholds,
    TransactionEnvelope, TransactionV1Envelope, Uint256, WriteXdr,
};
use tempfile::TempDir;
use tokio::sync::{Barrier, Mutex, Notify};
use turq_crypto::{
    derive_smart_account_address, sign_admin_proof, TurqKeypair, ML_DSA_65_PK_LEN,
    ML_DSA_65_SIG_LEN,
};
use turq_server::{
    build_router,
    config::ServerConfig,
    test_fixtures::{invocation_from_args, source_account_auth_entry, AuthEntryBuilder},
    tx_builder::{i128_to_scval, sc_address_to_strkey, scval_to_i128, strkey_to_sc_address},
    xdr_guard::{compute_soroban_auth_payload, sha256_bytes},
    AppState,
};
use turq_types::{NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE};

#[derive(Debug, Clone)]
pub struct MockClassicAccount {
    pub seq_num: i64,
    pub xlm_balance_stroops: i64,
}

#[derive(Debug, Clone)]
pub struct MockSmartAccount {
    pub owner_pk: [u8; ML_DSA_65_PK_LEN],
    pub is_frozen: bool,
    pub max_per_tx: Option<i128>,
}

#[derive(Debug, Clone)]
pub struct SettledMockTx {
    pub hash: String,
    pub ledger: u32,
    pub available_at: tokio::time::Instant,
}

pub struct MockLedgerState {
    pub network_passphrase: String,
    pub network_id: [u8; 32],
    pub ledger_seq: u32,
    pub simulated_min_resource_fee: u64,
    pub simulate_tx_calls: usize,
    pub next_nonce: i64,
    pub finality_delay: Duration,
    pub send_tx_timestamps: Vec<tokio::time::Instant>,
    pub send_tx_rpc_calls: usize,
    pub get_ledger_entries_calls: usize,
    pub inject_bad_seq_once: Option<i64>,
    pub try_again_later_first_tx_remaining: usize,
    pub try_again_later_target_op_xdr: Option<String>,
    pub try_again_later_started: Option<Arc<Notify>>,
    pub classic_accounts: HashMap<String, MockClassicAccount>,
    pub uploaded_wasms: HashSet<[u8; 32]>,
    pub deployed_contracts: HashSet<String>,
    pub factory_contract_id: Option<String>,
    pub pulse_contract_id: Option<String>,
    pub smart_accounts: HashMap<String, MockSmartAccount>,
    pub sac_balances: HashMap<(String, String), i128>,
    pub sac_admins: HashMap<String, String>,
    pub attestations: HashMap<(String, String), String>,
    pub settled_txs: HashMap<String, SettledMockTx>,
    pub horizon_accounts: HashMap<String, Value>,
    pub horizon_txs: HashMap<String, Vec<Value>>,
    pub get_tx_delay: Option<Duration>,
    pub get_tx_started: Option<Arc<Notify>>,
    pub get_tx_gate: Option<Arc<Notify>>,
    pub simulate_tx_delay: Option<Duration>,
    pub simulate_tx_started: Option<Arc<Notify>>,
    pub simulate_tx_gate: Option<Arc<Notify>>,
    pub simulate_tx_barrier: Option<Arc<Barrier>>,
    pub in_flight: Arc<AtomicUsize>,
    pub max_in_flight: Arc<AtomicUsize>,
    pub horizon_account_delay: Option<Duration>,
    pub horizon_account_calls: usize,
    pub fail_next_simulate_rpc: bool,
    pub fail_simulate_methods: HashSet<String>,
    pub fail_ledger_entries: bool,
    pub ledger_entries_calls: usize,
    pub ledger_entries_delay: Option<Duration>,
    pub ledger_entries_started: Option<Arc<Notify>>,
    pub ledger_entries_gate: Option<Arc<Notify>>,
    pub custom_recorded_auth: HashMap<(String, String), Vec<SorobanAuthorizationEntry>>,
}

impl Default for MockLedgerState {
    fn default() -> Self {
        let mut deployed = HashSet::new();
        deployed.insert(NATIVE_XLM_SAC_TESTNET.to_owned());
        Self {
            network_passphrase: STELLAR_TESTNET_PASSPHRASE.to_owned(),
            network_id: sha256_bytes(STELLAR_TESTNET_PASSPHRASE.as_bytes()),
            ledger_seq: 50_000,
            simulated_min_resource_fee: 450_000,
            simulate_tx_calls: 0,
            next_nonce: 100,
            finality_delay: Duration::ZERO,
            send_tx_timestamps: Vec::new(),
            send_tx_rpc_calls: 0,
            get_ledger_entries_calls: 0,
            inject_bad_seq_once: None,
            try_again_later_first_tx_remaining: 0,
            try_again_later_target_op_xdr: None,
            try_again_later_started: None,
            classic_accounts: HashMap::new(),
            uploaded_wasms: HashSet::new(),
            deployed_contracts: deployed,
            factory_contract_id: None,
            pulse_contract_id: None,
            smart_accounts: HashMap::new(),
            sac_balances: HashMap::new(),
            sac_admins: HashMap::new(),
            attestations: HashMap::new(),
            settled_txs: HashMap::new(),
            horizon_accounts: HashMap::new(),
            horizon_txs: HashMap::new(),
            get_tx_delay: None,
            get_tx_started: None,
            get_tx_gate: None,
            simulate_tx_delay: None,
            simulate_tx_started: None,
            simulate_tx_gate: None,
            simulate_tx_barrier: None,
            in_flight: Arc::new(AtomicUsize::new(0)),
            max_in_flight: Arc::new(AtomicUsize::new(0)),
            horizon_account_delay: None,
            horizon_account_calls: 0,
            fail_next_simulate_rpc: false,
            fail_simulate_methods: HashSet::new(),
            fail_ledger_entries: false,
            ledger_entries_calls: 0,
            ledger_entries_delay: None,
            ledger_entries_started: None,
            ledger_entries_gate: None,
            custom_recorded_auth: HashMap::new(),
        }
    }
}

pub struct InFlightGuard {
    in_flight: Arc<AtomicUsize>,
}

impl InFlightGuard {
    pub fn enter(in_flight: Arc<AtomicUsize>, max_in_flight: &AtomicUsize) -> Self {
        let current = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        max_in_flight.fetch_max(current, Ordering::SeqCst);
        Self { in_flight }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Debug)]
pub struct RpcCallMetrics {
    total_calls: AtomicUsize,
    in_flight: Arc<AtomicUsize>,
    max_in_flight: AtomicUsize,
}

impl Default for RpcCallMetrics {
    fn default() -> Self {
        Self::new()
    }
}

impl RpcCallMetrics {
    pub fn new() -> Self {
        Self {
            total_calls: AtomicUsize::new(0),
            in_flight: Arc::new(AtomicUsize::new(0)),
            max_in_flight: AtomicUsize::new(0),
        }
    }

    pub fn enter_call(&self) -> InFlightGuard {
        self.total_calls.fetch_add(1, Ordering::SeqCst);
        InFlightGuard::enter(Arc::clone(&self.in_flight), &self.max_in_flight)
    }

    pub fn total_calls(&self) -> usize {
        self.total_calls.load(Ordering::SeqCst)
    }

    pub fn in_flight(&self) -> usize {
        self.in_flight.load(Ordering::SeqCst)
    }

    pub fn max_in_flight(&self) -> usize {
        self.max_in_flight.load(Ordering::SeqCst)
    }

    pub fn reset(&self) {
        self.total_calls.store(0, Ordering::SeqCst);
        self.in_flight.store(0, Ordering::SeqCst);
        self.max_in_flight.store(0, Ordering::SeqCst);
    }
}

impl MockLedgerState {
    fn enter_in_flight(&self) -> InFlightGuard {
        InFlightGuard::enter(self.in_flight.clone(), &self.max_in_flight)
    }
}

/// Thread-safe handle to manipulate and assert Mock Stellar Testnet ledger state.
#[derive(Clone)]
pub struct MockStellarControl {
    pub ledger: Arc<Mutex<MockLedgerState>>,
    pub base_url: String,
}

impl MockStellarControl {
    pub async fn simulate_tx_calls(&self) -> usize {
        self.ledger.lock().await.simulate_tx_calls
    }

    pub async fn set_min_resource_fee(&self, fee: u64) {
        self.ledger.lock().await.simulated_min_resource_fee = fee;
    }

    pub async fn set_finality_delay(&self, delay: Duration) {
        self.ledger.lock().await.finality_delay = delay;
    }

    pub async fn inject_bad_seq_with_drift(&self, seq_drift: i64) {
        self.ledger.lock().await.inject_bad_seq_once = Some(seq_drift);
    }

    pub async fn inject_try_again_later_for_first_tx(
        &self,
        count: usize,
        started: Option<Arc<Notify>>,
    ) {
        let mut guard = self.ledger.lock().await;
        guard.try_again_later_first_tx_remaining = count;
        guard.try_again_later_target_op_xdr = None;
        guard.try_again_later_started = started;
    }

    pub async fn send_tx_rpc_calls(&self) -> usize {
        self.ledger.lock().await.send_tx_rpc_calls
    }

    pub async fn clear_send_tx_timestamps(&self) {
        self.ledger.lock().await.send_tx_timestamps.clear();
    }

    pub async fn send_tx_count(&self) -> usize {
        self.ledger.lock().await.send_tx_timestamps.len()
    }

    pub async fn get_ledger_entries_calls(&self) -> usize {
        self.ledger.lock().await.get_ledger_entries_calls
    }

    pub async fn set_sac_balance(&self, sac: &str, holder: &str, stroops: i128) {
        self.ledger
            .lock()
            .await
            .sac_balances
            .insert((sac.to_owned(), holder.to_owned()), stroops);
    }

    pub async fn get_sac_balance(&self, sac: &str, holder: &str) -> i128 {
        self.ledger
            .lock()
            .await
            .sac_balances
            .get(&(sac.to_owned(), holder.to_owned()))
            .copied()
            .unwrap_or(0)
    }

    pub async fn set_sac_admin(&self, sac: &str, issuer_g: &str) {
        let mut guard = self.ledger.lock().await;
        guard.deployed_contracts.insert(sac.to_owned());
        guard.sac_admins.insert(sac.to_owned(), issuer_g.to_owned());
    }

    pub async fn insert_horizon_account(
        &self,
        g_address: &str,
        account_json: Value,
        txs: Vec<Value>,
    ) {
        let mut guard = self.ledger.lock().await;
        guard
            .horizon_accounts
            .insert(g_address.to_owned(), account_json);
        guard.horizon_txs.insert(g_address.to_owned(), txs);
    }

    pub async fn set_get_tx_delay(&self, delay: Option<Duration>, notify: Option<Arc<Notify>>) {
        let mut guard = self.ledger.lock().await;
        guard.get_tx_delay = delay;
        guard.get_tx_started = notify;
        guard.get_tx_gate = None;
    }

    pub async fn set_get_tx_gate(&self, started: Option<Arc<Notify>>, gate: Option<Arc<Notify>>) {
        let mut guard = self.ledger.lock().await;
        guard.get_tx_delay = None;
        guard.get_tx_started = started;
        guard.get_tx_gate = gate;
    }

    pub async fn set_simulate_tx_delay(
        &self,
        delay: Option<Duration>,
        notify: Option<Arc<Notify>>,
    ) {
        let mut guard = self.ledger.lock().await;
        guard.simulate_tx_delay = delay;
        guard.simulate_tx_started = notify;
        guard.simulate_tx_gate = None;
        guard.simulate_tx_barrier = None;
    }

    pub async fn set_simulate_tx_gate(
        &self,
        started: Option<Arc<Notify>>,
        gate: Option<Arc<Notify>>,
    ) {
        let mut guard = self.ledger.lock().await;
        guard.simulate_tx_delay = None;
        guard.simulate_tx_started = started;
        guard.simulate_tx_gate = gate;
        guard.simulate_tx_barrier = None;
    }

    pub async fn set_simulate_tx_barrier(&self, barrier: Option<Arc<Barrier>>) {
        let mut guard = self.ledger.lock().await;
        guard.simulate_tx_barrier = barrier;
    }

    pub async fn reset_in_flight_metrics(&self) {
        let guard = self.ledger.lock().await;
        guard.in_flight.store(0, Ordering::SeqCst);
        guard.max_in_flight.store(0, Ordering::SeqCst);
    }

    pub async fn in_flight(&self) -> usize {
        self.ledger.lock().await.in_flight.load(Ordering::SeqCst)
    }

    pub async fn max_in_flight(&self) -> usize {
        self.ledger
            .lock()
            .await
            .max_in_flight
            .load(Ordering::SeqCst)
    }

    pub async fn set_fail_next_simulate_rpc(&self, fail: bool) {
        self.ledger.lock().await.fail_next_simulate_rpc = fail;
    }

    pub async fn set_horizon_account_delay(&self, delay: Option<Duration>) {
        self.ledger.lock().await.horizon_account_delay = delay;
    }

    pub async fn horizon_account_calls(&self) -> usize {
        self.ledger.lock().await.horizon_account_calls
    }

    pub async fn set_fail_simulate_method(&self, method: &str, fail: bool) {
        let mut guard = self.ledger.lock().await;
        if fail {
            guard.fail_simulate_methods.insert(method.to_owned());
        } else {
            guard.fail_simulate_methods.remove(method);
        }
    }

    pub async fn record_settled_tx(&self, tx_hash: &str, ledger_seq: u32) {
        self.ledger.lock().await.settled_txs.insert(
            tx_hash.to_owned(),
            SettledMockTx {
                hash: tx_hash.to_owned(),
                ledger: ledger_seq,
                available_at: tokio::time::Instant::now(),
            },
        );
    }

    pub async fn rotate_smart_account_owner_onchain(
        &self,
        c_address: &str,
        new_pk: [u8; ML_DSA_65_PK_LEN],
    ) {
        let mut guard = self.ledger.lock().await;
        let acct = guard
            .smart_accounts
            .get_mut(c_address)
            .expect("smart account must exist on mock ledger");
        acct.owner_pk = new_pk;
        guard.ledger_seq += 1;
    }

    pub async fn set_fail_ledger_entries(&self, fail: bool) {
        self.ledger.lock().await.fail_ledger_entries = fail;
    }

    pub async fn set_ledger_entries_delay(
        &self,
        delay: Option<Duration>,
        started: Option<Arc<Notify>>,
        gate: Option<Arc<Notify>>,
    ) {
        let mut guard = self.ledger.lock().await;
        guard.ledger_entries_delay = delay;
        guard.ledger_entries_started = started;
        guard.ledger_entries_gate = gate;
    }

    pub async fn ledger_entries_calls(&self) -> usize {
        self.ledger.lock().await.ledger_entries_calls
    }

    pub async fn set_custom_recorded_auth(
        &self,
        contract: &str,
        method: &str,
        entries: Vec<SorobanAuthorizationEntry>,
    ) {
        self.ledger
            .lock()
            .await
            .custom_recorded_auth
            .insert((contract.to_owned(), method.to_owned()), entries);
    }
}

pub struct CustomMockHarness<S> {
    pub base_url: Option<String>,
    pub mock_base_url: String,
    pub state: Arc<AppState>,
    pub rpc_state: S,
    pub http: reqwest::Client,
    pub _tmp_dir: TempDir,
}

impl<S> CustomMockHarness<S> {
    pub fn base_url(&self) -> &str {
        self.base_url
            .as_deref()
            .expect("HTTP API server was not spawned for this harness")
    }
}

pub struct CustomMockHarnessBuilder<S> {
    rpc_router: Router,
    rpc_state: S,
    db_filename: String,
    enable_friendbot: bool,
    spawn_http_server: bool,
}

impl<S> CustomMockHarnessBuilder<S> {
    pub fn new(rpc_router: Router, rpc_state: S) -> Self {
        Self {
            rpc_router,
            rpc_state,
            db_filename: "turq-test.db".to_owned(),
            enable_friendbot: false,
            spawn_http_server: true,
        }
    }

    pub fn db_filename(mut self, name: impl Into<String>) -> Self {
        self.db_filename = name.into();
        self
    }

    pub fn with_friendbot(mut self, enabled: bool) -> Self {
        self.enable_friendbot = enabled;
        self
    }

    pub fn with_http_server(mut self, enabled: bool) -> Self {
        self.spawn_http_server = enabled;
        self
    }

    pub async fn spawn(self) -> CustomMockHarness<S> {
        self.spawn_with_config(|_| {}).await
    }

    pub async fn spawn_with_config(
        self,
        configure: impl FnOnce(&mut ServerConfig),
    ) -> CustomMockHarness<S> {
        let rpc_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock rpc");
        let rpc_addr = rpc_listener.local_addr().expect("mock rpc addr");
        let rpc_router = self.rpc_router;
        tokio::spawn(async move {
            let _ = axum::serve(rpc_listener, rpc_router).await;
        });
        let mock_base_url = format!("http://127.0.0.1:{}", rpc_addr.port());

        let tmp = tempfile::tempdir().expect("tempdir");
        let mut cfg = ServerConfig {
            db_path: tmp
                .path()
                .join(&self.db_filename)
                .to_string_lossy()
                .into_owned(),
            relayer_key_path: tmp.path().join("relayer.key"),
            stellar_rpc_url: format!("{mock_base_url}/rpc"),
            stellar_horizon_url: mock_base_url.clone(),
            friendbot_url: self
                .enable_friendbot
                .then(|| format!("{mock_base_url}/friendbot")),
            wallet_web_url: "http://localhost:3000".to_owned(),
            ..ServerConfig::default()
        };
        configure(&mut cfg);

        let state = AppState::initialize(cfg).await.expect("AppState init");
        let base_url = if self.spawn_http_server {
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
            Some(format!("http://127.0.0.1:{}", addr.port()))
        } else {
            None
        };

        CustomMockHarness {
            base_url,
            mock_base_url,
            state,
            rpc_state: self.rpc_state,
            http: reqwest::Client::new(),
            _tmp_dir: tmp,
        }
    }
}

pub struct TestHarness {
    pub base_url: String,
    pub state: Arc<AppState>,
    pub stellar: MockStellarControl,
    pub http: reqwest::Client,
    pub _tmp_dir: TempDir,
}

impl TestHarness {
    pub async fn deploy_account(&self, keypair: &TurqKeypair) -> Value {
        let resp = self
            .http
            .post(format!("{}/api/v1/accounts/deploy", self.base_url))
            .json(&json!({ "ml_dsa_public_key_hex": hex::encode(keypair.public_key_bytes()) }))
            .send()
            .await
            .expect("deploy account request");
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::OK,
            "deploy_account failed with status {}",
            resp.status()
        );
        resp.json().await.expect("deploy account json")
    }

    pub async fn create_token(
        &self,
        keypair: &TurqKeypair,
        c_address: &str,
        payload: Value,
    ) -> Value {
        let body = serde_json::to_vec(&payload).expect("serialize create_token payload");
        let resp = apply_headers(
            self.http
                .post(format!("{}/api/v1/tokens", self.base_url))
                .header("content-type", "application/json")
                .body(body.clone()),
            sign_admin_headers(keypair, c_address, "POST", "/api/v1/tokens", &body),
        )
        .send()
        .await
        .expect("create token request");
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::OK,
            "create_token failed with status {}",
            resp.status()
        );
        resp.json().await.expect("create token json")
    }
}

pub async fn spawn_test_server(configure: impl FnOnce(&mut ServerConfig)) -> TestHarness {
    let stellar = spawn_mock_stellar().await;
    let tmp = tempfile::tempdir().expect("tempdir");

    let mut cfg = ServerConfig {
        db_path: tmp
            .path()
            .join("turq-test.db")
            .to_string_lossy()
            .into_owned(),
        relayer_key_path: tmp.path().join("relayer.key"),
        stellar_rpc_url: format!("{}/rpc", stellar.base_url),
        stellar_horizon_url: stellar.base_url.clone(),
        friendbot_url: Some(format!("{}/friendbot", stellar.base_url)),
        wallet_web_url: "http://localhost:3000".to_owned(),
        wasm_artifacts_dir: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/wasm32v1-none/release"),
        ..ServerConfig::default()
    };
    configure(&mut cfg);

    let state = AppState::initialize(cfg).await.expect("AppState init");
    let app = build_router(state.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind server port");
    let addr = listener.local_addr().expect("local addr");
    tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });

    TestHarness {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        state,
        stellar,
        http: reqwest::Client::new(),
        _tmp_dir: tmp,
    }
}

pub async fn spawn_mock_stellar() -> MockStellarControl {
    let ledger = Arc::new(Mutex::new(MockLedgerState::default()));
    let app = Router::new()
        .route("/rpc", post(mock_rpc_handler))
        .route("/friendbot", get(mock_friendbot_handler))
        .route("/accounts/{g_address}", get(mock_horizon_account))
        .route("/accounts/{g_address}/transactions", get(mock_horizon_txs))
        .with_state(ledger.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock stellar");
    let addr = listener.local_addr().expect("mock local addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    MockStellarControl {
        ledger,
        base_url: format!("http://127.0.0.1:{}", addr.port()),
    }
}

pub fn generate_test_keypair() -> TurqKeypair {
    let mnemonic = turq_crypto::SecretMnemonic::generate_24_words().expect("mnemonic");
    TurqKeypair::from_mnemonic(&mnemonic).expect("keypair")
}

pub fn dummy_g_address(seed: u8) -> String {
    stellar_strkey::ed25519::PublicKey([seed; 32])
        .to_string()
        .as_str()
        .to_owned()
}

pub fn dummy_c_address(seed: u8) -> String {
    stellar_strkey::Contract([seed; 32])
        .to_string()
        .as_str()
        .to_owned()
}

pub fn sign_admin_headers(
    keypair: &TurqKeypair,
    c_address: &str,
    method: &str,
    path_and_query: &str,
    body: &[u8],
) -> Vec<(&'static str, String)> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs();
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    sign_admin_headers_with_params(
        keypair,
        c_address,
        now,
        &nonce,
        method,
        path_and_query,
        body,
    )
}

pub fn sign_admin_headers_with_params(
    keypair: &TurqKeypair,
    c_address: &str,
    timestamp: u64,
    nonce: &str,
    method: &str,
    path_and_query: &str,
    body: &[u8],
) -> Vec<(&'static str, String)> {
    let sig = sign_admin_proof(
        keypair,
        c_address,
        timestamp,
        method,
        path_and_query,
        body,
        nonce,
    )
    .expect("sign_admin_proof");
    vec![
        ("x-turq-address", c_address.to_owned()),
        ("x-turq-timestamp", timestamp.to_string()),
        ("x-turq-nonce", nonce.to_owned()),
        ("x-turq-signature", hex::encode(sig)),
    ]
}

#[derive(Deserialize)]
pub struct RpcReq {
    pub id: Value,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

pub fn json_rpc_response(id: Value, result: Result<Value, (i64, String)>) -> Json<Value> {
    match result {
        Ok(res) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": res })),
        Err((code, message)) => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message }
        })),
    }
}

pub fn encode_account_entry_xdr(
    account_id: AccountId,
    balance: i64,
    seq_num: i64,
) -> Result<String, stellar_xdr::Error> {
    let entry = LedgerEntryData::Account(AccountEntry {
        account_id,
        balance,
        seq_num: SequenceNumber(seq_num),
        num_sub_entries: 0,
        inflation_dest: None,
        flags: 0,
        home_domain: String32::default(),
        thresholds: Thresholds([1, 0, 0, 0]),
        signers: Default::default(),
        ext: AccountEntryExt::V0,
    });
    entry.to_xdr_base64(Limits::none())
}

pub struct DecodedInvokeContract {
    pub contract_address: String,
    pub function_name: String,
    pub invoke: InvokeContractArgs,
}

pub fn decode_v1_envelope_from_params(params: &Value) -> TransactionV1Envelope {
    let tx_b64 = params
        .get("transaction")
        .and_then(Value::as_str)
        .expect("transaction xdr");
    let env =
        TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none()).expect("decode envelope");
    let TransactionEnvelope::Tx(v1) = env else {
        panic!("expected v1 envelope");
    };
    v1
}

pub fn decode_invoke_contract_from_params(params: &Value) -> DecodedInvokeContract {
    let v1 = decode_v1_envelope_from_params(params);
    let op = v1.tx.operations.first().expect("operation");
    let OperationBody::InvokeHostFunction(ihf) = &op.body else {
        panic!("expected InvokeHostFunction");
    };
    let HostFunction::InvokeContract(invoke) = &ihf.host_function else {
        panic!("expected InvokeContract");
    };
    let contract_address =
        sc_address_to_strkey(&invoke.contract_address).expect("contract address");
    let function_name = String::from_utf8_lossy(invoke.function_name.0.as_slice()).into_owned();
    DecodedInvokeContract {
        contract_address,
        function_name,
        invoke: invoke.clone(),
    }
}

pub fn get_ledger_account_entries_response<F>(
    params: &Value,
    latest_ledger: u32,
    mut lookup_account: F,
) -> Value
where
    F: FnMut(&str) -> Option<(i64, i64)>,
{
    let keys = params
        .get("keys")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut entries = Vec::new();
    for key_val in keys {
        let Some(key_b64) = key_val.as_str() else {
            continue;
        };
        if let Ok(LedgerKey::Account(acct_key)) =
            LedgerKey::from_xdr_base64(key_b64, Limits::none())
        {
            let g_addr = account_id_to_g(&acct_key.account_id);
            if let Some((balance, seq_num)) = lookup_account(&g_addr) {
                let xdr = encode_account_entry_xdr(acct_key.account_id, balance, seq_num)
                    .expect("entry xdr");
                entries.push(json!({
                    "key": key_b64,
                    "xdr": xdr,
                    "lastModifiedLedgerSeq": latest_ledger
                }));
            }
        }
    }
    json!({
        "entries": entries,
        "latestLedger": latest_ledger
    })
}

#[derive(Deserialize)]
pub struct FriendbotQuery {
    pub addr: String,
}

async fn mock_friendbot_handler(
    AxumState(ledger): AxumState<Arc<Mutex<MockLedgerState>>>,
    Query(q): Query<FriendbotQuery>,
) -> impl IntoResponse {
    let mut state = ledger.lock().await;
    state
        .classic_accounts
        .entry(q.addr.clone())
        .or_insert(MockClassicAccount {
            seq_num: 1_000,
            xlm_balance_stroops: 100_000_000_000, // 10,000 XLM
        });
    state.sac_balances.insert(
        (NATIVE_XLM_SAC_TESTNET.to_owned(), q.addr.clone()),
        100_000_000_000,
    );
    Json(json!({ "successful": true, "account": q.addr }))
}

async fn mock_horizon_account(
    AxumState(ledger): AxumState<Arc<Mutex<MockLedgerState>>>,
    AxumPath(g_address): AxumPath<String>,
) -> impl IntoResponse {
    let (delay, _guard) = {
        let mut state = ledger.lock().await;
        state.horizon_account_calls += 1;
        let guard = state.enter_in_flight();
        (state.horizon_account_delay, guard)
    };
    if let Some(d) = delay {
        tokio::time::sleep(d).await;
    }
    let state = ledger.lock().await;
    if let Some(acct) = state.horizon_accounts.get(&g_address) {
        return (StatusCode::OK, Json(acct.clone())).into_response();
    }
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "type": "https://stellar.org/horizon-errors/not_found", "status": 404 })),
    )
        .into_response()
}

async fn mock_horizon_txs(
    AxumState(ledger): AxumState<Arc<Mutex<MockLedgerState>>>,
    AxumPath(g_address): AxumPath<String>,
) -> impl IntoResponse {
    let state = ledger.lock().await;
    let records = state
        .horizon_txs
        .get(&g_address)
        .cloned()
        .unwrap_or_default();
    Json(json!({
        "_embedded": {
            "records": records
        }
    }))
}

async fn mock_rpc_handler(
    AxumState(ledger): AxumState<Arc<Mutex<MockLedgerState>>>,
    Json(req): Json<RpcReq>,
) -> impl IntoResponse {
    let res = match req.method.as_str() {
        "getHealth" => {
            let s = ledger.lock().await;
            Ok(json!({ "status": "healthy", "latestLedger": s.ledger_seq }))
        }
        "getLatestLedger" => {
            let s = ledger.lock().await;
            Ok(json!({
                "id": "mock_ledger_hash",
                "protocolVersion": 30,
                "sequence": s.ledger_seq
            }))
        }
        "getLedgerEntries" => handle_get_ledger_entries(&ledger, &req.params).await,
        "simulateTransaction" => handle_simulate_tx(&ledger, &req.params).await,
        "sendTransaction" => handle_send_tx(&ledger, &req.params).await,
        "getTransaction" => handle_get_tx(&ledger, &req.params).await,
        other => Err((-32601_i64, format!("unknown RPC method {other}"))),
    };

    json_rpc_response(req.id, res)
}

async fn handle_get_ledger_entries(
    ledger: &Arc<Mutex<MockLedgerState>>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let keys = params
        .get("keys")
        .and_then(Value::as_array)
        .ok_or((-32602, "missing keys".to_owned()))?;
    let (delay, started, gate, response, _guard) = {
        let mut state = ledger.lock().await;
        let guard = state.enter_in_flight();
        state.ledger_entries_calls += 1;
        state.get_ledger_entries_calls += 1;
        let delay = state.ledger_entries_delay;
        let started = state.ledger_entries_started.clone();
        let gate = state.ledger_entries_gate.clone();

        let response = if state.fail_ledger_entries {
            Err((-32000, "simulated RPC getLedgerEntries failure".to_owned()))
        } else {
            let mut entries = Vec::new();

            for key_val in keys {
                let Some(key_b64) = key_val.as_str() else {
                    continue;
                };
                let key = LedgerKey::from_xdr_base64(key_b64, Limits::none())
                    .map_err(|e| (-32602, format!("bad LedgerKey XDR: {e}")))?;

                match key {
                    LedgerKey::Account(acct_key) => {
                        let g_addr = account_id_to_g(&acct_key.account_id);
                        if let Some(acct) = state.classic_accounts.get(&g_addr) {
                            let xdr = encode_account_entry_xdr(
                                acct_key.account_id,
                                acct.xlm_balance_stroops,
                                acct.seq_num,
                            )
                            .map_err(|e| (-32603, e.to_string()))?;
                            entries.push(json!({
                                "key": key_b64,
                                "xdr": xdr,
                                "lastModifiedLedgerSeq": state.ledger_seq
                            }));
                        }
                    }
                    LedgerKey::ContractData(cd_key) => {
                        if let Some(cid) = sc_address_to_strkey(&cd_key.contract) {
                            if state.deployed_contracts.contains(&cid) {
                                let storage = if let Some(acct) = state.smart_accounts.get(&cid) {
                                    let owner_key = ScVal::Vec(Some(stellar_xdr::ScVec(
                                        vec![ScVal::Symbol(stellar_xdr::ScSymbol(
                                            "OwnerPk"
                                                .try_into()
                                                .map_err(|_| (-32603, "OwnerPk sym".to_owned()))?,
                                        ))]
                                        .try_into()
                                        .map_err(|_| (-32603, "OwnerPk vec".to_owned()))?,
                                    )));
                                    let owner_val = ScVal::Bytes(stellar_xdr::ScBytes(
                                        acct.owner_pk
                                            .to_vec()
                                            .try_into()
                                            .map_err(|_| (-32603, "OwnerPk bytes".to_owned()))?,
                                    ));
                                    Some(stellar_xdr::ScMap(
                                        vec![stellar_xdr::ScMapEntry {
                                            key: owner_key,
                                            val: owner_val,
                                        }]
                                        .try_into()
                                        .map_err(|_| (-32603, "instance storage map".to_owned()))?,
                                    ))
                                } else {
                                    None
                                };
                                let entry = LedgerEntryData::ContractData(ContractDataEntry {
                                    ext: ExtensionPoint::V0,
                                    contract: cd_key.contract,
                                    key: ScVal::LedgerKeyContractInstance,
                                    durability: ContractDataDurability::Persistent,
                                    val: ScVal::ContractInstance(stellar_xdr::ScContractInstance {
                                        executable: ContractExecutable::Wasm(Hash([7u8; 32])),
                                        storage,
                                    }),
                                });
                                let xdr = entry
                                    .to_xdr_base64(Limits::none())
                                    .map_err(|e| (-32603, e.to_string()))?;
                                entries.push(json!({
                                    "key": key_b64,
                                    "xdr": xdr,
                                    "lastModifiedLedgerSeq": state.ledger_seq
                                }));
                            }
                        }
                    }
                    _ => {}
                }
            }

            Ok(json!({
                "entries": entries,
                "latestLedger": state.ledger_seq
            }))
        };
        (delay, started, gate, response, guard)
    };

    if let Some(notify) = started {
        notify.notify_waiters();
    }
    if let Some(d) = delay {
        tokio::time::sleep(d).await;
    }
    if let Some(gate_notify) = gate {
        gate_notify.notified().await;
    }

    response
}

async fn handle_simulate_tx(
    ledger: &Arc<Mutex<MockLedgerState>>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let (delay, notify, gate, barrier, fail_rpc, _guard) = {
        let mut state = ledger.lock().await;
        let guard = state.enter_in_flight();
        let fail = std::mem::take(&mut state.fail_next_simulate_rpc);
        (
            state.simulate_tx_delay,
            state.simulate_tx_started.clone(),
            state.simulate_tx_gate.clone(),
            state.simulate_tx_barrier.clone(),
            fail,
            guard,
        )
    };
    if let Some(n) = notify {
        n.notify_one();
    }
    if let Some(d) = delay {
        tokio::time::sleep(d).await;
    }
    if let Some(b) = barrier {
        b.wait().await;
    }
    if let Some(g) = gate {
        g.notified().await;
    }
    if fail_rpc {
        return Err((-32000, "transient mock RPC simulation outage".to_owned()));
    }

    let tx_b64 = params
        .get("transaction")
        .and_then(Value::as_str)
        .ok_or((-32602, "missing transaction".to_owned()))?;
    let auth_mode = params.get("authMode").and_then(Value::as_str);
    let use_upgraded = params
        .get("useUpgradedAuth")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
        .map_err(|e| (-32602, format!("invalid TransactionEnvelope: {e}")))?;
    let TransactionEnvelope::Tx(v1) = env else {
        return Err((-32602, "only v1 envelope supported".to_owned()));
    };
    let op = v1
        .tx
        .operations
        .first()
        .ok_or((-32602, "missing operation".to_owned()))?;

    let mut state = ledger.lock().await;
    state.simulate_tx_calls += 1;
    let min_fee = state.simulated_min_resource_fee;
    let tx_data = SorobanTransactionData::default()
        .to_xdr_base64(Limits::none())
        .map_err(|e| (-32603, e.to_string()))?;

    match &op.body {
        OperationBody::ExtendFootprintTtl(_) | OperationBody::RestoreFootprint(_) => {
            if auth_mode.is_some() {
                return Err((
                    -32602,
                    "authMode must not be set on footprint ops".to_owned(),
                ));
            }
            Ok(json!({
                "latestLedger": state.ledger_seq,
                "minResourceFee": min_fee.to_string(),
                "transactionData": tx_data,
            }))
        }
        OperationBody::InvokeHostFunction(ihf) => {
            if let HostFunction::InvokeContract(args) = &ihf.host_function {
                let method_name = args.function_name.0.to_utf8_string_lossy();
                if state.fail_simulate_methods.contains(&method_name) {
                    return Err((
                        -32000,
                        format!("mock RPC simulation failure for {method_name}"),
                    ));
                }
            }
            let source_g = muxed_to_g(&v1.tx.source_account);
            match execute_or_sim_host_fn(
                &mut state,
                &ihf.host_function,
                &ihf.auth,
                &source_g,
                auth_mode,
                use_upgraded,
                false,
            ) {
                Ok((ret_scval, auth_entries)) => {
                    let ret_b64 = ret_scval
                        .to_xdr_base64(Limits::none())
                        .map_err(|e| (-32603, e.to_string()))?;
                    let auth_b64s: Vec<String> = auth_entries
                        .iter()
                        .map(|a| a.to_xdr_base64(Limits::none()).unwrap_or_default())
                        .collect();
                    Ok(json!({
                        "latestLedger": state.ledger_seq,
                        "minResourceFee": min_fee.to_string(),
                        "transactionData": tx_data,
                        "results": [{
                            "xdr": ret_b64,
                            "auth": auth_b64s
                        }]
                    }))
                }
                Err(err_msg) => Ok(json!({
                    "latestLedger": state.ledger_seq,
                    "error": err_msg
                })),
            }
        }
        _ => Err((-32602, "unsupported op in mock Soroban RPC".to_owned())),
    }
}

async fn handle_send_tx(
    ledger: &Arc<Mutex<MockLedgerState>>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let tx_b64 = params
        .get("transaction")
        .and_then(Value::as_str)
        .ok_or((-32602, "missing transaction".to_owned()))?;
    let env = TransactionEnvelope::from_xdr_base64(tx_b64, Limits::none())
        .map_err(|e| (-32602, format!("invalid TransactionEnvelope: {e}")))?;

    let mut state = ledger.lock().await;
    state.send_tx_rpc_calls += 1;
    let tx_hash_bytes = env
        .hash(state.network_id)
        .map_err(|e| (-32603, e.to_string()))?;
    let tx_hash_hex = hex::encode(tx_hash_bytes);

    let TransactionEnvelope::Tx(v1) = env else {
        return Ok(json!({ "status": "ERROR", "errorResultXdr": "tx_not_supported" }));
    };

    let source_g = muxed_to_g(&v1.tx.source_account);
    let Some(acct) = state.classic_accounts.get(&source_g).cloned() else {
        return Ok(json!({ "status": "ERROR", "errorResultXdr": "tx_no_account" }));
    };

    if state.try_again_later_first_tx_remaining > 0 {
        let op_key = v1
            .tx
            .operations
            .to_xdr_base64(Limits::none())
            .map_err(|e| (-32603, e.to_string()))?;
        let is_target = match state.try_again_later_target_op_xdr.as_deref() {
            Some(target) => target == op_key,
            None => {
                state.try_again_later_target_op_xdr = Some(op_key);
                true
            }
        };
        if is_target {
            state.try_again_later_first_tx_remaining -= 1;
            let started = state.try_again_later_started.clone();
            let latest_ledger = state.ledger_seq;
            drop(state);
            if let Some(notify) = started {
                notify.notify_waiters();
            }
            return Ok(json!({
                "status": "TRY_AGAIN_LATER",
                "latestLedger": latest_ledger
            }));
        }
    }

    if let Some(drift) = state.inject_bad_seq_once.take() {
        if let Some(a) = state.classic_accounts.get_mut(&source_g) {
            a.seq_num += drift;
            let expected = a.seq_num + 1;
            return Ok(json!({
                "status": "ERROR",
                "errorResultXdr": format!("tx_bad_seq: expected {expected}, got {}", v1.tx.seq_num.0)
            }));
        }
    }

    // Strict sequence enforcement matching real Stellar Core!
    if v1.tx.seq_num.0 != acct.seq_num + 1 {
        return Ok(json!({
            "status": "ERROR",
            "errorResultXdr": format!("tx_bad_seq: expected {}, got {}", acct.seq_num + 1, v1.tx.seq_num.0)
        }));
    }

    // Verify outer Ed25519 signature.
    let pk = stellar_strkey::ed25519::PublicKey::from_string(&source_g)
        .map_err(|_| (-32602, "invalid source G".to_owned()))?;
    let verifying_key =
        VerifyingKey::from_bytes(&pk.0).map_err(|_| (-32602, "bad vk".to_owned()))?;
    let sig_valid = v1.signatures.iter().any(|dec| {
        if let Ok(arr) = <[u8; 64]>::try_from(dec.signature.as_slice()) {
            let sig = EdSignature::from_bytes(&arr);
            verifying_key.verify(&tx_hash_bytes, &sig).is_ok()
        } else {
            false
        }
    });
    if !sig_valid {
        return Ok(json!({ "status": "ERROR", "errorResultXdr": "tx_bad_auth" }));
    }

    // Apply operation & enforce ML-DSA auth.
    let op = v1
        .tx
        .operations
        .first()
        .ok_or((-32602, "empty ops".to_owned()))?;
    if let OperationBody::InvokeHostFunction(ihf) = &op.body {
        let mode = if ihf.auth.is_empty() {
            Some("record")
        } else {
            Some("enforce")
        };
        if let Err(err_msg) = execute_or_sim_host_fn(
            &mut state,
            &ihf.host_function,
            &ihf.auth,
            &source_g,
            mode,
            true,
            true,
        ) {
            return Ok(json!({ "status": "ERROR", "errorResultXdr": err_msg }));
        }
    }

    if let Some(a) = state.classic_accounts.get_mut(&source_g) {
        a.seq_num += 1;
    }
    state.ledger_seq += 1;
    let settled_ledger = state.ledger_seq;
    let now = tokio::time::Instant::now();
    state.send_tx_timestamps.push(now);
    let available_at = now + state.finality_delay;
    state.settled_txs.insert(
        tx_hash_hex.clone(),
        SettledMockTx {
            hash: tx_hash_hex.clone(),
            ledger: settled_ledger,
            available_at,
        },
    );

    Ok(json!({
        "status": "PENDING",
        "hash": tx_hash_hex,
        "latestLedger": settled_ledger
    }))
}

async fn handle_get_tx(
    ledger: &Arc<Mutex<MockLedgerState>>,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let (delay, notify, gate, _guard) = {
        let state = ledger.lock().await;
        let guard = state.enter_in_flight();
        (
            state.get_tx_delay,
            state.get_tx_started.clone(),
            state.get_tx_gate.clone(),
            guard,
        )
    };
    if let Some(n) = notify {
        n.notify_one();
    }
    if let Some(d) = delay {
        tokio::time::sleep(d).await;
    }
    if let Some(g) = gate {
        g.notified().await;
    }

    let hash = params
        .get("hash")
        .and_then(Value::as_str)
        .ok_or((-32602, "missing hash".to_owned()))?;
    let state = ledger.lock().await;
    if let Some(tx) = state.settled_txs.get(hash) {
        if tokio::time::Instant::now() >= tx.available_at {
            return Ok(json!({
                "status": "SUCCESS",
                "ledger": tx.ledger,
                "txHash": tx.hash,
                "resultXdr": ""
            }));
        }
    }
    Ok(json!({ "status": "NOT_FOUND" }))
}

fn execute_or_sim_host_fn(
    state: &mut MockLedgerState,
    host_fn: &HostFunction,
    auth: &[SorobanAuthorizationEntry],
    source_g: &str,
    auth_mode: Option<&str>,
    use_upgraded: bool,
    commit: bool,
) -> Result<(ScVal, Vec<SorobanAuthorizationEntry>), String> {
    match host_fn {
        HostFunction::UploadContractWasm(code) => {
            let hash = sha256_bytes(code.as_slice());
            if commit {
                state.uploaded_wasms.insert(hash);
            }
            Ok((
                ScVal::Bytes(stellar_xdr::ScBytes(
                    hash.to_vec().try_into().map_err(|_| "bytes".to_owned())?,
                )),
                Vec::new(),
            ))
        }
        HostFunction::CreateContract(args) => {
            let cid = compute_create_contract_id(state.network_id, &args.contract_id_preimage)?;
            if commit {
                state.deployed_contracts.insert(cid.clone());
                if state.factory_contract_id.is_some() && state.pulse_contract_id.is_none() {
                    state.pulse_contract_id = Some(cid.clone());
                }
            }
            Ok((
                ScVal::Address(strkey_to_sc_address(&cid).map_err(|e| e.to_string())?),
                Vec::new(),
            ))
        }
        HostFunction::CreateContractV2(args) => {
            let cid = compute_create_contract_id(state.network_id, &args.contract_id_preimage)?;
            if commit {
                state.deployed_contracts.insert(cid.clone());
                if state.factory_contract_id.is_none() {
                    state.factory_contract_id = Some(cid.clone());
                }
            }
            Ok((
                ScVal::Address(strkey_to_sc_address(&cid).map_err(|e| e.to_string())?),
                Vec::new(),
            ))
        }
        HostFunction::InvokeContract(invoke) => {
            let target = sc_address_to_strkey(&invoke.contract_address)
                .ok_or_else(|| "bad contract address".to_owned())?;
            let method = String::from_utf8_lossy(invoke.function_name.0.as_slice()).to_string();

            if method == "deploy_account" {
                if Some(target.as_str()) != state.factory_contract_id.as_deref()
                    || !state.deployed_contracts.contains(&target)
                {
                    return Err(format!(
                        "HostError: Error(Storage, MissingValue): factory contract {target} is not deployed"
                    ));
                }
                let Some(ScVal::Bytes(pk_bytes)) = invoke.args.first() else {
                    return Err("deploy_account expects BytesN<1952>".to_owned());
                };
                let pk_arr: [u8; ML_DSA_65_PK_LEN] = pk_bytes
                    .as_slice()
                    .try_into()
                    .map_err(|_| "public key length != 1952".to_owned())?;
                let c_addr =
                    derive_smart_account_address(&target, &state.network_passphrase, &pk_arr)
                        .map_err(|e| e.to_string())?;
                if commit {
                    state.deployed_contracts.insert(c_addr.clone());
                    state
                        .smart_accounts
                        .entry(c_addr.clone())
                        .or_insert(MockSmartAccount {
                            owner_pk: pk_arr,
                            is_frozen: false,
                            max_per_tx: None,
                        });
                }
                return Ok((
                    ScVal::Address(strkey_to_sc_address(&c_addr).map_err(|e| e.to_string())?),
                    Vec::new(),
                ));
            }

            if let Some(acct) = state.smart_accounts.get(&target).cloned() {
                match method.as_str() {
                    "is_frozen" => return Ok((ScVal::Bool(acct.is_frozen), Vec::new())),
                    "get_max_per_tx" => {
                        return Ok((
                            acct.max_per_tx.map_or(ScVal::Void, i128_to_scval),
                            Vec::new(),
                        ));
                    }
                    "get_owner" => {
                        let bytes = acct
                            .owner_pk
                            .to_vec()
                            .try_into()
                            .map_err(|_| "owner pk bytes".to_owned())?;
                        return Ok((ScVal::Bytes(stellar_xdr::ScBytes(bytes)), Vec::new()));
                    }
                    "rotate_signer" => {
                        let Some(ScVal::Bytes(pk_bytes)) = invoke.args.first() else {
                            return Err("rotate_signer expects BytesN<1952>".to_owned());
                        };
                        let new_pk: [u8; ML_DSA_65_PK_LEN] = pk_bytes
                            .as_slice()
                            .try_into()
                            .map_err(|_| "new_pk length != 1952".to_owned())?;
                        if new_pk.iter().all(|&b| b == 0) {
                            return Err("InvalidPublicKey (#5)".to_owned());
                        }
                        let recorded = handle_authorizer(
                            state,
                            &target,
                            source_g,
                            invoke,
                            auth,
                            auth_mode,
                            use_upgraded,
                            None,
                        )?;
                        if commit {
                            if let Some(acct_mut) = state.smart_accounts.get_mut(&target) {
                                acct_mut.owner_pk = new_pk;
                            }
                        }
                        return Ok((ScVal::Void, recorded));
                    }
                    _ => return Err(format!("unsupported smart account call {method}")),
                }
            }

            if method == "admin" {
                if let Some(issuer_g) = state.sac_admins.get(&target) {
                    return Ok((
                        ScVal::Address(strkey_to_sc_address(issuer_g).map_err(|e| e.to_string())?),
                        Vec::new(),
                    ));
                }
                return Err("no admin for SAC".to_owned());
            }

            if method == "balance" {
                let Some(ScVal::Address(holder)) = invoke.args.first() else {
                    return Err("balance expects Address".to_owned());
                };
                let holder_str =
                    sc_address_to_strkey(holder).ok_or_else(|| "bad addr".to_owned())?;
                let bal = state
                    .sac_balances
                    .get(&(target, holder_str))
                    .copied()
                    .unwrap_or(0);
                return Ok((i128_to_scval(bal), Vec::new()));
            }

            if let Some(custom_entries) = state
                .custom_recorded_auth
                .get(&(target.clone(), method.clone()))
                .cloned()
            {
                return Ok((ScVal::Void, custom_entries));
            }

            if method == "transfer" {
                let (Some(ScVal::Address(from_addr)), Some(ScVal::Address(to_addr)), Some(amt_val)) =
                    (invoke.args.first(), invoke.args.get(1), invoke.args.get(2))
                else {
                    return Err("transfer expects (from, to, amount)".to_owned());
                };
                let from_str =
                    sc_address_to_strkey(from_addr).ok_or_else(|| "bad from".to_owned())?;
                let to_str = sc_address_to_strkey(to_addr).ok_or_else(|| "bad to".to_owned())?;
                let amount = scval_to_i128(amt_val).ok_or_else(|| "bad amount".to_owned())?;
                if amount <= 0 {
                    return Err("transfer amount must be positive".to_owned());
                }

                let recorded = handle_authorizer(
                    state,
                    &from_str,
                    source_g,
                    invoke,
                    auth,
                    auth_mode,
                    use_upgraded,
                    Some(amount),
                )?;

                let cur_from = state
                    .sac_balances
                    .get(&(target.clone(), from_str.clone()))
                    .copied()
                    .unwrap_or(0);
                if cur_from < amount {
                    return Err(format!(
                        "insufficient SAC balance: have {cur_from}, need {amount}"
                    ));
                }

                if commit {
                    state
                        .sac_balances
                        .insert((target.clone(), from_str), cur_from - amount);
                    let cur_to = state
                        .sac_balances
                        .get(&(target.clone(), to_str.clone()))
                        .copied()
                        .unwrap_or(0);
                    state.sac_balances.insert((target, to_str), cur_to + amount);
                }

                return Ok((ScVal::Void, recorded));
            }

            if Some(target.as_str()) == state.pulse_contract_id.as_deref() && method == "attest" {
                let Some(ScVal::Address(author_addr)) = invoke.args.first() else {
                    return Err("attest expects author Address".to_owned());
                };
                let author_str =
                    sc_address_to_strkey(author_addr).ok_or_else(|| "bad author".to_owned())?;
                let recorded = handle_authorizer(
                    state,
                    &author_str,
                    source_g,
                    invoke,
                    auth,
                    auth_mode,
                    use_upgraded,
                    None,
                )?;
                if commit {
                    state
                        .attestations
                        .insert((target, author_str), "attested".to_owned());
                }
                return Ok((ScVal::Void, recorded));
            }

            // Generic contract simulation for unknown test contracts (e.g. UNVERIFIED_CONTRACT risk test).
            let mut recorded = Vec::new();
            if matches!(auth_mode, Some("record")) || auth.is_empty() {
                if let Some(ScVal::Address(first_addr)) = invoke.args.first() {
                    if let Some(addr_str) = sc_address_to_strkey(first_addr) {
                        if state.smart_accounts.contains_key(&addr_str) {
                            recorded = handle_authorizer(
                                state,
                                &addr_str,
                                source_g,
                                invoke,
                                auth,
                                auth_mode,
                                use_upgraded,
                                None,
                            )?;
                        }
                    }
                }
            }
            Ok((ScVal::Void, recorded))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_authorizer(
    state: &mut MockLedgerState,
    authorizer: &str,
    source_g: &str,
    invoke: &stellar_xdr::InvokeContractArgs,
    auth: &[SorobanAuthorizationEntry],
    auth_mode: Option<&str>,
    use_upgraded: bool,
    transfer_amount: Option<i128>,
) -> Result<Vec<SorobanAuthorizationEntry>, String> {
    if authorizer == source_g {
        let entry = source_account_auth_entry(invocation_from_args(invoke.clone(), vec![]));
        return Ok(vec![entry]);
    }

    if matches!(auth_mode, Some("record")) || auth.is_empty() {
        state.next_nonce += 1;
        let address = strkey_to_sc_address(authorizer).map_err(|e| e.to_string())?;
        let root_invocation = invocation_from_args(invoke.clone(), vec![]);
        let builder = if use_upgraded {
            AuthEntryBuilder::address_v2_sc(address, root_invocation)
        } else {
            AuthEntryBuilder::address_sc(address, root_invocation)
        };
        let entry = builder
            .with_nonce(state.next_nonce)
            .with_expiration_ledger(state.ledger_seq + 200)
            .build();
        return Ok(vec![entry]);
    }

    // Enforcing mode: verify ML-DSA-65 signature over Soroban auth payload for deployed TurqAccount.
    let acct = state
        .smart_accounts
        .get(authorizer)
        .ok_or_else(|| format!("missing account {authorizer}"))?;
    let is_self_recovery = sc_address_to_strkey(&invoke.contract_address).as_deref()
        == Some(authorizer)
        && matches!(
            invoke.function_name.0.as_slice(),
            b"set_frozen" | b"rotate_signer"
        );
    if acct.is_frozen && !is_self_recovery {
        return Err("AccountFrozen (#1)".to_owned());
    }
    if let (Some(cap), Some(amt)) = (acct.max_per_tx, transfer_amount) {
        if amt > cap {
            return Err("ExceedsMaxPerTx (#3)".to_owned());
        }
    }

    let authorizer_sc = strkey_to_sc_address(authorizer).map_err(|e| e.to_string())?;
    for entry in auth {
        let sig_val = match &entry.credentials {
            SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c)
                if c.address == authorizer_sc =>
            {
                &c.signature
            }
            _ => continue,
        };
        let ScVal::Bytes(sig_bytes) = sig_val else {
            return Err("invalid ML-DSA signature ScVal".to_owned());
        };
        let sig_arr: [u8; ML_DSA_65_SIG_LEN] = sig_bytes
            .as_slice()
            .try_into()
            .map_err(|_| "signature length != 3309".to_owned())?;
        let payload = compute_soroban_auth_payload(entry, state.network_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "missing auth payload".to_owned())?;
        turq_crypto::verify_soroban_auth_payload(&acct.owner_pk, &payload, &sig_arr)
            .map_err(|_| "CAP-0087 ML-DSA-65 __check_auth verification failed".to_owned())?;
        return Ok(auth.to_vec());
    }

    Err(format!("missing authorization entry for {authorizer}"))
}

fn compute_create_contract_id(
    network_id: [u8; 32],
    preimage_inner: &stellar_xdr::ContractIdPreimage,
) -> Result<String, String> {
    let preimage = stellar_xdr::HashIdPreimage::ContractId(stellar_xdr::HashIdPreimageContractId {
        network_id: Hash(network_id),
        contract_id_preimage: preimage_inner.clone(),
    });
    let encoded = preimage.to_xdr(Limits::none()).map_err(|e| e.to_string())?;
    let hash = sha256_bytes(&encoded);
    Ok(stellar_strkey::Contract(hash)
        .to_string()
        .as_str()
        .to_owned())
}

pub fn account_id_to_g(id: &AccountId) -> String {
    match &id.0 {
        PublicKey::PublicKeyTypeEd25519(Uint256(bytes)) => {
            stellar_strkey::ed25519::PublicKey(*bytes)
                .to_string()
                .as_str()
                .to_owned()
        }
    }
}

pub fn muxed_to_g(m: &stellar_xdr::MuxedAccount) -> String {
    match m {
        stellar_xdr::MuxedAccount::Ed25519(Uint256(b)) => stellar_strkey::ed25519::PublicKey(*b)
            .to_string()
            .as_str()
            .to_owned(),
        stellar_xdr::MuxedAccount::MuxedEd25519(inner) => {
            stellar_strkey::ed25519::PublicKey(inner.ed25519.0)
                .to_string()
                .as_str()
                .to_owned()
        }
    }
}

pub fn apply_headers(
    mut req: reqwest::RequestBuilder,
    headers: Vec<(&'static str, String)>,
) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        req = req.header(k, v);
    }
    req
}
