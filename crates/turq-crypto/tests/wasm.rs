#![cfg(target_arch = "wasm32")]

use wasm_bindgen_test::*;

wasm_bindgen_test_configure!(run_in_browser);

#[wasm_bindgen_test]
fn browser_wasm_derivation_signing_and_vault_roundtrip() {
    use turq_crypto::{
        derive_smart_account_address, verify_offchain_message, verify_soroban_auth_payload,
        EncryptedVault, SecretMnemonic, TurqKeypair, VaultParams,
    };

    let m = SecretMnemonic::generate_24_words().expect("generate 24 words");
    let kp = TurqKeypair::from_mnemonic(&m).expect("derive keypair");
    let factory = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    let net = "Test SDF Network ; September 2015";
    let c_addr =
        derive_smart_account_address(factory, net, kp.public_key_bytes()).expect("c_address");

    let payload = [0x5Au8; 32];
    let soroban_sig = kp
        .sign_soroban_auth_payload(&payload)
        .expect("sign soroban");
    verify_soroban_auth_payload(kp.public_key_bytes(), &payload, &soroban_sig)
        .expect("verify soroban");

    let msg_sig = kp
        .sign_offchain_message("turq.local", &c_addr, 1_790_000_000, b"hello wasm")
        .expect("sign msg");
    verify_offchain_message(
        kp.public_key_bytes(),
        "turq.local",
        &c_addr,
        1_790_000_000,
        b"hello wasm",
        &msg_sig,
    )
    .expect("verify msg");

    let vault = EncryptedVault::encrypt_mnemonic(
        &m,
        "browser-pass",
        &c_addr,
        VaultParams {
            m_cost_kib: 8_192,
            t_cost: 1,
            p_cost: 1,
        },
    )
    .expect("encrypt vault");
    let decrypted = vault
        .decrypt_mnemonic("browser-pass")
        .expect("decrypt vault");
    assert_eq!(decrypted.phrase(), m.phrase());

    // Tampered Argon2id upper bound must fail fast without allocating GiBs in WASM.
    let mut poisoned = serde_json::to_string(&vault).expect("serialize vault");
    poisoned = poisoned.replace("\"m_cost_kib\":8192", "\"m_cost_kib\":4294967295");
    assert!(turq_crypto::wasm::wasm_unlock_vault(&poisoned, "browser-pass").is_err());

    // Browser onboarding and off-chain digest helpers.
    let generated_phrase =
        turq_crypto::wasm::wasm_generate_mnemonic().expect("wasm_generate_mnemonic");
    assert_eq!(generated_phrase.split_whitespace().count(), 24);
    let preview_json =
        turq_crypto::wasm::wasm_derive_public_identity(&generated_phrase, factory, net)
            .expect("wasm_derive_public_identity");
    let preview: serde_json::Value = serde_json::from_str(&preview_json).expect("preview json");
    assert_eq!(
        preview["public_key_hex"].as_str().map(str::len),
        Some(1952 * 2)
    );
    assert!(preview["c_address"]
        .as_str()
        .is_some_and(|s| s.starts_with('C')));

    let digest_hex = turq_crypto::wasm::wasm_compute_offchain_digest(
        "turq.local",
        &c_addr,
        1_790_000_000,
        "hello wasm",
    )
    .expect("wasm_compute_offchain_digest");
    assert_eq!(digest_hex.len(), 64);

    // WasmUnlockedSigner lifecycle: unlock once, sign all types, lock, and reject post-lock calls.
    let vault_json = serde_json::to_string(&vault).expect("serialize vault");
    assert!(turq_crypto::wasm::WasmUnlockedSigner::unlock(&vault_json, "wrong-pass").is_err());

    let mut signer = turq_crypto::wasm::WasmUnlockedSigner::unlock(&vault_json, "browser-pass")
        .expect("unlock signer");
    let identity_json = signer.public_identity_json().expect("public_identity_json");
    let identity: serde_json::Value =
        serde_json::from_str(&identity_json).expect("parse identity json");
    assert_eq!(identity["c_address"].as_str(), Some(c_addr.as_str()));
    assert_eq!(
        identity["public_key_hex"].as_str(),
        Some(kp.public_key_hex().as_str())
    );

    let payload_hex = hex::encode(payload);
    let cached_soroban_sig = signer
        .sign_soroban_auth(&payload_hex)
        .expect("sign_soroban_auth");
    let stateless_soroban_sig =
        turq_crypto::wasm::wasm_sign_soroban_auth(&vault_json, "browser-pass", &payload_hex)
            .expect("wasm_sign_soroban_auth");
    assert_eq!(cached_soroban_sig, stateless_soroban_sig);

    let cached_msg_sig = signer
        .sign_offchain_message("turq.local", 1_790_000_000, "hello wasm")
        .expect("sign_offchain_message");
    let stateless_msg_sig = turq_crypto::wasm::wasm_sign_offchain_message(
        &vault_json,
        "browser-pass",
        "turq.local",
        1_790_000_000,
        "hello wasm",
    )
    .expect("wasm_sign_offchain_message");
    assert_eq!(cached_msg_sig, stateless_msg_sig);

    let cached_admin_sig = signer
        .sign_admin_proof(
            1_790_000_000,
            "POST",
            "/api/v1/tokens",
            "{}",
            "nonce_wasm_test",
        )
        .expect("sign_admin_proof");
    let stateless_admin_sig = turq_crypto::wasm::wasm_sign_admin_proof(
        &vault_json,
        "browser-pass",
        1_790_000_000,
        "POST",
        "/api/v1/tokens",
        "{}",
        "nonce_wasm_test",
    )
    .expect("wasm_sign_admin_proof");
    assert_eq!(cached_admin_sig, stateless_admin_sig);

    // Extract 32-byte seed once, verify second extraction fails, and hydrate via from_seed.
    let seed_bytes = signer.take_seed().expect("take_seed once");
    assert_eq!(seed_bytes.len(), 32);
    assert!(signer.take_seed().is_err());

    let mut wrong_seed = seed_bytes.clone();
    wrong_seed[0] ^= 0xff;
    assert!(turq_crypto::wasm::WasmUnlockedSigner::from_seed(&vault_json, wrong_seed).is_err());
    assert!(turq_crypto::wasm::WasmUnlockedSigner::from_seed(&vault_json, vec![0u8; 16]).is_err());

    let mut seed_signer = turq_crypto::wasm::WasmUnlockedSigner::from_seed(&vault_json, seed_bytes)
        .expect("from_seed");
    assert!(seed_signer.take_seed().is_err());
    assert_eq!(
        seed_signer
            .sign_soroban_auth(&payload_hex)
            .expect("seed sign_soroban_auth"),
        cached_soroban_sig
    );
    seed_signer.lock();
    assert!(seed_signer.sign_soroban_auth(&payload_hex).is_err());

    signer.lock();
    assert!(signer.public_identity_json().is_err());
    assert!(signer.sign_soroban_auth(&payload_hex).is_err());
    assert!(signer
        .sign_offchain_message("turq.local", 1_790_000_000, "hello wasm")
        .is_err());
    assert!(signer
        .sign_admin_proof(
            1_790_000_000,
            "POST",
            "/api/v1/tokens",
            "{}",
            "nonce_wasm_test",
        )
        .is_err());
}
