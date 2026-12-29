//! Argon2id + AES-256-GCM encrypted browser vault for 24-word mnemonics.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use stellar_strkey::Contract;
use zeroize::Zeroizing;

use crate::error::CryptoError;
use crate::keys::{MlDsaSeed, TurqKeypair};
use crate::mnemonic::SecretMnemonic;

/// Current encrypted vault schema version.
pub const VAULT_VERSION: u32 = 1;

const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const KEK_LEN: usize = 32;

/// Minimum allowed Argon2id memory cost (`8 MiB`).
pub const MIN_ARGON2_M_COST_KIB: u32 = 8_192;
/// Maximum allowed Argon2id memory cost (`256 MiB`) to prevent browser WASM OOM DoS.
pub const MAX_ARGON2_M_COST_KIB: u32 = 262_144;
/// Minimum allowed Argon2id iteration count.
pub const MIN_ARGON2_T_COST: u32 = 1;
/// Maximum allowed Argon2id iteration count to prevent browser UI/Worker freeze DoS.
pub const MAX_ARGON2_T_COST: u32 = 16;
/// Minimum allowed Argon2id parallelism degree.
pub const MIN_ARGON2_P_COST: u32 = 1;
/// Maximum allowed Argon2id parallelism degree.
pub const MAX_ARGON2_P_COST: u32 = 4;

/// Argon2id parameters for deriving the 256-bit vault KEK.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultParams {
    /// Memory size in KiB (default `65_536` = 64 MiB).
    pub m_cost_kib: u32,
    /// Iteration count (default `3`).
    pub t_cost: u32,
    /// Parallelism degree (default `1`).
    pub p_cost: u32,
}

impl Default for VaultParams {
    fn default() -> Self {
        Self {
            m_cost_kib: 65_536,
            t_cost: 3,
            p_cost: 1,
        }
    }
}

impl VaultParams {
    /// Validates that Argon2id parameters stay within safe lower and upper resource bounds.
    pub fn validate(self) -> Result<(), CryptoError> {
        if !(MIN_ARGON2_M_COST_KIB..=MAX_ARGON2_M_COST_KIB).contains(&self.m_cost_kib)
            || !(MIN_ARGON2_T_COST..=MAX_ARGON2_T_COST).contains(&self.t_cost)
            || !(MIN_ARGON2_P_COST..=MAX_ARGON2_P_COST).contains(&self.p_cost)
        {
            return Err(CryptoError::VaultCryptoFailed);
        }
        Ok(())
    }

    fn derive_kek(
        self,
        passphrase: &str,
        salt: &[u8],
    ) -> Result<Zeroizing<[u8; KEK_LEN]>, CryptoError> {
        let argon_params = Params::new(self.m_cost_kib, self.t_cost, self.p_cost, Some(KEK_LEN))
            .map_err(|_| CryptoError::VaultCryptoFailed)?;
        let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, argon_params);
        let mut kek = Zeroizing::new([0u8; KEK_LEN]);
        argon
            .hash_password_into(passphrase.as_bytes(), salt, &mut *kek)
            .map_err(|_| CryptoError::VaultCryptoFailed)?;
        Ok(kek)
    }
}

/// Serialized encrypted mnemonic vault stored in browser IndexedDB.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedVault {
    /// Schema version (`1`).
    pub version: u32,
    /// Deterministic `C...` Smart Account address bound in AEAD AAD.
    pub c_address: String,
    /// 1,952-byte ML-DSA-65 public key hex bound in AEAD AAD.
    pub ml_dsa_pk_hex: String,
    /// Argon2id parameters.
    pub params: VaultParams,
    /// Base64-encoded 16-byte Argon2id salt.
    pub salt_b64: String,
    /// Base64-encoded 12-byte AES-256-GCM nonce.
    pub nonce_b64: String,
    /// Base64-encoded AES-256-GCM ciphertext + 16-byte authentication tag.
    pub ciphertext_b64: String,
}

fn build_aad(version: u32, c_address: &str, ml_dsa_pk_hex: &str, params: VaultParams) -> Vec<u8> {
    format!(
        "turq-vault:v{version}|{}|{}|{}:{}:{}",
        c_address, ml_dsa_pk_hex, params.m_cost_kib, params.t_cost, params.p_cost
    )
    .into_bytes()
}

