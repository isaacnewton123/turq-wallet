//! Classic Stellar G... account quantum exposure audit and regulated SAC compliance tests.

mod common;

use std::{sync::Arc, time::Duration};

use serde_json::json;
use tokio::sync::Barrier;
use turq_server::tx_builder::{classic_asset_from_parts, derive_sac_address};
use turq_types::{
    ClassicAuditReport, ExposureTier, McpErrorCode, RiskFlag, StroopAmount, NATIVE_XLM_SAC_TESTNET,
    STELLAR_TESTNET_PASSPHRASE,
};

use common::{dummy_g_address, generate_test_keypair, spawn_test_server};

#[tokio::test]
async fn auditor_classifies_all_five_exposure_tiers_and_reserve_math() {
    let harness = spawn_test_server(|_| {}).await;

    let g_unfunded = dummy_g_address(0);
    let g_dormant = dummy_g_address(1);
    let g_active = dummy_g_address(2);
    let g_multisig = dummy_g_address(3);
    let g_locked = dummy_g_address(4);

    // Dormant funded account with 2 subentries + 1 sponsoring - 1 sponsored -> 4 reserves = 2.0 XLM
    harness
        .stellar
        .insert_horizon_account(
            &g_dormant,
            json!({
                "subentry_count": 2,
                "num_sponsoring": 1,
                "num_sponsored": 1,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": {},
                "signers": [{ "key": &g_dormant, "weight": 1, "type": "ed25519_public_key" }],
                "balances": [{ "asset_type": "native", "balance": "10.0000000", "selling_liabilities": "1.0000000" }]
            }),
            vec![],
        )
        .await;

    // Active Ed25519 account with outbound successful tx
    harness
        .stellar
        .insert_horizon_account(
            &g_active,
            json!({
                "subentry_count": 0,
                "num_sponsoring": 0,
                "num_sponsored": 0,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": {},
                "signers": [{ "key": &g_active, "weight": 1, "type": "ed25519_public_key" }],
                "balances": [{ "asset_type": "native", "balance": "50.0000000" }]
            }),
            vec![json!({ "source_account": &g_active, "successful": true })],
        )
        .await;

    // Multisig Ed25519 where med threshold (2) > master weight (1)
    harness
        .stellar
        .insert_horizon_account(
            &g_multisig,
            json!({
                "subentry_count": 1,
                "thresholds": { "low_threshold": 1, "med_threshold": 2, "high_threshold": 2 },
                "flags": {},
                "signers": [
                    { "key": &g_multisig, "weight": 1, "type": "ed25519_public_key" },
                    { "key": &g_active, "weight": 1, "type": "ed25519_public_key" }
                ],
                "balances": [{ "asset_type": "native", "balance": "20.0000000" }]
            }),
            vec![],
        )
        .await;

    // Locked issuer (zero master weight, zero usable ed25519 signers)
    harness
        .stellar
        .insert_horizon_account(
            &g_locked,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": { "auth_immutable": true },
                "signers": [{ "key": &g_locked, "weight": 0, "type": "ed25519_public_key" }],
                "balances": [{ "asset_type": "native", "balance": "5.0000000" }]
            }),
            vec![],
        )
        .await;

    let fetch_audit = |g: &str| {
        let http = harness.http.clone();
        let url = format!("{}/api/v1/audit/{g}", harness.base_url);
        async move {
            let resp = http.get(url).send().await.expect("audit");
            assert_eq!(resp.status(), 200);
            resp.json::<ClassicAuditReport>().await.expect("report")
        }
    };

    let r_unfunded = fetch_audit(&g_unfunded).await;
    assert_eq!(r_unfunded.exposure_tier, ExposureTier::Unfunded);
    assert!(!r_unfunded.quantum_vulnerable);

    let r_dormant = fetch_audit(&g_dormant).await;
    assert_eq!(r_dormant.exposure_tier, ExposureTier::DormantStrkeyPublic);
    assert!(r_dormant.quantum_vulnerable);
    // (2 + 2 + 1 - 1) * 0.5 XLM = 2.0 XLM = 20_000_000 stroops
    assert_eq!(r_dormant.xlm_reserve_stroops, StroopAmount(20_000_000));
    // 10 XLM total - 2 XLM reserve - 1 XLM selling liabilities = 7 XLM
    assert_eq!(r_dormant.xlm_migratable_stroops, StroopAmount(70_000_000));

    let r_active = fetch_audit(&g_active).await;
    assert_eq!(r_active.exposure_tier, ExposureTier::ExposedActiveEd25519);
    assert!(r_active.quantum_vulnerable);

    let r_multisig = fetch_audit(&g_multisig).await;
    assert_eq!(
        r_multisig.exposure_tier,
        ExposureTier::ExposedMultisigEd25519
    );
    assert!(r_multisig.quantum_vulnerable);

    let r_locked = fetch_audit(&g_locked).await;
    assert_eq!(
        r_locked.exposure_tier,
        ExposureTier::LockedIssuerOrContractManaged
    );
    assert!(!r_locked.quantum_vulnerable);
}

