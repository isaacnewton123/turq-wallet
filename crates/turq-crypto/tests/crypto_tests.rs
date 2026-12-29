#![cfg(not(target_arch = "wasm32"))]

use proptest::prelude::*;
use turq_crypto::{
    build_admin_proof_payload, compute_offchain_message_digest, derive_account_salt,
    derive_smart_account_address, hash_scoped_token, sign_admin_proof, verify_admin_proof,
    verify_offchain_message, verify_scoped_token_hash, verify_soroban_auth_payload, CryptoError,
    EncryptedVault, MlDsaSeed, SecretMnemonic, TurqKeypair, VaultParams, ADMIN_PROOF_DOMAIN,
    CONTEXT_ADMIN_PROOF, CONTEXT_OFFCHAIN_MSG, CONTEXT_ONCHAIN_AUTH, MAX_ARGON2_M_COST_KIB,
    MAX_ARGON2_P_COST, MAX_ARGON2_T_COST, MIN_ARGON2_M_COST_KIB, MIN_ARGON2_P_COST,
    MIN_ARGON2_T_COST, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN,
};

// Standard BIP-39 24-word test vector ("abandon" x23 + "art")
const TEST_MNEMONIC_24: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

// 12-word valid BIP-39 phrase that must be rejected by Turq (24-word minimum)
const TEST_MNEMONIC_12: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const TEST_FACTORY_C: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const TEST_NETWORK_PASSPHRASE: &str = "Test SDF Network ; September 2015";

#[test]
fn mnemonic_generation_and_24_word_enforcement() {
    let generated = SecretMnemonic::generate_24_words().unwrap();
    assert_eq!(generated.phrase().split_whitespace().count(), 24);
    let reparsed = SecretMnemonic::parse_24_words(generated.phrase()).unwrap();
    assert_eq!(generated.phrase(), reparsed.phrase());

    // Reject 12-word mnemonic and invalid checksums
    assert_eq!(
        SecretMnemonic::parse_24_words(TEST_MNEMONIC_12).unwrap_err(),
        CryptoError::InvalidMnemonic
    );
    assert_eq!(
        SecretMnemonic::parse_24_words("not a valid mnemonic phrase").unwrap_err(),
        CryptoError::InvalidMnemonic
    );

    // Ensure Debug output never leaks secret phrase or seed
    let debug_str = format!("{generated:?}");
    assert!(!debug_str.contains(generated.phrase()));
    assert!(debug_str.contains("REDACTED"));
}

#[test]
fn deterministic_hkdf_mldsa65_and_address_derivation() {
    let m1 = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let m2 = SecretMnemonic::parse_24_words(&TEST_MNEMONIC_24.to_uppercase()).unwrap();

    let s1 = MlDsaSeed::from_mnemonic(&m1).unwrap();
    let s2 = MlDsaSeed::from_mnemonic(&m2).unwrap();
    assert_eq!(s1.as_bytes(), s2.as_bytes());
    assert!(format!("{s1:?}").contains("REDACTED"));

    let kp1 = TurqKeypair::from_mnemonic(&m1).unwrap();
    let kp2 = TurqKeypair::from_seed(&s2);
    assert_eq!(kp1.public_key_bytes(), kp2.public_key_bytes());
    assert_eq!(kp1.public_key_bytes().len(), ML_DSA_65_PK_LEN);
    assert_ne!(kp1.public_key_bytes(), &[0u8; ML_DSA_65_PK_LEN]);

    let salt1 = derive_account_salt(kp1.public_key_bytes());
    let salt2 = derive_account_salt(kp2.public_key_bytes());
    assert_eq!(salt1, salt2);
    assert_ne!(salt1, [0u8; 32]);

    let addr1 = derive_smart_account_address(
        TEST_FACTORY_C,
        TEST_NETWORK_PASSPHRASE,
        kp1.public_key_bytes(),
    )
    .unwrap();
    let addr2 = derive_smart_account_address(
        TEST_FACTORY_C,
        TEST_NETWORK_PASSPHRASE,
        kp2.public_key_bytes(),
    )
    .unwrap();
    assert_eq!(addr1, addr2);
    assert!(addr1.starts_with('C'));
    assert_eq!(addr1.len(), 56);
}