impl EncryptedVault {
    /// Encrypts a validated 24-word mnemonic using Argon2id + AES-256-GCM.
    pub fn encrypt_mnemonic(
        mnemonic: &SecretMnemonic,
        passphrase: &str,
        c_address: &str,
        params: VaultParams,
    ) -> Result<Self, CryptoError> {
        params.validate()?;
        if passphrase.is_empty() {
            return Err(CryptoError::EmptyPassphrase);
        }
        Contract::from_string(c_address).map_err(|_| CryptoError::InvalidAddress)?;
        let keypair = TurqKeypair::from_mnemonic(mnemonic)?;
        let ml_dsa_pk_hex = keypair.public_key_hex();

        let mut salt = [0u8; SALT_LEN];
        getrandom::fill(&mut salt).map_err(|_| CryptoError::EntropyFailure)?;
        let mut nonce_bytes = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce_bytes).map_err(|_| CryptoError::EntropyFailure)?;

        let kek = params.derive_kek(passphrase, &salt)?;
        let cipher =
            Aes256Gcm::new_from_slice(&*kek).map_err(|_| CryptoError::VaultCryptoFailed)?;
        let aad = build_aad(VAULT_VERSION, c_address, &ml_dsa_pk_hex, params);
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: mnemonic.phrase().as_bytes(),
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::VaultCryptoFailed)?;

        Ok(Self {
            version: VAULT_VERSION,
            c_address: c_address.to_owned(),
            ml_dsa_pk_hex,
            params,
            salt_b64: BASE64.encode(salt),
            nonce_b64: BASE64.encode(nonce_bytes),
            ciphertext_b64: BASE64.encode(ciphertext),
        })
    }

    /// Decrypts the vault, verifies `ml_dsa_pk_hex` integrity, and returns the
    /// `SecretMnemonic`, 32-byte `MlDsaSeed`, and derived `TurqKeypair` from a single derivation.
    pub fn decrypt_seed_and_keypair(
        &self,
        passphrase: &str,
    ) -> Result<(SecretMnemonic, MlDsaSeed, TurqKeypair), CryptoError> {
        if self.version != VAULT_VERSION {
            return Err(CryptoError::VaultIntegrityMismatch);
        }
        self.params.validate()?;
        if passphrase.is_empty() {
            return Err(CryptoError::EmptyPassphrase);
        }
        Contract::from_string(&self.c_address).map_err(|_| CryptoError::InvalidAddress)?;

        let salt = BASE64
            .decode(&self.salt_b64)
            .map_err(|_| CryptoError::VaultCryptoFailed)?;
        if salt.len() != SALT_LEN {
            return Err(CryptoError::VaultCryptoFailed);
        }
        let nonce_arr: [u8; NONCE_LEN] = BASE64
            .decode(&self.nonce_b64)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or(CryptoError::VaultCryptoFailed)?;
        let ciphertext = BASE64
            .decode(&self.ciphertext_b64)
            .map_err(|_| CryptoError::VaultCryptoFailed)?;

        let kek = self.params.derive_kek(passphrase, &salt)?;
        let cipher =
            Aes256Gcm::new_from_slice(&*kek).map_err(|_| CryptoError::VaultCryptoFailed)?;
        let aad = build_aad(
            self.version,
            &self.c_address,
            &self.ml_dsa_pk_hex,
            self.params,
        );
        let nonce = Nonce::from(nonce_arr);
        let plaintext = Zeroizing::new(
            cipher
                .decrypt(
                    &nonce,
                    Payload {
                        msg: &ciphertext,
                        aad: &aad,
                    },
                )
                .map_err(|_| CryptoError::VaultCryptoFailed)?,
        );

        let phrase =
            core::str::from_utf8(&plaintext).map_err(|_| CryptoError::VaultIntegrityMismatch)?;
        let mnemonic = SecretMnemonic::parse_24_words(phrase)?;
        let seed = MlDsaSeed::from_mnemonic(&mnemonic)?;
        let keypair = TurqKeypair::from_seed(&seed);
        if keypair.public_key_hex() != self.ml_dsa_pk_hex {
            return Err(CryptoError::VaultIntegrityMismatch);
        }
        Ok((mnemonic, seed, keypair))
    }

    /// Decrypts the vault, verifies `ml_dsa_pk_hex` integrity, and returns both the
    /// `SecretMnemonic` and derived `TurqKeypair` from a single derivation.
    pub fn decrypt_keypair(
        &self,
        passphrase: &str,
    ) -> Result<(SecretMnemonic, TurqKeypair), CryptoError> {
        let (mnemonic, _seed, keypair) = self.decrypt_seed_and_keypair(passphrase)?;
        Ok((mnemonic, keypair))
    }

    /// Expands a `TurqKeypair` from a 32-byte `MlDsaSeed` and verifies that the derived
    /// public key matches the vault's bound `ml_dsa_pk_hex` without running Argon2id.
    pub fn expand_keypair_from_seed(&self, seed: &MlDsaSeed) -> Result<TurqKeypair, CryptoError> {
        if self.version != VAULT_VERSION {
            return Err(CryptoError::VaultIntegrityMismatch);
        }
        Contract::from_string(&self.c_address).map_err(|_| CryptoError::InvalidAddress)?;
        let keypair = TurqKeypair::from_seed(seed);
        if keypair.public_key_hex() != self.ml_dsa_pk_hex {
            return Err(CryptoError::VaultIntegrityMismatch);
        }
        Ok(keypair)
    }

    /// Decrypts the mnemonic and verifies it re-derives the bound `ml_dsa_pk_hex`.
    pub fn decrypt_mnemonic(&self, passphrase: &str) -> Result<SecretMnemonic, CryptoError> {
        let (mnemonic, _keypair) = self.decrypt_keypair(passphrase)?;
        Ok(mnemonic)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::address::derive_smart_account_address;

    #[test]
    fn decrypt_keypair_rejects_mismatched_ml_dsa_pk_hex_even_with_valid_aead() {
        let mnemonic_a = SecretMnemonic::generate_24_words().unwrap();
        let mnemonic_b = SecretMnemonic::generate_24_words().unwrap();
        let keypair_a = TurqKeypair::from_mnemonic(&mnemonic_a).unwrap();
        let c_address = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            "Test SDF Network ; September 2015",
            keypair_a.public_key_bytes(),
        )
        .unwrap();
        let params = VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST,
            p_cost: MIN_ARGON2_P_COST,
        };
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [9u8; NONCE_LEN];
        let kek = params.derive_kek("passphrase", &salt).unwrap();
        let cipher = Aes256Gcm::new_from_slice(&*kek).unwrap();
        let ml_dsa_pk_hex = keypair_a.public_key_hex();
        let aad = build_aad(VAULT_VERSION, &c_address, &ml_dsa_pk_hex, params);
        let ciphertext = cipher
            .encrypt(
                &Nonce::from(nonce_bytes),
                Payload {
                    msg: mnemonic_b.phrase().as_bytes(),
                    aad: &aad,
                },
            )
            .unwrap();

        let forged = EncryptedVault {
            version: VAULT_VERSION,
            c_address,
            ml_dsa_pk_hex,
            params,
            salt_b64: BASE64.encode(salt),
            nonce_b64: BASE64.encode(nonce_bytes),
            ciphertext_b64: BASE64.encode(ciphertext),
        };

        assert_eq!(
            forged.decrypt_keypair("passphrase").unwrap_err(),
            CryptoError::VaultIntegrityMismatch
        );
    }

    #[test]
    fn expand_keypair_from_seed_accepts_matching_seed_and_rejects_mismatched_seed() {
        let mnemonic_a = SecretMnemonic::generate_24_words().unwrap();
        let mnemonic_b = SecretMnemonic::generate_24_words().unwrap();
        let keypair_a = TurqKeypair::from_mnemonic(&mnemonic_a).unwrap();
        let c_address = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            "Test SDF Network ; September 2015",
            keypair_a.public_key_bytes(),
        )
        .unwrap();
        let params = VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST,
            p_cost: MIN_ARGON2_P_COST,
        };
        let vault = EncryptedVault::encrypt_mnemonic(&mnemonic_a, "passphrase", &c_address, params)
            .unwrap();

        let (_decrypted, seed_a, decrypted_kp) =
            vault.decrypt_seed_and_keypair("passphrase").unwrap();
        let expanded = vault.expand_keypair_from_seed(&seed_a).unwrap();
        assert_eq!(expanded.public_key_hex(), decrypted_kp.public_key_hex());

        let seed_b = MlDsaSeed::from_mnemonic(&mnemonic_b).unwrap();
        assert_eq!(
            vault.expand_keypair_from_seed(&seed_b).unwrap_err(),
            CryptoError::VaultIntegrityMismatch
        );
    }
}
