//! Integration tests verifying batched `getLedgerEntries` preflight behavior on
//! `POST /api/v1/accounts/deploy` and `Relayer::deploy_turq_account`.

mod common;

use std::sync::Arc;

use reqwest::StatusCode;
use serde_json::{json, Value};
use tokio::sync::Notify;
use turq_crypto::ML_DSA_65_PK_LEN;

use common::{generate_test_keypair, spawn_test_server};

#[tokio::test]
async fn steady_state_deploy_batches_preflight_and_owner_pk_into_single_rpc() {
    let harness = spawn_test_server(|_| {}).await;

    // 1. Warm up bootstrap contracts (TurqFactory + TurqPulse) and relayer funding.
    let kp_bootstrap = generate_test_keypair();
    let pk_bootstrap_hex = hex::encode(kp_bootstrap.public_key_bytes());
    let warmup = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_bootstrap_hex }))
        .send()
        .await
        .expect("warmup deploy");
    assert_eq!(warmup.status(), StatusCode::OK);
    let warmup_json: Value = warmup.json().await.expect("warmup json");
    let bootstrap_c_addr = warmup_json["c_address"]
        .as_str()
        .expect("bootstrap c_address")
        .to_owned();

    // 2. Steady-state preflight for a NEW account executes exactly 1 getLedgerEntries RPC
    //    (down from 3 sequential RPCs for factory, pulse, and c_address).
    let kp_new = generate_test_keypair();
    let pk_new_bytes = kp_new.public_key_bytes();
    let pk_new_hex = hex::encode(pk_new_bytes);

    let before_preflight = harness.stellar.get_ledger_entries_calls().await;
    let preflight = harness
        .state
        .relayer
        .preflight_deploy_account(pk_new_bytes)
        .await
        .expect("steady-state new account preflight");
    let after_preflight = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(
        after_preflight - before_preflight,
        1,
        "steady-state new account preflight must issue exactly 1 batched getLedgerEntries RPC"
    );
    assert!(preflight.already_deployed.is_none());

    // Full HTTP POST /api/v1/accounts/deploy for a NEW account in steady state:
    //   1 batched preflight getLedgerEntries
    // + 1 relayer sequence getLedgerEntries
    // + 1 post-deploy existence verification getLedgerEntries
    // = 3 total (down from 5 before batching).
    let before_new_deploy = harness.stellar.get_ledger_entries_calls().await;
    let new_deploy_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_new_hex }))
        .send()
        .await
        .expect("new account deploy");
    let after_new_deploy = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(new_deploy_res.status(), StatusCode::OK);
    let new_deploy: Value = new_deploy_res.json().await.expect("new deploy json");
    assert_eq!(new_deploy["deployed"], true);
    assert_eq!(new_deploy["already_deployed"], false);
    assert!(new_deploy["tx_hash"].as_str().is_some());
    assert_eq!(
        after_new_deploy - before_new_deploy,
        3,
        "steady-state new account HTTP deploy must issue 1 preflight + 1 relayer seq + 1 post-deploy getLedgerEntries RPC"
    );

    // 3. Steady-state HTTP POST /api/v1/accounts/deploy for an ALREADY-DEPLOYED account executes
    //    exactly 1 getLedgerEntries RPC total (down from 4).
    //    Also verify it syncs SQLite from the on-chain OwnerPk when SQLite has a rotated/older key.
    let kp_rotated = generate_test_keypair();
    let rotated_pk = kp_rotated.public_key_bytes();
    let rotated_pk_hex = hex::encode(rotated_pk);
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger
            .smart_accounts
            .get_mut(&bootstrap_c_addr)
            .expect("smart account exists")
            .owner_pk = *rotated_pk;
    }

    let before_idempotent_http = harness.stellar.get_ledger_entries_calls().await;
    let idempotent_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_bootstrap_hex }))
        .send()
        .await
        .expect("idempotent HTTP deploy");
    let after_idempotent_http = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(idempotent_res.status(), StatusCode::OK);
    let idempotent: Value = idempotent_res.json().await.expect("idempotent json");
    assert_eq!(idempotent["c_address"], bootstrap_c_addr);
    assert_eq!(idempotent["deployed"], true);
    assert_eq!(idempotent["already_deployed"], true);
    assert!(idempotent["tx_hash"].is_null());
    assert_eq!(
        after_idempotent_http - before_idempotent_http,
        1,
        "steady-state already-deployed HTTP deploy must issue exactly 1 getLedgerEntries RPC total"
    );

    let synced_wallet = harness
        .state
        .db
        .get_wallet(&bootstrap_c_addr)
        .await
        .expect("db get_wallet")
        .expect("wallet row exists");
    assert_eq!(synced_wallet.ml_dsa_pk_hex, rotated_pk_hex);

    // 4. Relayer::deploy_turq_account shares the same batched preflight path (1 RPC total).
    let before_relayer_call = harness.stellar.get_ledger_entries_calls().await;
    let outcome = harness
        .state
        .relayer
        .deploy_turq_account(kp_bootstrap.public_key_bytes())
        .await
        .expect("relayer idempotent deploy");
    let after_relayer_call = harness.stellar.get_ledger_entries_calls().await;
    assert!(outcome.already_deployed);
    assert!(outcome.deployed);
    assert!(outcome.tx_hash.is_none());
    assert_eq!(
        after_relayer_call - before_relayer_call,
        1,
        "Relayer::deploy_turq_account for an already-deployed account must issue exactly 1 getLedgerEntries RPC total"
    );
}

