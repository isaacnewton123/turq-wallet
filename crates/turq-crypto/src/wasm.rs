//! Browser WebAssembly (`wasm-bindgen`) bindings for `turq-crypto`.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use zeroize::Zeroize;

use crate::address::{derive_account_salt, derive_smart_account_address};
use crate::error::CryptoError;
use crate::keys::{TurqKeypair, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN};
use crate::mnemonic::SecretMnemonic;
use crate::signing::{compute_offchain_message_digest, sign_admin_proof, verify_offchain_message};
use crate::vault::{EncryptedVault, VaultParams};

#[derive(Serialize)]
struct CreatedWalletResult {
    mnemonic_phrase: String,
    public_key_hex: String,
    public_key_sha256_hex: String,
    deploy_salt_hex: String,
    c_address: String,
    vault_json: String,
}

#[derive(Serialize)]
struct PublicIdentityResult {
    public_key_hex: String,
    public_key_sha256_hex: String,
    deploy_salt_hex: String,
    c_address: String,
}

fn to_js_error(err: CryptoError) -> JsValue {
    JsValue::from_str(&err.to_string())
}

fn decode_fixed<const N: usize>(hex_str: &str, label: &'static str) -> Result<[u8; N], JsValue> {
    let bytes = hex::decode(hex_str.trim()).map_err(|_| JsValue::from_str(label))?;
    bytes.try_into().map_err(|_| JsValue::from_str(label))
}

/// Returns the crate version compiled into the WASM bundle.
#[wasm_bindgen]
pub fn turq_crypto_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

/// Generates a fresh 24-word BIP-39 mnemonic phrase in browser WASM.
#[wasm_bindgen]
pub fn wasm_generate_mnemonic() -> Result<String, JsValue> {
    let mnemonic = SecretMnemonic::generate_24_words().map_err(to_js_error)?;
    Ok(mnemonic.phrase().to_owned())
}