#[tokio::test]
async fn auditor_flags_regulated_assets_and_propagates_regulated_asset_flag_to_mcp() {
    let harness = spawn_test_server(|_| {}).await;

    let issuer_reg = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    let holder_g = dummy_g_address(22);

    let reg_asset =
        classic_asset_from_parts("credit_alphanum4", Some("RWA"), Some(issuer_reg)).expect("asset");
    let reg_sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &reg_asset).expect("sac");

    // Register regulated issuer on Horizon & bind SAC admin in mock RPC.
    harness
        .stellar
        .insert_horizon_account(
            issuer_reg,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 0, "med_threshold": 0, "high_threshold": 0 },
                "flags": {
                    "auth_required": true,
                    "auth_revocable": true,
                    "auth_clawback_enabled": true,
                    "auth_immutable": false
                },
                "signers": [{ "key": issuer_reg, "weight": 1, "type": "ed25519_public_key" }],
                "balances": []
            }),
            vec![],
        )
        .await;
    harness.stellar.set_sac_admin(&reg_sac, issuer_reg).await;

    harness
        .stellar
        .insert_horizon_account(
            &holder_g,
            json!({
                "subentry_count": 2,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": {},
                "signers": [{ "key": &holder_g, "weight": 1, "type": "ed25519_public_key" }],
                "balances": [
                    { "asset_type": "native", "balance": "20.0000000" },
                    {
                        "asset_type": "credit_alphanum4",
                        "asset_code": "RWA",
                        "asset_issuer": issuer_reg,
                        "balance": "100.0000000",
                        "selling_liabilities": "10.0000000",
                        "is_authorized": false,
                        "is_clawback_enabled": true
                    }
                ]
            }),
            vec![json!({ "source_account": &holder_g, "successful": true })],
        )
        .await;

    let report: ClassicAuditReport = harness
        .http
        .get(format!("{}/api/v1/audit/{holder_g}", harness.base_url))
        .send()
        .await
        .expect("audit")
        .json()
        .await
        .expect("json");

    assert_eq!(report.assets.len(), 1);
    let asset = &report.assets[0];
    assert_eq!(asset.code, "RWA");
    assert_eq!(asset.sac_address, reg_sac);
    assert!(asset.sac_deployed);
    assert!(!asset.trustline_authorized);
    assert_eq!(asset.migratable_stroops, StroopAmount::ZERO);
    assert!(asset.flags.auth_required);
    assert!(asset.flags.auth_revocable);
    assert!(asset.flags.auth_clawback_enabled);
    assert!(asset
        .blocking_reasons
        .contains(&"TRUSTLINE_FROZEN".to_owned()));
    assert!(asset
        .blocking_reasons
        .contains(&"CLAWBACK_ENABLED".to_owned()));
    assert!(asset.blocking_reasons.contains(&"AUTH_REQUIRED".to_owned()));
    assert!(asset
        .blocking_reasons
        .contains(&"LIABILITIES_LOCKED".to_owned()));

    // Now verify proposing a transfer on that regulated SAC via Turq triggers `REGULATED_ASSET_FLAG`!
    let kp = generate_test_keypair();
    let dep = harness.deploy_account(&kp).await;
    let c_addr = dep["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(&reg_sac, &c_addr, 50_000_000)
        .await;

    let tok_json = harness
        .create_token(
            &kp,
            &c_addr,
            json!({
                "c_address": &c_addr,
                "label": "Regulated Asset Agent",
                "scopes": ["propose:transfer"],
                "per_tx_limit_stroops": "500000000",
                "daily_limit_stroops": "500000000",
                "allowed_recipients": [],
                "allowed_contracts": [],
                "ttl_seconds": 3600
            }),
        )
        .await;
    let raw_token = tok_json["raw_token"].as_str().expect("raw_token");
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(raw_token)
        .await
        .expect("auth");

    let proposal = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient: holder_g,
                asset_sac: reg_sac,
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .expect("propose transfer");
    assert!(proposal.risk_flags.contains(&RiskFlag::RegulatedAssetFlag));
    assert!(proposal.risk_flags.contains(&RiskFlag::NewRecipient));
}

#[tokio::test]
async fn propose_transfer_overlaps_regulated_check_and_simulation_preserving_flag() {
    let harness = spawn_test_server(|_| {}).await;

    let issuer_reg = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    let recipient_g = dummy_g_address(33);
    let reg_asset =
        classic_asset_from_parts("credit_alphanum4", Some("RWA"), Some(issuer_reg)).expect("asset");
    let reg_sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &reg_asset).expect("sac");

    harness
        .stellar
        .insert_horizon_account(
            issuer_reg,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 0, "med_threshold": 0, "high_threshold": 0 },
                "flags": {
                    "auth_required": true,
                    "auth_revocable": true,
                    "auth_clawback_enabled": true,
                    "auth_immutable": false
                },
                "signers": [{ "key": issuer_reg, "weight": 1, "type": "ed25519_public_key" }],
                "balances": []
            }),
            vec![],
        )
        .await;
    harness.stellar.set_sac_admin(&reg_sac, issuer_reg).await;

    let kp = generate_test_keypair();
    let dep = harness.deploy_account(&kp).await;
    let c_addr = dep["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(&reg_sac, &c_addr, 50_000_000)
        .await;
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_addr, 50_000_000)
        .await;

    let tok_json = harness
        .create_token(
            &kp,
            &c_addr,
            json!({
                "c_address": &c_addr,
                "label": "Parallel Transfer Agent",
                "scopes": ["propose:transfer"],
                "per_tx_limit_stroops": "500000000",
                "daily_limit_stroops": "500000000",
                "allowed_recipients": [],
                "allowed_contracts": [],
                "ttl_seconds": 3600
            }),
        )
        .await;
    let raw_token = tok_json["raw_token"].as_str().expect("raw_token");
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(raw_token)
        .await
        .expect("auth");

    // Synchronize the compliance admin lookup and transfer simulation with a 2-party barrier
    // so sequential execution would deterministically time out instead of relying on wall-clock timing.
    harness.stellar.reset_in_flight_metrics().await;
    harness
        .stellar
        .set_simulate_tx_barrier(Some(Arc::new(Barrier::new(2))))
        .await;

    let proposal = tokio::time::timeout(
        Duration::from_secs(5),
        harness.state.propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient: recipient_g.clone(),
                asset_sac: reg_sac,
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        ),
    )
    .await
    .expect("compliance lookup and transfer simulation must run concurrently")
    .expect("propose non-native transfer");
    harness.stellar.set_simulate_tx_barrier(None).await;

    assert!(
        proposal.risk_flags.contains(&RiskFlag::RegulatedAssetFlag),
        "regulated flag must be preserved when checks run concurrently"
    );
    assert!(
        harness.stellar.max_in_flight().await >= 2,
        "expected compliance lookup and transfer simulation to overlap in flight, observed max_in_flight={}",
        harness.stellar.max_in_flight().await
    );

    // Native XLM transfers must skip is_sac_regulated_asset completely (no extra RPC or Horizon calls).
    let sim_before = harness.stellar.simulate_tx_calls().await;
    let horizon_before = harness.stellar.horizon_account_calls().await;
    let xlm_proposal = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient: recipient_g,
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .expect("propose native xlm transfer");
    assert!(!xlm_proposal
        .risk_flags
        .contains(&RiskFlag::RegulatedAssetFlag));
    assert_eq!(
        harness.stellar.simulate_tx_calls().await - sim_before,
        1,
        "native XLM transfer should only run the transfer simulation"
    );
    assert_eq!(
        harness.stellar.horizon_account_calls().await - horizon_before,
        0,
        "native XLM transfer must not call Horizon"
    );
}

