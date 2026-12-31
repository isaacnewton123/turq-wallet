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
    assert!(turq_crypto::wasm::WasmUnlockedSigner::unlock(&poisoned, "browser-pass").is_err());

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
    assert_eq!(cached_soroban_sig, hex::encode(soroban_sig));

    let cached_msg_sig = signer
        .sign_offchain_message("turq.local", 1_790_000_000, "hello wasm")
        .expect("sign_offchain_message");
    assert_eq!(cached_msg_sig, hex::encode(msg_sig));

    let cached_admin_sig = signer
        .sign_admin_proof(
            1_790_000_000,
            "POST",
            "/api/v1/tokens",
            "{}",
            "nonce_wasm_test",
        )
        .expect("sign_admin_proof");
    assert_eq!(cached_admin_sig.len(), 3309 * 2);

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

    // Combined import_and_unlock + single-pass rebind_factory lifecycle.
    let mut imported = turq_crypto::wasm::WasmUnlockedSigner::import_and_unlock(
        m.phrase(),
        "browser-pass",
        factory,
        net,
    )
    .expect("import_and_unlock");
    let imported_meta: serde_json::Value =
        serde_json::from_str(&imported.metadata_json()).expect("parse imported metadata");
    let imported_vault_json = imported_meta["vault_json"]
        .as_str()
        .expect("imported vault_json");
    assert_eq!(imported_meta["c_address"].as_str(), Some(c_addr.as_str()));
    assert_eq!(
        imported_meta["public_key_hex"].as_str(),
        Some(kp.public_key_hex().as_str())
    );
    assert!(imported_meta.get("mnemonic_phrase").is_none());

    let mut imported_signer = imported.take_signer().expect("take_signer once");
    assert!(imported.take_signer().is_err());
    assert_eq!(
        imported_signer
            .sign_soroban_auth(&payload_hex)
            .expect("imported sign_soroban_auth"),
        hex::encode(soroban_sig)
    );
    assert_eq!(imported_signer.take_seed().expect("take_seed").len(), 32);

    // Vault produced by import_and_unlock is decryptable by WasmUnlockedSigner::unlock.
    let mut unlocked_imported =
        turq_crypto::wasm::WasmUnlockedSigner::unlock(imported_vault_json, "browser-pass")
            .expect("unlock imported vault");
    assert_eq!(
        unlocked_imported
            .sign_soroban_auth(&payload_hex)
            .expect("unlocked imported sign_soroban_auth"),
        hex::encode(soroban_sig)
    );
    unlocked_imported.lock();

    // Explicit c_address re-keying via import_for_account.
    let explicit_c_addr = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    assert!(turq_crypto::wasm::WasmUnlockedSigner::import_for_account(
        "not a valid mnemonic",
        "browser-pass",
        explicit_c_addr,
    )
    .is_err());

    let mut rekeyed = turq_crypto::wasm::WasmUnlockedSigner::import_for_account(
        m.phrase(),
        "browser-pass",
        explicit_c_addr,
    )
    .expect("import_for_account");
    let rekeyed_meta: serde_json::Value =
        serde_json::from_str(&rekeyed.metadata_json()).expect("parse rekeyed metadata");
    let rekeyed_vault_json = rekeyed_meta["vault_json"]
        .as_str()
        .expect("rekeyed vault_json");
    assert_eq!(rekeyed_meta["c_address"].as_str(), Some(explicit_c_addr));
    assert_eq!(
        rekeyed_meta["public_key_hex"].as_str(),
        Some(kp.public_key_hex().as_str())
    );
    assert_eq!(
        rekeyed_meta["public_key_sha256_hex"].as_str(),
        Some(hex::encode(kp.public_key_sha256()).as_str())
    );
    assert_eq!(
        rekeyed_meta["deploy_salt_hex"].as_str().map(str::len),
        Some(64)
    );
    assert!(rekeyed_meta.get("mnemonic_phrase").is_none());

    let mut rekeyed_signer = rekeyed.take_signer().expect("take rekeyed signer once");
    assert!(rekeyed.take_signer().is_err());
    let rekeyed_id: serde_json::Value = serde_json::from_str(
        &rekeyed_signer
            .public_identity_json()
            .expect("rekeyed public_identity_json"),
    )
    .expect("parse rekeyed identity");
    assert_eq!(rekeyed_id["c_address"].as_str(), Some(explicit_c_addr));
    assert_eq!(
        rekeyed_id["public_key_hex"].as_str(),
        Some(kp.public_key_hex().as_str())
    );
    assert_eq!(
        rekeyed_signer
            .sign_soroban_auth(&payload_hex)
            .expect("rekeyed sign_soroban_auth"),
        hex::encode(soroban_sig)
    );
    assert_eq!(
        rekeyed_signer.take_seed().expect("rekeyed take_seed").len(),
        32
    );
    assert!(rekeyed_signer.take_seed().is_err());
    rekeyed_signer.lock();

    // Vault produced by import_for_account is decryptable by WasmUnlockedSigner::unlock.
    let mut unlocked_rekeyed =
        turq_crypto::wasm::WasmUnlockedSigner::unlock(rekeyed_vault_json, "browser-pass")
            .expect("unlock rekeyed vault");
    let unlocked_rekeyed_id: serde_json::Value = serde_json::from_str(
        &unlocked_rekeyed
            .public_identity_json()
            .expect("unlocked rekeyed public_identity_json"),
    )
    .expect("parse unlocked rekeyed identity");
    assert_eq!(
        unlocked_rekeyed_id["c_address"].as_str(),
        Some(explicit_c_addr)
    );
    assert_eq!(
        unlocked_rekeyed
            .sign_soroban_auth(&payload_hex)
            .expect("unlocked rekeyed sign_soroban_auth"),
        hex::encode(soroban_sig)
    );
    unlocked_rekeyed.lock();

    // Single-pass factory rebind: abort preserves old c_address, commit updates c_address.
    let factory_b = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    let expected_c_addr_b =
        derive_smart_account_address(factory_b, net, kp.public_key_bytes()).expect("c_address_b");
    assert!(imported_signer
        .rebind_factory(imported_vault_json, "wrong-pass", factory_b, net)
        .is_err());

    let rebound_json = imported_signer
        .rebind_factory(imported_vault_json, "browser-pass", factory_b, net)
        .expect("rebind_factory");
    let rebound_meta: serde_json::Value =
        serde_json::from_str(&rebound_json).expect("parse rebound metadata");
    assert_eq!(
        rebound_meta["c_address"].as_str(),
        Some(expected_c_addr_b.as_str())
    );
    assert!(rebound_meta.get("mnemonic_phrase").is_none());

    // Abort discards staged c_address.
    imported_signer.abort_rebind();
    assert!(imported_signer.commit_rebind().is_err());
    let still_old: serde_json::Value = serde_json::from_str(
        &imported_signer
            .public_identity_json()
            .expect("still old identity"),
    )
    .expect("parse still old");
    assert_eq!(still_old["c_address"].as_str(), Some(c_addr.as_str()));

    // Rebind again and commit.
    let rebound_json_2 = imported_signer
        .rebind_factory(imported_vault_json, "browser-pass", factory_b, net)
        .expect("rebind_factory 2");
    let rebound_meta_2: serde_json::Value =
        serde_json::from_str(&rebound_json_2).expect("parse rebound metadata 2");
    let rebound_vault_json = rebound_meta_2["vault_json"]
        .as_str()
        .expect("rebound vault_json");
    imported_signer.commit_rebind().expect("commit_rebind");

    let updated_id: serde_json::Value = serde_json::from_str(
        &imported_signer
            .public_identity_json()
            .expect("updated identity"),
    )
    .expect("parse updated identity");
    assert_eq!(
        updated_id["c_address"].as_str(),
        Some(expected_c_addr_b.as_str())
    );

    // Rebound vault is decryptable with the same passphrase.
    let mut unlocked_rebound =
        turq_crypto::wasm::WasmUnlockedSigner::unlock(rebound_vault_json, "browser-pass")
            .expect("unlock rebound vault");
    unlocked_rebound.lock();
    imported_signer.lock();
}
