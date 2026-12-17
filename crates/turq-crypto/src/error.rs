//! Error types for `turq-crypto`.

use thiserror::Error;

/// Errors returned by Turq cryptographic, key derivation, and vault operations.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum CryptoError {
    /// OS or browser CSPRNG failure.
    #[error("entropy generation failed")]
    EntropyFailure,

    /// Mnemonic was invalid or did not contain exactly 24 English BIP-39 words.
    #[error("invalid 24-word BIP-39 mnemonic")]
    InvalidMnemonic,

    /// HKDF-SHA256 key expansion failed.
    #[error("HKDF key derivation failed")]
    KeyDerivationFailed,

    /// ML-DSA-65 signing failed.
    #[error("ML-DSA-65 signing failed")]
    SigningFailed,

    /// ML-DSA-65 signature verification failed.
    #[error("invalid ML-DSA-65 signature")]
    InvalidSignature,

    /// Invalid Stellar StrKey contract address or network passphrase.
    #[error("invalid Stellar contract address or network passphrase")]
    InvalidAddress,

    /// Off-chain message or administrative proof failed structural or freshness validation.
    #[error("invalid message or administrative proof: {0}")]
    InvalidProof(&'static str),

    /// Argon2id key derivation or AES-256-GCM encryption/decryption failed.
    #[error("vault cryptography failed")]
    VaultCryptoFailed,

    /// Encrypted vault metadata did not match expected version or derived public key.
    #[error("vault integrity mismatch")]
    VaultIntegrityMismatch,

    /// Passphrase rejected because it was empty or invalid.
    #[error("passphrase must not be empty")]
    EmptyPassphrase,
}
