//! Browser WebAssembly (`wasm-bindgen`) bindings for `turq-crypto`.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

use crate::address::{derive_account_salt, derive_smart_account_address};
use crate::error::CryptoError;
use crate::keys::{
    MlDsaSeed, TurqKeypair, ML_DSA_65_PK_LEN, ML_DSA_65_SEED_LEN, ML_DSA_65_SIG_LEN,
};
use crate::mnemonic::SecretMnemonic;
use crate::signing::{compute_offchain_message_digest, sign_admin_proof, verify_offchain_message};
use crate::vault::{EncryptedVault, VaultParams};

#[derive(Serialize)]
struct CreatedWalletResult<'a> {
    mnemonic_phrase: &'a str,
    #[serde(flatten)]
    identity: PublicIdentityResult,
    vault_json: String,
}

#[derive(Serialize)]
struct PublicIdentityResult {
    public_key_hex: String,
    public_key_sha256_hex: String,
    deploy_salt_hex: String,
    c_address: String,
}

impl PublicIdentityResult {
    fn from_keypair(keypair: &TurqKeypair, c_address: String) -> Self {
        Self {
            public_key_hex: keypair.public_key_hex(),
            public_key_sha256_hex: hex::encode(keypair.public_key_sha256()),
            deploy_salt_hex: hex::encode(derive_account_salt(keypair.public_key_bytes())),
            c_address,
        }
    }
}

fn decrypt_vault(
    vault_json: &str,
    passphrase: &str,
) -> Result<(EncryptedVault, SecretMnemonic), JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mnemonic = vault.decrypt_mnemonic(passphrase).map_err(to_js_error)?;
    Ok((vault, mnemonic))
}

fn unlock_seed_and_keypair(
    vault_json: &str,
    passphrase: &str,
) -> Result<(EncryptedVault, MlDsaSeed, TurqKeypair), JsValue> {
    let vault: EncryptedVault =
        serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let (_mnemonic, seed, keypair) = vault
        .decrypt_seed_and_keypair(passphrase)
        .map_err(to_js_error)?;
    Ok((vault, seed, keypair))
}

fn unlock_keypair(
    vault_json: &str,
    passphrase: &str,
) -> Result<(EncryptedVault, TurqKeypair), JsValue> {
    let (vault, _seed, keypair) = unlock_seed_and_keypair(vault_json, passphrase)?;
    Ok((vault, keypair))
}

struct UnlockedSignerState {
    keypair: TurqKeypair,
    c_address: String,
    seed: Option<MlDsaSeed>,
}

/// Unlocked in-memory ML-DSA-65 signer handle kept inside WASM linear memory.
///
/// Holds an expanded `TurqKeypair` and bound `c_address` so repeated signing calls avoid
/// re-running Argon2id decryption, BIP-39 derivation, and ML-DSA-65 key expansion.
/// Calling [`WasmUnlockedSigner::lock`] immediately drops and zeroizes the underlying keypair.
#[wasm_bindgen]
pub struct WasmUnlockedSigner {
    inner: Option<UnlockedSignerState>,
}

impl WasmUnlockedSigner {
    fn active_state(&self) -> Result<&UnlockedSignerState, JsValue> {
        self.inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("signer is locked"))
    }

    fn active_state_mut(&mut self) -> Result<&mut UnlockedSignerState, JsValue> {
        self.inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("signer is locked"))
    }
}

#[wasm_bindgen]
impl WasmUnlockedSigner {
    /// Decrypts the encrypted vault once and constructs a cached signer handle in WASM memory.
    #[wasm_bindgen]
    pub fn unlock(vault_json: &str, passphrase: &str) -> Result<WasmUnlockedSigner, JsValue> {
        let (vault, seed, keypair) = unlock_seed_and_keypair(vault_json, passphrase)?;
        Ok(Self {
            inner: Some(UnlockedSignerState {
                keypair,
                c_address: vault.c_address,
                seed: Some(seed),
            }),
        })
    }