#[test]
fn soroban_and_offchain_signatures_verify_and_resist_bitflips_and_cross_context_replay() {
    assert_ne!(CONTEXT_ONCHAIN_AUTH, CONTEXT_OFFCHAIN_MSG);

    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let pk = kp.public_key_bytes();
    let c_addr = derive_smart_account_address(TEST_FACTORY_C, TEST_NETWORK_PASSPHRASE, pk).unwrap();

    // 1. Soroban auth signing & 1-bit forgery checks
    let payload = [0x42u8; 32];
    let sig = kp.sign_soroban_auth_payload(&payload).unwrap();
    assert_eq!(sig.len(), ML_DSA_65_SIG_LEN);
    assert!(verify_soroban_auth_payload(pk, &payload, &sig).is_ok());

    let mut bad_sig = sig;
    bad_sig[0] ^= 0x01;
    assert_eq!(
        verify_soroban_auth_payload(pk, &payload, &bad_sig),
        Err(CryptoError::InvalidSignature)
    );

    let mut bad_payload = payload;
    bad_payload[31] ^= 0x01;
    assert_eq!(
        verify_soroban_auth_payload(pk, &bad_payload, &sig),
        Err(CryptoError::InvalidSignature)
    );

    // 2. Off-chain message signing & domain isolation
    let msg = b"Authenticate to Turq Pulse";
    let msg_sig = kp
        .sign_offchain_message("pulse.turq.local", &c_addr, 1_790_000_000, msg)
        .unwrap();
    assert!(verify_offchain_message(
        pk,
        "pulse.turq.local",
        &c_addr,
        1_790_000_000,
        msg,
        &msg_sig
    )
    .is_ok());
    assert_eq!(
        verify_offchain_message(pk, "evil.example", &c_addr, 1_790_000_000, msg, &msg_sig),
        Err(CryptoError::InvalidSignature)
    );

    // Cross-protocol check: even if raw 32-byte off-chain digest is passed as Soroban signature_payload,
    // the off-chain signature signed under `turq:message:v1` MUST NOT verify under `turq:soroban-auth:v1`.
    let digest =
        compute_offchain_message_digest("pulse.turq.local", &c_addr, 1_790_000_000, msg).unwrap();
    assert_eq!(
        verify_soroban_auth_payload(pk, &digest, &msg_sig),
        Err(CryptoError::InvalidSignature)
    );
}

#[test]
fn admin_proof_binds_method_path_body_nonce_and_time_window() {
    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let pk = kp.public_key_bytes();
    let c_addr = derive_smart_account_address(TEST_FACTORY_C, TEST_NETWORK_PASSPHRASE, pk).unwrap();

    let body = br#"{"label":"Claude Desktop"}"#;
    let nonce = "a1b2c3d4e5f60708090a0b0c0d0e0f10";
    let ts = 1_790_000_100;

    let payload = build_admin_proof_payload("post", "/api/v1/tokens", body, nonce).unwrap();
    assert!(payload.starts_with(b"POST\n/api/v1/tokens\n"));

    let sig = sign_admin_proof(&kp, &c_addr, ts, "POST", "/api/v1/tokens", body, nonce).unwrap();
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 30,
        "POST",
        "/api/v1/tokens",
        body,
        nonce,
        &sig
    )
    .is_ok());

    // Mutated method, path, body, nonce, or expired timestamp (> 60s) must fail
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 30,
        "DELETE",
        "/api/v1/tokens",
        body,
        nonce,
        &sig
    )
    .is_err());
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 30,
        "POST",
        "/api/v1/tokens/other",
        body,
        nonce,
        &sig
    )
    .is_err());
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 30,
        "POST",
        "/api/v1/tokens",
        br#"{"label":"Evil"}"#,
        nonce,
        &sig
    )
    .is_err());
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 30,
        "POST",
        "/api/v1/tokens",
        body,
        "different-nonce",
        &sig
    )
    .is_err());
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 61,
        "POST",
        "/api/v1/tokens",
        body,
        nonce,
        &sig
    )
    .is_err());
    assert_eq!(ADMIN_PROOF_DOMAIN, "turq-admin:v1");
}

