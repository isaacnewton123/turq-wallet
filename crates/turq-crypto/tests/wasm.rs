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

    // Additive browser onboarding & off-chain digest helpers.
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
}