    /// Expands a cached signer handle directly from a 32-byte ML-DSA-65 seed (`ξ`) without
    /// running Argon2id, verifying that the derived public key matches the vault `ml_dsa_pk_hex`.
    #[wasm_bindgen]
    pub fn from_seed(vault_json: &str, seed_bytes: Vec<u8>) -> Result<WasmUnlockedSigner, JsValue> {
        let seed_buf = Zeroizing::new(seed_bytes);
        if seed_buf.len() != ML_DSA_65_SEED_LEN {
            return Err(JsValue::from_str("expected 32-byte ML-DSA-65 seed"));
        }
        let mut seed_arr = [0u8; ML_DSA_65_SEED_LEN];
        seed_arr.copy_from_slice(&seed_buf);
        let seed = MlDsaSeed::from_bytes(seed_arr);
        let vault: EncryptedVault =
            serde_json::from_str(vault_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let keypair = vault.expand_keypair_from_seed(&seed).map_err(to_js_error)?;
        Ok(Self {
            inner: Some(UnlockedSignerState {
                keypair,
                c_address: vault.c_address,
                seed: None,
            }),
        })
    }

    /// Returns the 32-byte ML-DSA-65 seed once after [`WasmUnlockedSigner::unlock`] and
    /// immediately drops and zeroizes the internal copy inside WASM memory.
    #[wasm_bindgen]
    pub fn take_seed(&mut self) -> Result<Vec<u8>, JsValue> {
        let state = self.active_state_mut()?;
        let seed = state
            .seed
            .take()
            .ok_or_else(|| JsValue::from_str("signing seed unavailable"))?;
        Ok(seed.as_bytes().to_vec())
    }

    /// Drops and zeroizes any cached 32-byte seed without locking the expanded signer.
    #[wasm_bindgen]
    pub fn clear_seed(&mut self) {
        if let Some(state) = self.inner.as_mut() {
            state.seed = None;
        }
    }

    /// Returns the public identity JSON metadata for this unlocked signer without exposing secrets.
    #[wasm_bindgen]
    pub fn public_identity_json(&self) -> Result<String, JsValue> {
        let state = self.active_state()?;
        let out = PublicIdentityResult::from_keypair(&state.keypair, state.c_address.clone());
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Signs a 32-byte Soroban `signature_payload` hex under `turq:soroban-auth:v1`, returning hex `signature`.
    #[wasm_bindgen]
    pub fn sign_soroban_auth(&self, signature_payload_hex: &str) -> Result<String, JsValue> {
        let state = self.active_state()?;
        let payload: [u8; 32] = decode_fixed(
            signature_payload_hex,
            "expected 32-byte signature_payload hex",
        )?;
        let sig = state
            .keypair
            .sign_soroban_auth_payload(&payload)
            .map_err(to_js_error)?;
        Ok(hex::encode(sig))
    }

    /// Signs an off-chain message under `turq:message:v1`, returning hex `signature`.
    #[wasm_bindgen]
    pub fn sign_offchain_message(
        &self,
        domain: &str,
        timestamp_unix_secs: u64,
        message_utf8: &str,
    ) -> Result<String, JsValue> {
        let state = self.active_state()?;
        let sig = state
            .keypair
            .sign_offchain_message(
                domain,
                &state.c_address,
                timestamp_unix_secs,
                message_utf8.as_bytes(),
            )
            .map_err(to_js_error)?;
        Ok(hex::encode(sig))
    }

    /// Signs an HTTP administrative proof under `turq:admin-proof:v1` (`turq-admin:v1`).
    #[wasm_bindgen]
    pub fn sign_admin_proof(
        &self,
        timestamp_unix_secs: u64,
        http_method: &str,
        canonical_path_and_query: &str,
        raw_body_utf8: &str,
        nonce: &str,
    ) -> Result<String, JsValue> {
        let state = self.active_state()?;
        let sig = sign_admin_proof(
            &state.keypair,
            &state.c_address,
            timestamp_unix_secs,
            http_method,
            canonical_path_and_query,
            raw_body_utf8.as_bytes(),
            nonce,
        )
        .map_err(to_js_error)?;
        Ok(hex::encode(sig))
    }

    /// Drops and zeroizes the in-memory `TurqKeypair` and expanded `SigningKey<MlDsa65>`.
    #[wasm_bindgen]
    pub fn lock(&mut self) {
        self.inner = None;
    }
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
    let out = PublicIdentityResult::from_keypair(&keypair, c_address);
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

    let result = CreatedWalletResult {
        mnemonic_phrase: mnemonic.phrase(),
        identity: PublicIdentityResult::from_keypair(&keypair, c_address),
        vault_json,
    };
    serde_json::to_string(&result).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Decrypts the encrypted vault and returns the public identity metadata without exposing the mnemonic.
#[wasm_bindgen]
pub fn wasm_unlock_vault(vault_json: &str, passphrase: &str) -> Result<String, JsValue> {
    let (vault, keypair) = unlock_keypair(vault_json, passphrase)?;
    let out = PublicIdentityResult::from_keypair(&keypair, vault.c_address);
    serde_json::to_string(&out).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Decrypts the encrypted vault and reveals the 24-word backup phrase after passphrase verification.
#[wasm_bindgen]
pub fn wasm_export_mnemonic(vault_json: &str, passphrase: &str) -> Result<String, JsValue> {
    let (_vault, mnemonic) = decrypt_vault(vault_json, passphrase)?;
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
    let (_vault, keypair) = unlock_keypair(vault_json, passphrase)?;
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
    let (vault, keypair) = unlock_keypair(vault_json, passphrase)?;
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

/// Signs an HTTP administrative proof under `turq:admin-proof:v1` (`turq-admin:v1`).
#[wasm_bindgen]
pub fn wasm_sign_admin_proof(
    vault_json: &str,
    passphrase: &str,
    timestamp_unix_secs: u64,
    http_method: &str,
    canonical_path_and_query: &str,
    raw_body_utf8: &str,
    nonce: &str,
) -> Result<String, JsValue> {
    let (vault, keypair) = unlock_keypair(vault_json, passphrase)?;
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