#[tokio::test]
async fn propose_transfer_returns_simulation_failed_when_non_native_sim_fails_concurrently() {
    let harness = spawn_test_server(|_| {}).await;

    let issuer_reg = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    let recipient_g = dummy_g_address(34);
    let reg_asset =
        classic_asset_from_parts("credit_alphanum4", Some("RWA"), Some(issuer_reg)).expect("asset");
    let reg_sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &reg_asset).expect("sac");

    harness
        .stellar
        .insert_horizon_account(
            issuer_reg,
            json!({
                "subentry_count": 0,
                "thresholds": { "low_threshold": 0, "med_threshold": 0, "high_threshold": 0 },
                "flags": {
                    "auth_required": true,
                    "auth_revocable": false,
                    "auth_clawback_enabled": false,
                    "auth_immutable": false
                },
                "signers": [{ "key": issuer_reg, "weight": 1, "type": "ed25519_public_key" }],
                "balances": []
            }),
            vec![],
        )
        .await;
    harness.stellar.set_sac_admin(&reg_sac, issuer_reg).await;

    let kp = generate_test_keypair();
    let dep = harness.deploy_account(&kp).await;
    let c_addr = dep["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(&reg_sac, &c_addr, 50_000_000)
        .await;

    let tok_json = harness
        .create_token(
            &kp,
            &c_addr,
            json!({
                "c_address": &c_addr,
                "label": "Sim Fail Agent",
                "scopes": ["propose:transfer"],
                "per_tx_limit_stroops": "500000000",
                "daily_limit_stroops": "500000000",
                "allowed_recipients": [],
                "allowed_contracts": [],
                "ttl_seconds": 3600
            }),
        )
        .await;
    let raw_token = tok_json["raw_token"].as_str().expect("raw_token");
    let auth_tok = harness
        .state
        .db
        .authenticate_bearer_token(raw_token)
        .await
        .expect("auth");

    harness
        .stellar
        .set_simulate_tx_delay(Some(Duration::from_millis(50)), None)
        .await;
    harness
        .stellar
        .set_horizon_account_delay(Some(Duration::from_millis(50)))
        .await;
    harness
        .stellar
        .set_fail_simulate_method("transfer", true)
        .await;

    let err = harness
        .state
        .propose_transfer_action(
            &auth_tok,
            &turq_types::ProposeTransferInput {
                recipient: recipient_g,
                asset_sac: reg_sac,
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .expect_err("expected simulation failure");
    assert_eq!(err.0, McpErrorCode::SimulationFailed);
    assert_eq!(err.1, "Stellar RPC Recording Mode simulation failed");
}

mod batch_and_parallel_tests {
    use std::{
        collections::{HashMap, HashSet},
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        },
        time::Duration,
    };

    use axum::{
        extract::{Path as AxumPath, State as AxumState},
        http::StatusCode,
        response::IntoResponse,
        routing::{get, post},
        Json, Router,
    };
    use serde::Deserialize;
    use serde_json::{json, Value};
    use stellar_xdr::{
        ContractDataDurability, ContractDataEntry, ContractExecutable, ExtensionPoint, Hash,
        LedgerEntryData, LedgerKey, Limits, ReadXdr, ScVal, WriteXdr,
    };
    use tokio::sync::{Barrier, Mutex};
    use turq_server::{
        auditor::ClassicAuditor,
        stellar_rpc::{StellarRpcClient, MAX_LEDGER_ENTRIES_BATCH},
        tx_builder::{classic_asset_from_parts, derive_sac_address, sc_address_to_strkey},
    };
    use turq_types::{AssetFlags, ExposureTier, StroopAmount, STELLAR_TESTNET_PASSPHRASE};

    use crate::common::{dummy_g_address, InFlightGuard};

    #[derive(Default)]
    struct InstrumentedMockState {
        accounts: HashMap<String, Value>,
        txs: HashMap<String, Vec<Value>>,
        deployed_contracts: HashSet<String>,
        per_request_delay: Duration,
        fail_txs_for: HashSet<String>,
        fail_accounts_for: HashSet<String>,
        fail_rpc_batch_sizes: HashSet<usize>,
        account_requests: Vec<String>,
        tx_requests: Vec<String>,
        rpc_ledger_entry_batch_sizes: Vec<usize>,
        in_flight: Arc<AtomicUsize>,
        max_in_flight: Arc<AtomicUsize>,
        stage2_holder: Option<String>,
        stage2_barrier: Option<Arc<Barrier>>,
        stage2_barrier_remaining: usize,
    }

    impl InstrumentedMockState {
        fn enter_in_flight(&self) -> InFlightGuard {
            InFlightGuard::enter(self.in_flight.clone(), &self.max_in_flight)
        }

        fn take_stage2_barrier(&mut self) -> Option<Arc<Barrier>> {
            if self.stage2_barrier_remaining > 0 {
                self.stage2_barrier_remaining -= 1;
                self.stage2_barrier.clone()
            } else {
                None
            }
        }
    }

    #[derive(Deserialize)]
    struct RpcReq {
        id: Value,
        method: String,
        #[serde(default)]
        params: Value,
    }

    async fn spawn_instrumented_mock(
        state: Arc<Mutex<InstrumentedMockState>>,
    ) -> (String, ClassicAuditor) {
        let app = Router::new()
            .route("/accounts/{g_address}", get(mock_account))
            .route("/accounts/{g_address}/transactions", get(mock_txs))
            .route("/rpc", post(mock_rpc))
            .with_state(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind instrumented mock");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base_url = format!("http://127.0.0.1:{}", addr.port());
        let rpc = StellarRpcClient::new(format!("{base_url}/rpc"), None).expect("rpc client");
        let auditor =
            ClassicAuditor::new(base_url.clone(), STELLAR_TESTNET_PASSPHRASE.to_owned(), rpc)
                .expect("auditor");
        (base_url, auditor)
    }

    async fn mock_account(
        AxumState(state): AxumState<Arc<Mutex<InstrumentedMockState>>>,
        AxumPath(g_address): AxumPath<String>,
    ) -> impl IntoResponse {
        let (delay, barrier, _in_flight_guard) = {
            let mut guard = state.lock().await;
            let in_flight_guard = guard.enter_in_flight();
            guard.account_requests.push(g_address.clone());
            let barrier = if guard.stage2_holder.as_deref() != Some(g_address.as_str()) {
                guard.take_stage2_barrier()
            } else {
                None
            };
            (guard.per_request_delay, barrier, in_flight_guard)
        };
        if let Some(b) = barrier {
            b.wait().await;
        }
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        let guard = state.lock().await;
        if guard.fail_accounts_for.contains(&g_address) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "status": 500 })),
            )
                .into_response();
        }
        if let Some(acct) = guard.accounts.get(&g_address) {
            return (StatusCode::OK, Json(acct.clone())).into_response();
        }
        (
            StatusCode::NOT_FOUND,
            Json(json!({ "status": 404, "title": "Resource Missing" })),
        )
            .into_response()
    }

    async fn mock_txs(
        AxumState(state): AxumState<Arc<Mutex<InstrumentedMockState>>>,
        AxumPath(g_address): AxumPath<String>,
    ) -> impl IntoResponse {
        let (delay, _in_flight_guard) = {
            let mut guard = state.lock().await;
            let in_flight_guard = guard.enter_in_flight();
            guard.tx_requests.push(g_address.clone());
            (guard.per_request_delay, in_flight_guard)
        };
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }
        let guard = state.lock().await;
        if guard.fail_txs_for.contains(&g_address) {
            return (StatusCode::OK, "not-valid-json").into_response();
        }
        let records = guard.txs.get(&g_address).cloned().unwrap_or_default();
        (
            StatusCode::OK,
            Json(json!({ "_embedded": { "records": records } })),
        )
            .into_response()
    }

    async fn mock_rpc(
        AxumState(state): AxumState<Arc<Mutex<InstrumentedMockState>>>,
        Json(req): Json<RpcReq>,
    ) -> impl IntoResponse {
        let (delay, barrier, _in_flight_guard) = {
            let mut guard = state.lock().await;
            let in_flight_guard = guard.enter_in_flight();
            let barrier = guard.take_stage2_barrier();
            (guard.per_request_delay, barrier, in_flight_guard)
        };
        if let Some(b) = barrier {
            b.wait().await;
        }
        if !delay.is_zero() {
            tokio::time::sleep(delay).await;
        }

        if req.method != "getLedgerEntries" {
            return (
                StatusCode::OK,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": req.id,
                    "error": { "code": -32601, "message": format!("unsupported method {}", req.method) }
                })),
            )
                .into_response();
        }

        let keys = req
            .params
            .get("keys")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut guard = state.lock().await;
        guard.rpc_ledger_entry_batch_sizes.push(keys.len());

        if guard.fail_rpc_batch_sizes.contains(&keys.len()) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "injected RPC chunk failure" })),
            )
                .into_response();
        }

        let mut entries = Vec::new();
        for key_val in &keys {
            let Some(key_b64) = key_val.as_str() else {
                continue;
            };
            let Ok(LedgerKey::ContractData(cd_key)) =
                LedgerKey::from_xdr_base64(key_b64, Limits::none())
            else {
                continue;
            };
            if let Some(cid) = sc_address_to_strkey(&cd_key.contract) {
                if guard.deployed_contracts.contains(&cid) {
                    let entry = LedgerEntryData::ContractData(ContractDataEntry {
                        ext: ExtensionPoint::V0,
                        contract: cd_key.contract,
                        key: ScVal::LedgerKeyContractInstance,
                        durability: ContractDataDurability::Persistent,
                        val: ScVal::ContractInstance(stellar_xdr::ScContractInstance {
                            executable: ContractExecutable::Wasm(Hash([9u8; 32])),
                            storage: None,
                        }),
                    });
                    let xdr = entry
                        .to_xdr_base64(Limits::none())
                        .expect("encode ContractDataEntry");
                    entries.push(json!({
                        "key": key_b64,
                        "xdr": xdr,
                        "lastModifiedLedgerSeq": 50_000
                    }));
                }
            }
        }

        (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": req.id,
                "result": {
                    "entries": entries,
                    "latestLedger": 50_000
                }
            })),
        )
            .into_response()
    }

    fn issuer_account_json(
        issuer: &str,
        auth_required: bool,
        auth_revocable: bool,
        auth_clawback_enabled: bool,
        auth_immutable: bool,
    ) -> Value {
        json!({
            "subentry_count": 0,
            "thresholds": { "low_threshold": 0, "med_threshold": 0, "high_threshold": 0 },
            "flags": {
                "auth_required": auth_required,
                "auth_revocable": auth_revocable,
                "auth_clawback_enabled": auth_clawback_enabled,
                "auth_immutable": auth_immutable
            },
            "signers": [{ "key": issuer, "weight": 0, "type": "ed25519_public_key" }],
            "balances": []
        })
    }

    fn populate_20_trustlines_10_issuers(
        state: &mut InstrumentedMockState,
        holder: &str,
    ) -> Vec<(String, String, String, bool)> {
        let mut balances = vec![json!({
            "asset_type": "native",
            "balance": "100.0000000",
            "selling_liabilities": "2.0000000"
        })];
        let mut expected = Vec::new();

        for i in 0..20_u8 {
            let issuer_idx = i % 10;
            let issuer = dummy_g_address(100 + issuer_idx);
            let code = format!("T{i:02}");
            let asset = classic_asset_from_parts("credit_alphanum4", Some(&code), Some(&issuer))
                .expect("classic asset");
            let sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &asset).expect("sac");
            let is_deployed = i % 2 == 0;
            if is_deployed {
                state.deployed_contracts.insert(sac.clone());
            }

            state.accounts.entry(issuer.clone()).or_insert_with(|| {
                issuer_account_json(
                    &issuer,
                    issuer_idx % 3 == 0,
                    issuer_idx % 2 == 0,
                    issuer_idx % 4 == 0,
                    issuer_idx % 5 == 0,
                )
            });

            balances.push(json!({
                "asset_type": "credit_alphanum4",
                "asset_code": code,
                "asset_issuer": issuer,
                "balance": format!("{}.0000000", 10 + u32::from(i)),
                "selling_liabilities": "1.0000000",
                "is_authorized": i % 7 != 0,
                "is_clawback_enabled": false
            }));
            expected.push((code, issuer, sac, is_deployed));
        }

        state.accounts.insert(
            holder.to_owned(),
            json!({
                "subentry_count": 20,
                "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                "flags": {},
                "signers": [{ "key": holder, "weight": 1, "type": "ed25519_public_key" }],
                "balances": balances
            }),
        );
        state.txs.insert(
            holder.to_owned(),
            vec![json!({ "source_account": holder, "successful": true })],
        );
        expected
    }

    #[tokio::test]
    async fn auditor_batches_sac_lookups_and_deduplicates_issuer_fetches() {
        let holder = dummy_g_address(50);
        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));
        let expected = {
            let mut guard = state.lock().await;
            populate_20_trustlines_10_issuers(&mut guard, &holder)
        };
        let (_url, auditor) = spawn_instrumented_mock(state.clone()).await;

        let report = auditor.audit(&holder).await.expect("audit");

        let guard = state.lock().await;
        // Exactly 1 batched getLedgerEntries call with all 20 unique SAC keys.
        assert_eq!(guard.rpc_ledger_entry_batch_sizes, vec![20]);
        // 1 holder account lookup + 10 unique issuer lookups = 11 account HTTP requests.
        assert_eq!(guard.account_requests.len(), 11);
        let issuer_reqs: Vec<&String> = guard
            .account_requests
            .iter()
            .filter(|addr| *addr != &holder)
            .collect();
        assert_eq!(issuer_reqs.len(), 10);
        assert_eq!(guard.tx_requests.len(), 1);

        // Verify exact asset order and deployment states.
        assert_eq!(report.assets.len(), 20);
        for (idx, ((code, issuer, sac, deployed), actual)) in
            expected.iter().zip(report.assets.iter()).enumerate()
        {
            assert_eq!(&actual.code, code, "asset code mismatch at index {idx}");
            assert_eq!(
                &actual.issuer, issuer,
                "asset issuer mismatch at index {idx}"
            );
            assert_eq!(
                &actual.sac_address, sac,
                "asset SAC mismatch at index {idx}"
            );
            assert_eq!(
                actual.sac_deployed, *deployed,
                "asset deployment mismatch at index {idx}"
            );
        }
    }

    #[tokio::test]
    async fn auditor_parallel_stages_meet_latency_budget_with_artificial_delay() {
        let holder = dummy_g_address(51);
        // 1 batched getLedgerEntries RPC + 8 concurrent issuer fetches (MAX_CONCURRENT_ISSUER_FETCHES = 8)
        // must all overlap in flight during stage 2.
        let expected_stage2_concurrency = 9;
        let state = Arc::new(Mutex::new(InstrumentedMockState {
            stage2_holder: Some(holder.clone()),
            stage2_barrier: Some(Arc::new(Barrier::new(expected_stage2_concurrency))),
            stage2_barrier_remaining: expected_stage2_concurrency,
            ..InstrumentedMockState::default()
        }));
        {
            let mut guard = state.lock().await;
            populate_20_trustlines_10_issuers(&mut guard, &holder);
        }
        let (_url, auditor) = spawn_instrumented_mock(state.clone()).await;

        let report = tokio::time::timeout(Duration::from_secs(5), auditor.audit(&holder))
            .await
            .expect("auditor stage-2 batched RPC and issuer fetches must execute concurrently")
            .expect("audit");

        assert_eq!(report.assets.len(), 20);
        let guard = state.lock().await;
        assert_eq!(
            guard.rpc_ledger_entry_batch_sizes,
            vec![20],
            "expected all 20 trustline SAC checks to be batched in 1 getLedgerEntries call"
        );
        let peak_in_flight = guard.max_in_flight.load(Ordering::SeqCst);
        assert!(
            peak_in_flight >= expected_stage2_concurrency,
            "expected at least {expected_stage2_concurrency} concurrent stage-2 requests (1 batched RPC + 8 issuer fetches), observed max_in_flight={peak_in_flight}"
        );
    }

    #[tokio::test]
    async fn auditor_second_audit_uses_issuer_cache_with_zero_issuer_requests() {
        let holder = dummy_g_address(52);
        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));
        {
            let mut guard = state.lock().await;
            populate_20_trustlines_10_issuers(&mut guard, &holder);
        }
        let (_url, auditor) = spawn_instrumented_mock(state.clone()).await;

        let first = auditor.audit(&holder).await.expect("first audit");
        {
            let mut guard = state.lock().await;
            guard.account_requests.clear();
            guard.rpc_ledger_entry_batch_sizes.clear();
        }

        let second = auditor.audit(&holder).await.expect("second audit");
        let guard = state.lock().await;
        // Only the holder account itself should be fetched; 0 issuer lookups.
        assert_eq!(guard.account_requests, vec![holder.clone()]);
        assert_eq!(guard.rpc_ledger_entry_batch_sizes, vec![20]);
        assert_eq!(first.assets, second.assets);
    }

    #[tokio::test]
    async fn auditor_parity_ordering_and_unfunded_404_ignores_tx_errors() {
        let holder = dummy_g_address(53);
        let unfunded = dummy_g_address(54);
        let issuer_a = dummy_g_address(150);
        let issuer_b = dummy_g_address(151);

        let asset_a =
            classic_asset_from_parts("credit_alphanum4", Some("AAA"), Some(&issuer_a)).unwrap();
        let sac_a = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &asset_a).unwrap();
        let asset_b =
            classic_asset_from_parts("credit_alphanum4", Some("BBB"), Some(&issuer_b)).unwrap();
        let sac_b = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &asset_b).unwrap();

        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));
        {
            let mut guard = state.lock().await;
            guard.fail_txs_for.insert(unfunded.clone());
            guard.deployed_contracts.insert(sac_b.clone());
            guard.accounts.insert(
                issuer_a.clone(),
                issuer_account_json(&issuer_a, true, true, true, false),
            );
            guard.accounts.insert(
                issuer_b.clone(),
                issuer_account_json(&issuer_b, false, false, false, true),
            );
            guard.accounts.insert(
                holder.clone(),
                json!({
                    "subentry_count": 3,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &holder, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": [
                        { "asset_type": "liquidity_pool_shares", "balance": "5.0000000" },
                        { "asset_type": "credit_alphanum4", "asset_code": "", "asset_issuer": &issuer_a, "balance": "1.0000000" },
                        {
                            "asset_type": "credit_alphanum4",
                            "asset_code": "AAA",
                            "asset_issuer": &issuer_a,
                            "balance": "50.0000000",
                            "selling_liabilities": "5.0000000",
                            "is_authorized": false,
                            "is_clawback_enabled": false
                        },
                        { "asset_type": "native", "balance": "25.0000000", "selling_liabilities": "1.5000000" },
                        {
                            "asset_type": "credit_alphanum4",
                            "asset_code": "BBB",
                            "asset_issuer": &issuer_b,
                            "balance": "80.0000000",
                            "selling_liabilities": "10.0000000",
                            "is_authorized": true,
                            "is_clawback_enabled": false
                        }
                    ]
                }),
            );
            guard.txs.insert(
                holder.clone(),
                vec![json!({ "source_account": &holder, "successful": true })],
            );
        }

        let (_url, auditor) = spawn_instrumented_mock(state).await;

        // 404 on /accounts/{unfunded} must return Unfunded immediately without propagating tx error.
        let unfunded_report = auditor.audit(&unfunded).await.expect("unfunded report");
        assert_eq!(unfunded_report.exposure_tier, ExposureTier::Unfunded);
        assert!(!unfunded_report.quantum_vulnerable);
        assert!(unfunded_report.assets.is_empty());
        assert_eq!(unfunded_report.xlm_balance_stroops, StroopAmount::ZERO);

        // Funded account parity checks: exact order, blocking_reasons order, flags, and stroop math.
        let report = auditor.audit(&holder).await.expect("funded report");
        assert_eq!(report.exposure_tier, ExposureTier::ExposedActiveEd25519);
        assert_eq!(report.xlm_balance_stroops, StroopAmount(250_000_000));
        // (2 + 3) * 0.5 XLM = 2.5 XLM = 25_000_000 stroops
        assert_eq!(report.xlm_reserve_stroops, StroopAmount(25_000_000));
        // 25.0 - 2.5 - 1.5 = 21.0 XLM = 210_000_000 stroops
        assert_eq!(report.xlm_migratable_stroops, StroopAmount(210_000_000));
        assert_eq!(report.assets.len(), 2);

        let a = &report.assets[0];
        assert_eq!(a.code, "AAA");
        assert_eq!(a.sac_address, sac_a);
        assert!(!a.sac_deployed);
        assert_eq!(a.migratable_stroops, StroopAmount::ZERO);
        assert_eq!(
            a.flags,
            AssetFlags {
                auth_required: true,
                auth_revocable: true,
                auth_clawback_enabled: true,
                auth_immutable: false,
            }
        );
        assert_eq!(
            a.blocking_reasons,
            vec![
                "TRUSTLINE_FROZEN".to_owned(),
                "CLAWBACK_ENABLED".to_owned(),
                "AUTH_REQUIRED".to_owned(),
                "LIABILITIES_LOCKED".to_owned(),
                "SAC_NOT_DEPLOYED".to_owned(),
            ]
        );

        let b = &report.assets[1];
        assert_eq!(b.code, "BBB");
        assert_eq!(b.sac_address, sac_b);
        assert!(b.sac_deployed);
        assert_eq!(b.migratable_stroops, StroopAmount(700_000_000));
        assert_eq!(
            b.flags,
            AssetFlags {
                auth_required: false,
                auth_revocable: false,
                auth_clawback_enabled: false,
                auth_immutable: true,
            }
        );
        assert_eq!(b.blocking_reasons, vec!["LIABILITIES_LOCKED".to_owned()]);
        assert!(report
            .recommended_action
            .contains("review issuer compliance blockers"));
    }

    #[tokio::test]
    async fn auditor_chunks_more_than_100_trustlines_in_get_ledger_entries() {
        let holder = dummy_g_address(55);
        let issuer = dummy_g_address(160);
        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));

        let mut expected_deployed = Vec::new();
        {
            let mut guard = state.lock().await;
            guard.accounts.insert(
                issuer.clone(),
                issuer_account_json(&issuer, false, false, false, true),
            );
            let mut balances = vec![json!({ "asset_type": "native", "balance": "100.0000000" })];
            for i in 0..125_u16 {
                let code = format!("A{i:03}");
                let asset =
                    classic_asset_from_parts("credit_alphanum4", Some(&code), Some(&issuer))
                        .unwrap();
                let sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &asset).unwrap();
                let deployed = i % 3 == 0;
                if deployed {
                    guard.deployed_contracts.insert(sac);
                }
                expected_deployed.push((code.clone(), deployed));
                balances.push(json!({
                    "asset_type": "credit_alphanum4",
                    "asset_code": code,
                    "asset_issuer": issuer,
                    "balance": "10.0000000"
                }));
            }
            guard.accounts.insert(
                holder.clone(),
                json!({
                    "subentry_count": 125,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &holder, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": balances
                }),
            );
        }

        let (_url, auditor) = spawn_instrumented_mock(state.clone()).await;
        let report = auditor.audit(&holder).await.expect("chunked audit");

        let guard = state.lock().await;
        let mut batch_sizes = guard.rpc_ledger_entry_batch_sizes.clone();
        batch_sizes.sort_unstable();
        assert_eq!(batch_sizes, vec![25, MAX_LEDGER_ENTRIES_BATCH]);

        assert_eq!(report.assets.len(), 125);
        for ((code, deployed), actual) in expected_deployed.iter().zip(report.assets.iter()) {
            assert_eq!(&actual.code, code);
            assert_eq!(actual.sac_deployed, *deployed);
            assert_eq!(
                actual
                    .blocking_reasons
                    .contains(&"SAC_NOT_DEPLOYED".to_owned()),
                !*deployed
            );
        }
    }

    #[tokio::test]
    async fn auditor_non_fatal_fallbacks_on_rpc_chunk_and_issuer_failures() {
        let holder = dummy_g_address(56);
        let failing_issuer = dummy_g_address(170);
        let ok_issuer = dummy_g_address(171);
        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));

        {
            let mut guard = state.lock().await;
            guard.fail_accounts_for.insert(failing_issuer.clone());
            // Fail the smaller second chunk (2 keys) while letting the first 100-key chunk succeed.
            guard.fail_rpc_batch_sizes.insert(2);
            guard.accounts.insert(
                ok_issuer.clone(),
                issuer_account_json(&ok_issuer, false, true, false, false),
            );

            let mut balances = vec![json!({ "asset_type": "native", "balance": "100.0000000" })];
            for i in 0..102_u16 {
                let issuer = if i == 0 { &failing_issuer } else { &ok_issuer };
                let code = format!("F{i:03}");
                let asset = classic_asset_from_parts("credit_alphanum4", Some(&code), Some(issuer))
                    .unwrap();
                let sac = derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &asset).unwrap();
                guard.deployed_contracts.insert(sac);
                balances.push(json!({
                    "asset_type": "credit_alphanum4",
                    "asset_code": code,
                    "asset_issuer": issuer,
                    "balance": "10.0000000"
                }));
            }
            guard.accounts.insert(
                holder.clone(),
                json!({
                    "subentry_count": 102,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &holder, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": balances
                }),
            );
        }

        let (_url, auditor) = spawn_instrumented_mock(state).await;
        let report = auditor.audit(&holder).await.expect("fallback audit");
        assert_eq!(report.assets.len(), 102);

        // First asset's issuer failed -> AssetFlags::default(), but its chunk (first 100) succeeded.
        assert_eq!(report.assets[0].flags, AssetFlags::default());
        assert!(report.assets[0].sac_deployed);

        // Second asset's issuer succeeded -> auth_revocable = true, chunk succeeded.
        assert!(report.assets[1].flags.auth_revocable);
        assert!(report.assets[1].sac_deployed);

        // Last 2 assets were in the failed 2-key RPC chunk -> treated as undeployed (false).
        assert!(!report.assets[100].sac_deployed);
        assert!(!report.assets[101].sac_deployed);
    }

    #[tokio::test]
    async fn auditor_emits_plain_language_recommendations_and_blocker_details_for_all_tiers_and_codes(
    ) {
        let active_plain_g = dummy_g_address(60);
        let active_reg_g = dummy_g_address(61);
        let multisig_g = dummy_g_address(62);
        let cosigner_g = dummy_g_address(63);
        let dormant_g = dummy_g_address(64);
        let locked_g = dummy_g_address(65);
        let unfunded_g = dummy_g_address(66);
        let reg_issuer = dummy_g_address(180);

        let state = Arc::new(Mutex::new(InstrumentedMockState::default()));
        {
            let mut guard = state.lock().await;
            guard.accounts.insert(
                reg_issuer.clone(),
                issuer_account_json(&reg_issuer, true, true, true, false),
            );

            // 1. Active exposed account without regulated blockers (with fractional trimmed XLM: 1250.5 - 10 = 1240.5)
            guard.accounts.insert(
                active_plain_g.clone(),
                json!({
                    "subentry_count": 0,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &active_plain_g, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": [{ "asset_type": "native", "balance": "1250.5000000" }]
                }),
            );
            guard.txs.insert(
                active_plain_g.clone(),
                vec![json!({ "source_account": &active_plain_g, "successful": true })],
            );

            // 2. Active exposed account with all 5 blocker codes on a single credit asset
            guard.accounts.insert(
                active_reg_g.clone(),
                json!({
                    "subentry_count": 1,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &active_reg_g, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": [
                        { "asset_type": "native", "balance": "101.5000000" },
                        {
                            "asset_type": "credit_alphanum4",
                            "asset_code": "REG1",
                            "asset_issuer": &reg_issuer,
                            "balance": "50.0000000",
                            "selling_liabilities": "10.0000000",
                            "is_authorized": false,
                            "is_clawback_enabled": true
                        }
                    ]
                }),
            );
            guard.txs.insert(
                active_reg_g.clone(),
                vec![json!({ "source_account": &active_reg_g, "successful": true })],
            );

            // 3. Multisig exposed account
            guard.accounts.insert(
                multisig_g.clone(),
                json!({
                    "subentry_count": 0,
                    "thresholds": { "low_threshold": 2, "med_threshold": 2, "high_threshold": 2 },
                    "flags": {},
                    "signers": [
                        { "key": &multisig_g, "weight": 1, "type": "ed25519_public_key" },
                        { "key": &cosigner_g, "weight": 1, "type": "ed25519_public_key" }
                    ],
                    "balances": [{ "asset_type": "native", "balance": "51.0000000" }]
                }),
            );

            // 4. Dormant account
            guard.accounts.insert(
                dormant_g.clone(),
                json!({
                    "subentry_count": 0,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &dormant_g, "weight": 1, "type": "ed25519_public_key" }],
                    "balances": [{ "asset_type": "native", "balance": "21.0000000" }]
                }),
            );

            // 5. Locked account
            guard.accounts.insert(
                locked_g.clone(),
                json!({
                    "subentry_count": 0,
                    "thresholds": { "low_threshold": 1, "med_threshold": 1, "high_threshold": 1 },
                    "flags": {},
                    "signers": [{ "key": &locked_g, "weight": 0, "type": "ed25519_public_key" }],
                    "balances": [{ "asset_type": "native", "balance": "10.0000000" }]
                }),
            );
        }

        let (_url, auditor) = spawn_instrumented_mock(state).await;

        let forbidden_jargon = [
            "Ed25519",
            "ML-DSA-65",
            "StrKey",
            "SAC",
            "CRITICAL:",
            "HIGH:",
            "MODERATE:",
            "INFO:",
            "TRUSTLINE_FROZEN",
            "CLAWBACK_ENABLED",
            "AUTH_REQUIRED",
            "LIABILITIES_LOCKED",
            "SAC_NOT_DEPLOYED",
            ".0000000",
        ];

        let assert_plain_copy = |text: &str| {
            assert!(!text.trim().is_empty(), "plain copy must be non-empty");
            for term in forbidden_jargon {
                assert!(
                    !text.contains(term),
                    "plain copy should not contain raw jargon `{term}`: {text}"
                );
            }
        };

        // 1. Active exposed (no regulated blockers)
        let r_active = auditor.audit(&active_plain_g).await.expect("active audit");
        assert_eq!(r_active.exposure_tier, ExposureTier::ExposedActiveEd25519);
        assert!(r_active.recommended_action.contains("CRITICAL:"));
        assert!(r_active.recommended_action_plain.contains("1,249.5 XLM"));
        assert_plain_copy(&r_active.recommended_action_plain);

        // 2. Active exposed with all 5 blocker codes
        let r_reg = auditor.audit(&active_reg_g).await.expect("regulated audit");
        assert_eq!(r_reg.exposure_tier, ExposureTier::ExposedActiveEd25519);
        assert!(r_reg.recommended_action_plain.contains("100 XLM"));
        assert_plain_copy(&r_reg.recommended_action_plain);
        assert_eq!(r_reg.assets.len(), 1);
        let asset = &r_reg.assets[0];
        let expected_codes = vec![
            "TRUSTLINE_FROZEN",
            "CLAWBACK_ENABLED",
            "AUTH_REQUIRED",
            "LIABILITIES_LOCKED",
            "SAC_NOT_DEPLOYED",
        ];
        assert_eq!(asset.blocking_reasons, expected_codes);
        assert_eq!(asset.blocking_reason_details.len(), 5);
        for (detail, expected_code) in asset
            .blocking_reason_details
            .iter()
            .zip(expected_codes.iter())
        {
            assert_eq!(detail.code, *expected_code);
            assert_plain_copy(&detail.message);
        }

        // 3. Multisig exposed
        let r_multi = auditor.audit(&multisig_g).await.expect("multisig audit");
        assert_eq!(r_multi.exposure_tier, ExposureTier::ExposedMultisigEd25519);
        assert!(r_multi.recommended_action.contains("HIGH:"));
        assert!(r_multi.recommended_action_plain.contains("50 XLM"));
        assert_plain_copy(&r_multi.recommended_action_plain);

        // 4. Dormant
        let r_dormant = auditor.audit(&dormant_g).await.expect("dormant audit");
        assert_eq!(r_dormant.exposure_tier, ExposureTier::DormantStrkeyPublic);
        assert!(r_dormant.recommended_action.contains("MODERATE:"));
        assert!(r_dormant.recommended_action_plain.contains("20 XLM"));
        assert_plain_copy(&r_dormant.recommended_action_plain);

        // 5. Locked
        let r_locked = auditor.audit(&locked_g).await.expect("locked audit");
        assert_eq!(
            r_locked.exposure_tier,
            ExposureTier::LockedIssuerOrContractManaged
        );
        assert!(r_locked.recommended_action.contains("INFO:"));
        assert_plain_copy(&r_locked.recommended_action_plain);

        // 6. Unfunded
        let r_unfunded = auditor.audit(&unfunded_g).await.expect("unfunded audit");
        assert_eq!(r_unfunded.exposure_tier, ExposureTier::Unfunded);
        assert!(r_unfunded.recommended_action.contains("INFO:"));
        assert_plain_copy(&r_unfunded.recommended_action_plain);
    }
}