#[test]
fn offchain_signing_rejects_reserved_admin_domains_and_separates_fips204_context() {
    assert_ne!(CONTEXT_ADMIN_PROOF, CONTEXT_OFFCHAIN_MSG);
    assert_ne!(CONTEXT_ADMIN_PROOF, CONTEXT_ONCHAIN_AUTH);

    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let pk = kp.public_key_bytes();
    let c_addr = derive_smart_account_address(TEST_FACTORY_C, TEST_NETWORK_PASSPHRASE, pk).unwrap();

    let ts = 1_790_000_200;
    let nonce = "a1b2c3d4e5f60708090a0b0c0d0e0f10";
    let path = format!("/api/v1/tokens/{c_addr}");
    let payload = build_admin_proof_payload("GET", &path, &[], nonce).unwrap();

    for reserved in [
        ADMIN_PROOF_DOMAIN,
        "turq-admin:v1",
        "TURQ-ADMIN:v1",
        "  turq-admin:v2  ",
        "\tturq-admin:custom\n",
        "turq-admin:",
    ] {
        let err = kp
            .sign_offchain_message(reserved, &c_addr, ts, &payload)
            .unwrap_err();
        assert!(
            matches!(err, CryptoError::InvalidProof(_)),
            "expected InvalidProof for reserved domain {reserved:?}, got {err:?}"
        );
    }

    // Any signature created under CONTEXT_OFFCHAIN_MSG MUST fail verify_admin_proof.
    let offchain_sig = kp
        .sign_offchain_message("example.org", &c_addr, ts, &payload)
        .unwrap();
    assert_eq!(
        verify_admin_proof(
            pk,
            &c_addr,
            ts,
            ts + 5,
            "GET",
            &path,
            &[],
            nonce,
            &offchain_sig
        ),
        Err(CryptoError::InvalidSignature)
    );

    // Conversely, an admin proof signed under CONTEXT_ADMIN_PROOF MUST fail verify_offchain_message
    // even when given ADMIN_PROOF_DOMAIN.
    let admin_sig = sign_admin_proof(&kp, &c_addr, ts, "GET", &path, &[], nonce).unwrap();
    assert!(verify_admin_proof(
        pk,
        &c_addr,
        ts,
        ts + 5,
        "GET",
        &path,
        &[],
        nonce,
        &admin_sig
    )
    .is_ok());
    assert_eq!(
        verify_offchain_message(pk, ADMIN_PROOF_DOMAIN, &c_addr, ts, &payload, &admin_sig),
        Err(CryptoError::InvalidSignature)
    );
}

#[test]
fn scoped_token_hashing_matches_only_exact_token() {
    let raw = "turq_tok_AbCdEf0123456789";
    let hash = hash_scoped_token(raw);
    assert_ne!(hash, [0u8; 32]);
    assert!(verify_scoped_token_hash(raw, &hash));
    assert!(!verify_scoped_token_hash("turq_tok_WrongToken", &hash));
}

#[test]
fn vault_rejects_wrong_passphrase_and_tampered_aad() {
    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let c_addr = derive_smart_account_address(
        TEST_FACTORY_C,
        TEST_NETWORK_PASSPHRASE,
        kp.public_key_bytes(),
    )
    .unwrap();
    // Use fast params inside unit tests while keeping default 64 MiB for production
    let test_params = VaultParams {
        m_cost_kib: 8_192,
        t_cost: 1,
        p_cost: 1,
    };

    let mut vault =
        EncryptedVault::encrypt_mnemonic(&m, "quantum-safe-passphrase", &c_addr, test_params)
            .unwrap();
    let decrypted = vault.decrypt_mnemonic("quantum-safe-passphrase").unwrap();
    assert_eq!(decrypted.phrase(), m.phrase());

    assert!(vault.decrypt_mnemonic("wrong-passphrase").is_err());

    // Tamper AAD c_address -> AES-GCM authentication must fail
    vault.c_address = TEST_FACTORY_C.to_owned();
    assert!(vault.decrypt_mnemonic("quantum-safe-passphrase").is_err());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4))]
    #[test]
    fn proptest_vault_roundtrip(pass in "[a-zA-Z0-9!@#]{4,24}") {
        let m = SecretMnemonic::generate_24_words().unwrap();
        let kp = TurqKeypair::from_mnemonic(&m).unwrap();
        let c_addr = derive_smart_account_address(TEST_FACTORY_C, TEST_NETWORK_PASSPHRASE, kp.public_key_bytes()).unwrap();
        let params = VaultParams { m_cost_kib: 8_192, t_cost: 1, p_cost: 1 };
        let vault = EncryptedVault::encrypt_mnemonic(&m, &pass, &c_addr, params).unwrap();
        let out = vault.decrypt_mnemonic(&pass).unwrap();
        prop_assert_eq!(out.phrase(), m.phrase());
    }
}

#[test]
fn mldsa65_deterministic_known_answer_vector() {
    let seed = MlDsaSeed::from_bytes(core::array::from_fn(|i| i as u8));
    let kp = TurqKeypair::from_seed(&seed);
    assert_eq!(
        hex::encode(kp.public_key_sha256()),
        "d666806e11cee19a7c989f7445f90dd419cf4d2d51db8c0fdb4c0f0a542238c9"
    );

    let payload = [0xA5_u8; 32];
    let sig1 = kp.sign_soroban_auth_payload(&payload).unwrap();
    let sig2 = kp.sign_soroban_auth_payload(&payload).unwrap();
    assert_eq!(sig1.len(), ML_DSA_65_SIG_LEN);
    assert_eq!(sig1, sig2);
    assert!(verify_soroban_auth_payload(kp.public_key_bytes(), &payload, &sig1).is_ok());
}

