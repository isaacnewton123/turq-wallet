#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Pure-Rust post-quantum cryptographic core for Turq (native + browser WASM).
//!
//! Implements:
//! - 24-word BIP-39 mnemonic generation and validation (`256-bit` entropy only)
//! - HKDF-SHA256 derivation (`m/turq/65'/148'/0'`) to a 32-byte ML-DSA-65 seed
//! - NIST FIPS 204 ML-DSA-65 key generation, deterministic signing, and verification
//! - Strict FIPS 204 context separation (`turq:soroban-auth:v1`, `turq:message:v1`, and `turq:admin-proof:v1`)
//! - Replay-protected browser-to-server administrative proof builders/verifiers
//! - Deterministic `TurqFactory` deployment salt and counterfactual `C...` address derivation
//! - Argon2id + AES-256-GCM encrypted browser vault serialization with `zeroize`

pub mod address;
pub mod error;
pub mod keys;
pub mod mnemonic;
pub mod signing;
pub mod vault;

#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use address::{derive_account_salt, derive_smart_account_address};
pub use error::CryptoError;
pub use keys::{
    MlDsaSeed, TurqKeypair, HKDF_INFO_PATH, HKDF_SALT, ML_DSA_65_PK_LEN, ML_DSA_65_SEED_LEN,
    ML_DSA_65_SIG_LEN,
};
pub use mnemonic::{SecretMnemonic, BIP39_ENTROPY_LEN, BIP39_WORD_COUNT};
pub use signing::{
    build_admin_proof_payload, compute_offchain_message_digest, hash_scoped_token,
    sign_admin_proof, verify_admin_proof, verify_offchain_message, verify_scoped_token_hash,
    verify_soroban_auth_payload, ADMIN_PROOF_DOMAIN, ADMIN_PROOF_MAX_SKEW_SECS,
    CONTEXT_ADMIN_PROOF, CONTEXT_OFFCHAIN_MSG, CONTEXT_ONCHAIN_AUTH,
};
pub use vault::{
    EncryptedVault, VaultParams, MAX_ARGON2_M_COST_KIB, MAX_ARGON2_P_COST, MAX_ARGON2_T_COST,
    MIN_ARGON2_M_COST_KIB, MIN_ARGON2_P_COST, MIN_ARGON2_T_COST, VAULT_VERSION,
};