#[tokio::test]
async fn already_deployed_missing_or_zero_owner_pk_fails_closed_in_single_rpc() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("initial deploy");
    assert_eq!(deploy_res.status(), StatusCode::OK);
    let deploy_json: Value = deploy_res.json().await.expect("deploy json");
    let c_address = deploy_json["c_address"]
        .as_str()
        .expect("c_address")
        .to_owned();

    // Case 1: All-zero OwnerPk on-chain -> must fail closed with 502 (AppError::UpstreamRpc) in 1 RPC.
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger
            .smart_accounts
            .get_mut(&c_address)
            .expect("smart account")
            .owner_pk = [0u8; ML_DSA_65_PK_LEN];
    }
    let before_zero = harness.stellar.get_ledger_entries_calls().await;
    let zero_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("zero owner pk deploy");
    let after_zero = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(zero_res.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(after_zero - before_zero, 1);

    // Case 2: Contract instance exists on-chain with empty storage (missing OwnerPk) -> fail closed.
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger.smart_accounts.remove(&c_address);
        assert!(ledger.deployed_contracts.contains(&c_address));
    }
    let before_missing = harness.stellar.get_ledger_entries_calls().await;
    let missing_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("missing owner pk deploy");
    let after_missing = harness.stellar.get_ledger_entries_calls().await;
    assert_eq!(missing_res.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(after_missing - before_missing, 1);
}