/// Derives the deterministic ML-DSA-65 public identity and `C...` Smart Account address from 24 words.
#[wasm_bindgen]
pub fn wasm_derive_public_identity(
    mnemonic_phrase: &str,
    factory_c_address: &str,
    network_passphrase: &str,
) -> Result<String, JsValue> {
    let mnemonic = SecretMnemonic::parse_24_words(mnemonic_phrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;
    let c_address = derive_smart_account_address(
        factory_c_address,
        network_passphrase,
        keypair.public_key_bytes(),
    )
    .map_err(to_js_error)?;
    let out = PublicIdentityResult {
        public_key_hex: keypair.public_key_hex(),
        public_key_sha256_hex: hex::encode(keypair.public_key_sha256()),
        deploy_salt_hex: hex::encode(derive_account_salt(keypair.public_key_bytes())),
        c_address,
    };
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Generates a fresh 24-word BIP-39 wallet, derives ML-DSA-65 + `C...`, and encrypts the vault.
#[wasm_bindgen]
pub fn wasm_create_wallet(
    passphrase: &str,
    factory_c_address: &str,
    network_passphrase: &str,
) -> Result<String, JsValue> {
    let mnemonic = SecretMnemonic::generate_24_words().map_err(to_js_error)?;
    wasm_import_wallet(
        mnemonic.phrase(),
        passphrase,
        factory_c_address,
        network_passphrase,
    )
}

/// Imports an existing 24-word BIP-39 phrase, derives deterministic ML-DSA-65 + `C...`, and encrypts the vault.
#[wasm_bindgen]
pub fn wasm_import_wallet(
    mnemonic_phrase: &str,
    passphrase: &str,
    factory_c_address: &str,
    network_passphrase: &str,
) -> Result<String, JsValue> {
    let mnemonic = SecretMnemonic::parse_24_words(mnemonic_phrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;
    let c_address = derive_smart_account_address(
        factory_c_address,
        network_passphrase,
        keypair.public_key_bytes(),
    )
    .map_err(to_js_error)?;
    let vault =
        EncryptedVault::encrypt_mnemonic(&mnemonic, passphrase, &c_address, VaultParams::default())
            .map_err(to_js_error)?;
    let vault_json =
        serde_json::to_string(&vault).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let mut result = CreatedWalletResult {
        mnemonic_phrase: mnemonic.phrase().to_owned(),
        public_key_hex: keypair.public_key_hex(),
        public_key_sha256_hex: hex::encode(keypair.public_key_sha256()),
        deploy_salt_hex: hex::encode(derive_account_salt(keypair.public_key_bytes())),
        c_address,
        vault_json,
    };
    let serialized = serde_json::to_string(&result).map_err(|e| JsValue::from_str(&e.to_string()));
    result.mnemonic_phrase.zeroize();
    serialized
}

/// Decrypts the encrypted vault and returns the public identity metadata without exposing the mnemonic.
#[wasm_bindgen]
pub fn wasm_unlock_vault(vault_json: &str, passphrase: &str) -> Result<String, JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;

    let out = PublicIdentityResult {
        public_key_hex: keypair.public_key_hex(),
        public_key_sha256_hex: hex::encode(keypair.public_key_sha256()),
        deploy_salt_hex: hex::encode(derive_account_salt(keypair.public_key_bytes())),
        c_address: vault.c_address,
    };
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Decrypts the encrypted vault and reveals the 24-word backup phrase after passphrase verification.
#[wasm_bindgen]
pub fn wasm_export_mnemonic(vault_json: &str, passphrase: &str) -> Result<String, JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    Ok(mnemonic.phrase().to_owned())
}

/// Signs a 32-byte Soroban `signature_payload` hex under `turq:soroban-auth:v1`, returning hex `signature`.
#[wasm_bindgen]
pub fn wasm_sign_soroban_auth(
    vault_json: &str,
    passphrase: &str,
    signature_payload_hex: &str,
) -> Result<String, JsValue> {
    let payload: [u8; 32] = decode_fixed(
        signature_payload_hex,
        "expected 32-byte signature_payload hex",
    )?;
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;
    let sig = keypair
        .sign_soroban_auth_payload(&payload)
        .map_err(to_js_error)?;
    Ok(hex::encode(sig))
}

/// Signs an off-chain message under `turq:message:v1`, returning hex `signature`.
#[wasm_bindgen]
pub fn wasm_sign_offchain_message(
    vault_json: &str,
    passphrase: &str,
    domain: &str,
    timestamp_unix_secs: u64,
    message_utf8: &str,
) -> Result<String, JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;
    let sig = keypair
        .sign_offchain_message(
            domain,
            &vault.c_address,
            timestamp_unix_secs,
            message_utf8.as_bytes(),
        )
        .map_err(to_js_error)?;
    Ok(hex::encode(sig))
}

/// Signs an HTTP administrative proof under `turq:message:v1` (`turq-admin:v1`).
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn wasm_sign_admin_proof(
    vault_json: &str,
    passphrase: &str,
    timestamp_unix_secs: u64,
    http_method: &str,
    canonical_path_and_query: &str,
    raw_body_utf8: &str,
    nonce: &str,
) -> Result<String, JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    let keypair = TurqKeypair::from_mnemonic(&mnemonic).map_err(to_js_error)?;
    let sig = sign_admin_proof(
        &keypair,
        &vault.c_address,
        timestamp_unix_secs,
        http_method,
        canonical_path_and_query,
        raw_body_utf8.as_bytes(),
        nonce,
    )
    .map_err(to_js_error)?;
    Ok(hex::encode(sig))
}

/// Computes the canonical 32-byte off-chain message digest (`Turq Signed Message`) as hex.
#[wasm_bindgen]
pub fn wasm_compute_offchain_digest(
    domain: &str,
    c_address: &str,
    timestamp_unix_secs: u64,
    message_utf8: &str,
) -> Result<String, JsValue> {
    let digest = compute_offchain_message_digest(
        domain,
        c_address,
        timestamp_unix_secs,
        message_utf8.as_bytes(),
    )
    .map_err(to_js_error)?;
    Ok(hex::encode(digest))
}

/// Verifies an off-chain message signature in the browser.
#[wasm_bindgen]
pub fn wasm_verify_offchain_message(
    public_key_hex: &str,
    domain: &str,
    c_address: &str,
    timestamp_unix_secs: u64,
    message_utf8: &str,
    signature_hex: &str,
) -> Result<bool, JsValue> {
    let pk: [u8; ML_DSA_65_PK_LEN] = decode_fixed(
        public_key_hex,
        "expected 1952-byte ML-DSA-65 public key hex",
    )?;
    let sig: [u8; ML_DSA_65_SIG_LEN] =
        decode_fixed(signature_hex, "expected 3309-byte ML-DSA-65 signature hex")?;
    Ok(verify_offchain_message(
        &pk,
        domain,
        c_address,
        timestamp_unix_secs,
        message_utf8.as_bytes(),
        &sig,
    )
    .is_ok())
}