#[test]
fn vault_params_enforce_lower_and_upper_argon2id_bounds() {
    assert!(VaultParams::default().validate().is_ok());
    assert!(VaultParams {
        m_cost_kib: MAX_ARGON2_M_COST_KIB,
        t_cost: MAX_ARGON2_T_COST,
        p_cost: MAX_ARGON2_P_COST,
    }
    .validate()
    .is_ok());

    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let c_addr = derive_smart_account_address(
        TEST_FACTORY_C,
        TEST_NETWORK_PASSPHRASE,
        kp.public_key_bytes(),
    )
    .unwrap();

    // Baseline valid vault using lower-bound fast test params
    let mut vault = EncryptedVault::encrypt_mnemonic(
        &m,
        "quantum-safe-passphrase",
        &c_addr,
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST,
            p_cost: MIN_ARGON2_P_COST,
        },
    )
    .unwrap();

    for invalid in [
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB - 1,
            t_cost: 1,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: MAX_ARGON2_M_COST_KIB + 1,
            t_cost: 1,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: u32::MAX,
            t_cost: 1,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST - 1,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MAX_ARGON2_T_COST + 1,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: u32::MAX,
            p_cost: 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: 1,
            p_cost: MIN_ARGON2_P_COST - 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: 1,
            p_cost: MAX_ARGON2_P_COST + 1,
        },
        VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: 1,
            p_cost: u32::MAX,
        },
    ] {
        assert_eq!(
            EncryptedVault::encrypt_mnemonic(&m, "quantum-safe-passphrase", &c_addr, invalid)
                .unwrap_err(),
            CryptoError::VaultCryptoFailed
        );
        vault.params = invalid;
        assert_eq!(
            vault
                .decrypt_mnemonic("quantum-safe-passphrase")
                .unwrap_err(),
            CryptoError::VaultCryptoFailed
        );
    }
}

#[test]
fn cached_signing_key_is_byte_identical_and_decrypt_keypair_enforces_pk_integrity() {
    let m = SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).unwrap();
    let direct_kp = TurqKeypair::from_mnemonic(&m).unwrap();
    let c_addr = derive_smart_account_address(
        TEST_FACTORY_C,
        TEST_NETWORK_PASSPHRASE,
        direct_kp.public_key_bytes(),
    )
    .unwrap();
    let params = VaultParams {
        m_cost_kib: MIN_ARGON2_M_COST_KIB,
        t_cost: MIN_ARGON2_T_COST,
        p_cost: MIN_ARGON2_P_COST,
    };
    let mut vault =
        EncryptedVault::encrypt_mnemonic(&m, "quantum-safe-passphrase", &c_addr, params).unwrap();

    let (decrypted_m, decrypted_kp) = vault.decrypt_keypair("quantum-safe-passphrase").unwrap();
    assert_eq!(decrypted_m.phrase(), m.phrase());
    assert_eq!(
        decrypted_kp.public_key_bytes(),
        direct_kp.public_key_bytes()
    );

    let auth_payload = [0x3Cu8; 32];
    let direct_auth_sig = direct_kp.sign_soroban_auth_payload(&auth_payload).unwrap();
    let cached_auth_sig_1 = decrypted_kp
        .sign_soroban_auth_payload(&auth_payload)
        .unwrap();
    let cached_auth_sig_2 = decrypted_kp
        .sign_soroban_auth_payload(&auth_payload)
        .unwrap();
    assert_eq!(direct_auth_sig, cached_auth_sig_1);
    assert_eq!(cached_auth_sig_1, cached_auth_sig_2);
    assert!(verify_soroban_auth_payload(
        decrypted_kp.public_key_bytes(),
        &auth_payload,
        &cached_auth_sig_1,
    )
    .is_ok());

    let direct_msg_sig = direct_kp
        .sign_offchain_message("turq.local", &c_addr, 1_790_000_000, b"deterministic")
        .unwrap();
    let cached_msg_sig = decrypted_kp
        .sign_offchain_message("turq.local", &c_addr, 1_790_000_000, b"deterministic")
        .unwrap();
    assert_eq!(direct_msg_sig, cached_msg_sig);

    let direct_admin_sig = sign_admin_proof(
        &direct_kp,
        &c_addr,
        1_790_000_000,
        "POST",
        "/api/v1/tokens",
        b"{}",
        "nonce-deterministic",
    )
    .unwrap();
    let cached_admin_sig = sign_admin_proof(
        &decrypted_kp,
        &c_addr,
        1_790_000_000,
        "POST",
        "/api/v1/tokens",
        b"{}",
        "nonce-deterministic",
    )
    .unwrap();
    assert_eq!(direct_admin_sig, cached_admin_sig);

    // Tampering ml_dsa_pk_hex must be rejected by decrypt_keypair
    vault.ml_dsa_pk_hex = "00".repeat(ML_DSA_65_PK_LEN);
    assert!(vault.decrypt_keypair("quantum-safe-passphrase").is_err());
}
