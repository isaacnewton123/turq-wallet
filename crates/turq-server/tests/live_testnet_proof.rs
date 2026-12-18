//! Live Stellar Testnet Protocol 30 ("Bell") end-to-end CAP-0087 ML-DSA-65 proof test.
//!
//! Marked `#[ignore]` so offline unit/CI test runs stay hermetic; invoke manually against
//! live Stellar Testnet with `TURQ_FACTORY_CONTRACT_ID` and `TURQ_PULSE_CONTRACT_ID` set.

use sha2::{Digest, Sha256};
use stellar_xdr::{ScBytes, ScString, ScVal};
use tempfile::TempDir;
use turq_crypto::{SecretMnemonic, TurqKeypair};
use turq_server::{
    config::ServerConfig,
    tx_builder::{i128_to_scval, sign_soroban_auth_entries, strkey_to_sc_address},
    AppState,
};
use turq_types::{
    NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_FRIENDBOT_URL, STELLAR_TESTNET_HORIZON_URL,
    STELLAR_TESTNET_PASSPHRASE, STELLAR_TESTNET_RPC_URL,
};

#[tokio::test]
#[ignore = "live Stellar Testnet Protocol 30 CAP-0087 verification"]
async fn live_testnet_protocol_30_mldsa65_proof() {
    let factory_id = std::env::var("TURQ_FACTORY_CONTRACT_ID")
        .expect("TURQ_FACTORY_CONTRACT_ID must be set for live Testnet proof");
    let pulse_id = std::env::var("TURQ_PULSE_CONTRACT_ID")
        .expect("TURQ_PULSE_CONTRACT_ID must be set for live Testnet proof");

    let dir = TempDir::new().expect("tempdir");
    let cfg = ServerConfig {
        db_path: dir.path().join("turq.db").to_string_lossy().into_owned(),
        relayer_key_path: dir.path().join("relayer.key"),
        network_passphrase: STELLAR_TESTNET_PASSPHRASE.to_owned(),
        stellar_rpc_url: STELLAR_TESTNET_RPC_URL.to_owned(),
        stellar_horizon_url: STELLAR_TESTNET_HORIZON_URL.to_owned(),
        friendbot_url: Some(STELLAR_TESTNET_FRIENDBOT_URL.to_owned()),
        factory_contract_id: Some(factory_id.clone()),
        pulse_contract_id: Some(pulse_id.clone()),
        ..ServerConfig::default()
    };

    let state = AppState::initialize(cfg)
        .await
        .expect("AppState::initialize");
    state
        .relayer
        .ensure_funded()
        .await
        .expect("ensure relayer funded");

    let mnemonic = SecretMnemonic::generate_24_words().expect("generate 24 words");
    let kp = TurqKeypair::from_mnemonic(&mnemonic).expect("derive ML-DSA-65 keypair");
    let pk = kp.public_key_bytes();

    // 1. Deploy deterministic TurqAccount on Stellar Testnet via TurqFactory.
    let deploy = state
        .relayer
        .deploy_turq_account(pk)
        .await
        .expect("deploy TurqAccount on Testnet");
    assert!(deploy.deployed);
    let c_address = deploy.c_address.clone();
    println!("LIVE_C_ADDRESS={c_address}");
    println!(
        "DEPLOY_TX_HASH={}",
        deploy.tx_hash.as_deref().unwrap_or("already_deployed")
    );

    // 2. Fund the newly deployed C... Smart Account with 100 XLM via Native XLM SAC drip.
    let (faucet_receipt, drip_amount) = state
        .relayer
        .fund_smart_account_faucet(&c_address)
        .await
        .expect("fund Smart Account via XLM SAC faucet");
    assert_eq!(drip_amount.as_i128(), 1_000_000_000);
    println!("FAUCET_TX_HASH={}", faucet_receipt.tx_hash);

    // 3. Execute an ML-DSA-65 authorized Native XLM SAC transfer (2.5 XLM) on Protocol 30.
    let transfer_amount: i128 = 25_000_000;
    let from_sc = ScVal::Address(strkey_to_sc_address(&c_address).expect("from ScAddress"));
    let to_sc =
        ScVal::Address(strkey_to_sc_address(state.relayer.g_address()).expect("relayer ScAddress"));
    let (transfer_rec_xdr, transfer_ledger) = state
        .relayer
        .prepare_recording_proposal_xdr(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![from_sc, to_sc, i128_to_scval(transfer_amount)],
        )
        .await
        .expect("Recording Mode simulation for XLM SAC transfer");

    let signed_transfer_xdr = sign_soroban_auth_entries(
        &transfer_rec_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        transfer_ledger + 60,
    )
    .expect("sign XLM transfer with ML-DSA-65");

    let transfer_receipt = state
        .relayer
        .sponsor_and_submit(&signed_transfer_xdr)
        .await
        .expect("submit ML-DSA-65 XLM transfer to Stellar Testnet");
    println!(
        "MLDSA_TRANSFER_TX_HASH={} ledger={}",
        transfer_receipt.tx_hash, transfer_receipt.ledger
    );

    // 4. Execute an ML-DSA-65 authorized TurqPulse::attest call on Stellar Testnet.
    let digest: [u8; 32] = Sha256::digest(b"Turq Protocol 30 CAP-0087 ML-DSA-65 Live Proof").into();
    let author_sc = ScVal::Address(strkey_to_sc_address(&c_address).expect("author ScAddress"));
    let digest_sc = ScVal::Bytes(ScBytes(digest.to_vec().try_into().expect("32-byte digest")));
    let note_sc = ScVal::String(ScString(
        "Turq v0.1.0 CAP-0087 ML-DSA-65 verified on Stellar Protocol 30"
            .as_bytes()
            .to_vec()
            .try_into()
            .expect("note ScString"),
    ));

    let (attest_rec_xdr, attest_ledger) = state
        .relayer
        .prepare_recording_proposal_xdr(&pulse_id, "attest", vec![author_sc, digest_sc, note_sc])
        .await
        .expect("Recording Mode simulation for TurqPulse::attest");

    let signed_attest_xdr = sign_soroban_auth_entries(
        &attest_rec_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        attest_ledger + 60,
    )
    .expect("sign TurqPulse::attest with ML-DSA-65");

    let attest_receipt = state
        .relayer
        .sponsor_and_submit(&signed_attest_xdr)
        .await
        .expect("submit ML-DSA-65 TurqPulse::attest to Stellar Testnet");
    println!(
        "MLDSA_ATTEST_TX_HASH={} ledger={}",
        attest_receipt.tx_hash, attest_receipt.ledger
    );

    // 5. Confirm final XLM balance on-chain equals 97.5 XLM (975_000_000 stroops).
    let remaining_xlm = state
        .rpc
        .read_sac_balance(
            state.relayer.g_address(),
            NATIVE_XLM_SAC_TESTNET,
            &c_address,
        )
        .await
        .expect("read post-transfer SAC balance");
    assert_eq!(remaining_xlm.as_i128(), 975_000_000);
    println!("POST_TRANSFER_XLM_STROOPS={}", remaining_xlm.as_i128());
}