#[tokio::test]
async fn concurrent_owner_pk_rotation_during_batched_preflight_does_not_revert_sqlite() {
    let harness = spawn_test_server(|_| {}).await;
    let kp_initial = generate_test_keypair();
    let pk_initial_hex = hex::encode(kp_initial.public_key_bytes());

    let deploy_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_initial_hex }))
        .send()
        .await
        .expect("initial deploy");
    assert_eq!(deploy_res.status(), StatusCode::OK);
    let deploy_json: Value = deploy_res.json().await.expect("deploy json");
    let c_address = deploy_json["c_address"]
        .as_str()
        .expect("c_address")
        .to_owned();

    // Pause the next getLedgerEntries RPC so we can simulate a concurrent key rotation in SQLite
    // after the preflight captured pk_sync_generation and read the older on-chain OwnerPk.
    let started = Arc::new(Notify::new());
    let gate = Arc::new(Notify::new());
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger.ledger_entries_started = Some(started.clone());
        ledger.ledger_entries_gate = Some(gate.clone());
    }

    let http = harness.http.clone();
    let url = format!("{}/api/v1/accounts/deploy", harness.base_url);
    let body = json!({ "ml_dsa_public_key_hex": pk_initial_hex });
    let deploy_task = tokio::spawn(async move {
        http.post(url)
            .json(&body)
            .send()
            .await
            .expect("gated deploy request")
    });

    // Wait until the batched getLedgerEntries RPC has read the older OwnerPk and is paused.
    started.notified().await;

    // Concurrently rotate the wallet's OwnerPk in SQLite (which bumps pk_sync_generation).
    let kp_rotated = generate_test_keypair();
    let rotated_pk_hex = hex::encode(kp_rotated.public_key_bytes());
    harness
        .state
        .db
        .update_wallet_pk(&c_address, &rotated_pk_hex)
        .await
        .expect("concurrent rotation update");

    // Release the paused batched preflight RPC.
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger.ledger_entries_started = None;
        ledger.ledger_entries_gate = None;
    }
    gate.notify_waiters();

    let resp = deploy_task.await.expect("deploy task join");
    assert_eq!(resp.status(), StatusCode::OK);

    // SQLite must still hold the newer rotated key, not revert to kp_initial.
    let wallet = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .expect("db get_wallet")
        .expect("wallet exists");
    assert_eq!(
        wallet.ml_dsa_pk_hex, rotated_pk_hex,
        "stale batched preflight read must not overwrite concurrently rotated OwnerPk"
    );
}

#[tokio::test]
async fn pinned_missing_factory_fails_without_bootstrapping_in_single_rpc() {
    let missing_factory = stellar_strkey::Contract([0xABu8; 32])
        .to_string()
        .as_str()
        .to_owned();
    let pinned_pulse = stellar_strkey::Contract([0xCDu8; 32])
        .to_string()
        .as_str()
        .to_owned();
    let missing_factory_cfg = missing_factory.clone();
    let harness = spawn_test_server(move |cfg| {
        cfg.factory_contract_id = Some(missing_factory_cfg);
        cfg.pulse_contract_id = Some(pinned_pulse);
    })
    .await;

    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let before_calls = harness.stellar.get_ledger_entries_calls().await;
    let before_sends = harness.stellar.send_tx_count().await;
    let res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("pinned missing factory deploy");
    let after_calls = harness.stellar.get_ledger_entries_calls().await;
    let after_sends = harness.stellar.send_tx_count().await;

    assert_eq!(res.status(), StatusCode::BAD_GATEWAY);
    let body: Value = res.json().await.expect("error json");
    let msg = body.to_string();
    assert!(
        msg.contains(&missing_factory),
        "expected error message to mention pinned factory {missing_factory}, got: {msg}"
    );
    assert_eq!(
        after_sends, before_sends,
        "must not attempt bootstrap transactions when TURQ_FACTORY_CONTRACT_ID is pinned and missing"
    );
    assert_eq!(
        after_calls - before_calls,
        1,
        "pinned missing factory should fail in 1 batched getLedgerEntries RPC"
    );
}

#[tokio::test]
async fn missing_unpinned_pulse_triggers_fallback_auto_rebootstrap() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    // Initial deploy bootstraps both TurqFactory and TurqPulse.
    let res1 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("initial deploy");
    assert_eq!(res1.status(), StatusCode::OK);

    let pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .expect("current_pulse_id")
        .expect("pulse_id present");

    // Remove only TurqPulse from the mock ledger while keeping TurqFactory and c_address intact.
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger.deployed_contracts.remove(&pulse_id);
        ledger.pulse_contract_id = None;
    }
    assert!(!harness
        .state
        .rpc
        .is_contract_deployed(&pulse_id)
        .await
        .expect("pulse absent check"));

    // Next deploy must detect missing pulse in the batched preflight and auto-rebootstrap it.
    let res2 = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("recover pulse deploy");
    assert_eq!(res2.status(), StatusCode::OK);

    let recovered_pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .expect("recovered current_pulse_id")
        .expect("recovered pulse_id present");
    assert!(
        harness
            .state
            .rpc
            .is_contract_deployed(&recovered_pulse_id)
            .await
            .expect("recovered pulse deployed check"),
        "TurqPulse must be re-bootstrapped when missing on-chain"
    );
}
