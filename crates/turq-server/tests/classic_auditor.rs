//! Classic Stellar G... account quantum exposure audit and regulated SAC compliance tests.

mod common;

use serde_json::{json, Value};
use turq_crypto::ML_DSA_65_PK_LEN;
use turq_server::tx_builder::{classic_asset_from_parts, derive_sac_address};
use turq_types::{
    ClassicAuditReport, ExposureTier, RiskFlag, StroopAmount, STELLAR_TESTNET_PASSPHRASE,
};

use common::{
    apply_headers, dummy_g_address, generate_test_keypair, sign_admin_headers, spawn_test_server,
};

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
    let pk: [u8; ML_DSA_65_PK_LEN] = *kp.public_key_bytes();
    let dep: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(pk) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_addr = dep["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(&reg_sac, &c_addr, 50_000_000)
        .await;

    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_addr,
        "label": "Regulated Asset Agent",
        "scopes": ["propose:transfer"],
        "per_tx_limit_stroops": "500000000",
        "daily_limit_stroops": "500000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .expect("body");
    let tok_json: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&kp, &c_addr, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .expect("tok")
    .json()
    .await
    .expect("json");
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
