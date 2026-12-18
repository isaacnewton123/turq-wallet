//! Integration tests verifying that `Relayer` recovers cleanly when cached
//! `server_meta` contract IDs are missing on-chain (e.g., after an in-memory mock
//! restart or Testnet ledger reset).

mod common;

use reqwest::StatusCode;
use serde_json::{json, Value};
use turq_types::NATIVE_XLM_SAC_TESTNET;

use common::{generate_test_keypair, spawn_test_server};

#[tokio::test]
async fn stale_server_meta_auto_rebootstraps_and_unblocks_faucet() {
    let harness = spawn_test_server(|_| {}).await;
    let kp1 = generate_test_keypair();
    let pk1_hex = hex::encode(kp1.public_key_bytes());

    // 1. Deploy initial wallet -> bootstraps TurqFactory & TurqPulse and caches IDs in server_meta.
    let deploy1_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk1_hex }))
        .send()
        .await
        .expect("deploy 1");
    assert_eq!(deploy1_res.status(), StatusCode::OK);
    let deploy1: Value = deploy1_res.json().await.expect("deploy 1 json");
    let c1 = deploy1["c_address"].as_str().expect("c1").to_owned();
    let factory1 = deploy1["factory_contract_id"]
        .as_str()
        .expect("factory1")
        .to_owned();
    assert!(harness
        .state
        .rpc
        .is_contract_deployed(&factory1)
        .await
        .unwrap());
    assert!(harness.state.rpc.is_contract_deployed(&c1).await.unwrap());

    // 2. Simulate an in-memory mock-stellar restart or Testnet reset while turq.db stays intact.
    {
        let mut ledger = harness.stellar.ledger.lock().await;
        ledger.deployed_contracts.clear();
        ledger
            .deployed_contracts
            .insert(NATIVE_XLM_SAC_TESTNET.to_owned());
        ledger.smart_accounts.clear();
        ledger.classic_accounts.clear();
        ledger.uploaded_wasms.clear();
        ledger.factory_contract_id = None;
        ledger.pulse_contract_id = None;
    }

    assert!(!harness
        .state
        .rpc
        .is_contract_deployed(&factory1)
        .await
        .unwrap());
    assert!(!harness.state.rpc.is_contract_deployed(&c1).await.unwrap());

    // Faucet must reject before re-deployment with 404 ACCOUNT_NOT_DEPLOYED.
    let pre_fund = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .expect("pre_fund");
    assert_eq!(pre_fund.status(), StatusCode::NOT_FOUND);

    // 3. Calling deploy for the existing keypair auto-rebootstraps TurqFactory + TurqPulse and re-deploys c1.
    let redeploy1_res = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk1_hex }))
        .send()
        .await
        .expect("redeploy 1");
    assert_eq!(redeploy1_res.status(), StatusCode::OK);
    let redeploy1: Value = redeploy1_res.json().await.expect("redeploy 1 json");
    assert_eq!(redeploy1["c_address"], c1);
    assert_eq!(redeploy1["deployed"], true);
    assert!(harness.state.rpc.is_contract_deployed(&c1).await.unwrap());
    let pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .unwrap()
        .expect("pulse id");
    assert!(harness
        .state
        .rpc
        .is_contract_deployed(&pulse_id)
        .await
        .unwrap());

    // 4. Faucet now succeeds immediately for the recovered wallet.
    let fund1_res = harness
        .http
        .post(format!("{}/api/v1/accounts/{c1}/fund", harness.base_url))
        .send()
        .await
        .expect("fund 1");
    assert_eq!(fund1_res.status(), StatusCode::OK);
    let fund1: Value = fund1_res.json().await.expect("fund 1 json");
    assert_eq!(fund1["amount_stroops"], "1000000000");

    // 5. A brand-new keypair also deploys and funds cleanly after recovery.
    let kp2 = generate_test_keypair();
    let pk2_hex = hex::encode(kp2.public_key_bytes());
    let deploy2: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk2_hex }))
        .send()
        .await
        .expect("deploy 2")
        .json()
        .await
        .expect("deploy 2 json");
    let c2 = deploy2["c_address"].as_str().expect("c2");
    assert_eq!(deploy2["deployed"], true);
    let fund2_res = harness
        .http
        .post(format!("{}/api/v1/accounts/{c2}/fund", harness.base_url))
        .send()
        .await
        .expect("fund 2");
    assert_eq!(fund2_res.status(), StatusCode::OK);
}
