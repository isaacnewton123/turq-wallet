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

struct DecryptedVaultMaterial {
    kek: Zeroizing<[u8; KEK_LEN]>,
    mnemonic: SecretMnemonic,
    seed: MlDsaSeed,
    keypair: TurqKeypair,
}

impl EncryptedVault {
    /// Encrypts a validated 24-word mnemonic using a pre-derived `TurqKeypair` and
    /// Argon2id + AES-256-GCM, avoiding redundant BIP-39 / ML-DSA-65 keypair derivation.
    pub fn encrypt_mnemonic_with_keypair(
        mnemonic: &SecretMnemonic,
        keypair: &TurqKeypair,
        passphrase: &str,
        c_address: &str,
        params: VaultParams,
    ) -> Result<Self, CryptoError> {
        params.validate()?;
        if passphrase.is_empty() {
            return Err(CryptoError::EmptyPassphrase);
        }
        Contract::from_string(c_address).map_err(|_| CryptoError::InvalidAddress)?;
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
        Self::encrypt_mnemonic_with_keypair(mnemonic, &keypair, passphrase, c_address, params)
    }

    fn decrypt_with_kek(&self, passphrase: &str) -> Result<DecryptedVaultMaterial, CryptoError> {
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
        Ok(DecryptedVaultMaterial {
            kek,
            mnemonic,
            seed,
            keypair,
        })
    }

    /// Decrypts the vault, verifies `ml_dsa_pk_hex` integrity, and returns the
    /// `SecretMnemonic`, 32-byte `MlDsaSeed`, and derived `TurqKeypair` from a single derivation.
    pub fn decrypt_seed_and_keypair(
        &self,
        passphrase: &str,
    ) -> Result<(SecretMnemonic, MlDsaSeed, TurqKeypair), CryptoError> {
        let material = self.decrypt_with_kek(passphrase)?;
        Ok((material.mnemonic, material.seed, material.keypair))
    }

    /// Decrypts the vault once with Argon2id, verifies `ml_dsa_pk_hex` integrity against the
    /// decrypted mnemonic, and re-encrypts the mnemonic with the same zeroizing KEK, a fresh
    /// random 12-byte AES-256-GCM nonce, and `new_c_address` bound in AEAD AAD.
    pub fn rebind_c_address(
        &self,
        passphrase: &str,
        new_c_address: &str,
    ) -> Result<Self, CryptoError> {
        Contract::from_string(new_c_address).map_err(|_| CryptoError::InvalidAddress)?;
        let material = self.decrypt_with_kek(passphrase)?;

        let mut nonce_bytes = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce_bytes).map_err(|_| CryptoError::EntropyFailure)?;

        let cipher = Aes256Gcm::new_from_slice(&*material.kek)
            .map_err(|_| CryptoError::VaultCryptoFailed)?;
        let aad = build_aad(
            VAULT_VERSION,
            new_c_address,
            &self.ml_dsa_pk_hex,
            self.params,
        );
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: material.mnemonic.phrase().as_bytes(),
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::VaultCryptoFailed)?;

        Ok(Self {
            version: VAULT_VERSION,
            c_address: new_c_address.to_owned(),
            ml_dsa_pk_hex: self.ml_dsa_pk_hex.clone(),
            params: self.params,
            salt_b64: self.salt_b64.clone(),
            nonce_b64: BASE64.encode(nonce_bytes),
            ciphertext_b64: BASE64.encode(ciphertext),
        })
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

    #[test]
    fn encrypt_mnemonic_with_keypair_matches_decrypt_and_signatures() {
        let mnemonic = SecretMnemonic::generate_24_words().unwrap();
        let seed = MlDsaSeed::from_mnemonic(&mnemonic).unwrap();
        let keypair = TurqKeypair::from_seed(&seed);
        let c_address = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            "Test SDF Network ; September 2015",
            keypair.public_key_bytes(),
        )
        .unwrap();
        let params = VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST,
            p_cost: MIN_ARGON2_P_COST,
        };

        let vault = EncryptedVault::encrypt_mnemonic_with_keypair(
            &mnemonic,
            &keypair,
            "passphrase",
            &c_address,
            params,
        )
        .unwrap();
        assert_eq!(vault.c_address, c_address);
        assert_eq!(vault.ml_dsa_pk_hex, keypair.public_key_hex());

        let (decrypted_mnemonic, decrypted_seed, decrypted_kp) =
            vault.decrypt_seed_and_keypair("passphrase").unwrap();
        assert_eq!(decrypted_mnemonic.phrase(), mnemonic.phrase());
        assert_eq!(decrypted_seed.as_bytes(), seed.as_bytes());
        assert_eq!(decrypted_kp.public_key_hex(), keypair.public_key_hex());

        let expected_kp = TurqKeypair::from_mnemonic(&mnemonic).unwrap();
        let payload = [0x33u8; 32];
        assert_eq!(
            keypair.sign_soroban_auth_payload(&payload).unwrap(),
            expected_kp.sign_soroban_auth_payload(&payload).unwrap()
        );
    }

    #[test]
    fn rebind_c_address_updates_aad_and_nonce_and_enforces_integrity() {
        let mnemonic_a = SecretMnemonic::generate_24_words().unwrap();
        let mnemonic_b = SecretMnemonic::generate_24_words().unwrap();
        let keypair_a = TurqKeypair::from_mnemonic(&mnemonic_a).unwrap();
        let net = "Test SDF Network ; September 2015";
        let c_address_a = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            net,
            keypair_a.public_key_bytes(),
        )
        .unwrap();
        let c_address_b = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
            net,
            keypair_a.public_key_bytes(),
        )
        .unwrap();
        assert_ne!(c_address_a, c_address_b);

        let params = VaultParams {
            m_cost_kib: MIN_ARGON2_M_COST_KIB,
            t_cost: MIN_ARGON2_T_COST,
            p_cost: MIN_ARGON2_P_COST,
        };
        let vault =
            EncryptedVault::encrypt_mnemonic(&mnemonic_a, "passphrase", &c_address_a, params)
                .unwrap();

        // Wrong passphrase is rejected.
        assert_eq!(
            vault
                .rebind_c_address("wrong-pass", &c_address_b)
                .unwrap_err(),
            CryptoError::VaultCryptoFailed
        );

        // Invalid new_c_address fails fast.
        assert_eq!(
            vault
                .rebind_c_address("passphrase", "not-a-contract")
                .unwrap_err(),
            CryptoError::InvalidAddress
        );

        // Valid rebind changes c_address and nonce_b64, preserves ml_dsa_pk_hex, and decrypts cleanly.
        let rebound = vault.rebind_c_address("passphrase", &c_address_b).unwrap();
        assert_eq!(rebound.version, VAULT_VERSION);
        assert_eq!(rebound.c_address, c_address_b);
        assert_eq!(rebound.ml_dsa_pk_hex, vault.ml_dsa_pk_hex);
        assert_eq!(rebound.params, vault.params);
        assert_eq!(rebound.salt_b64, vault.salt_b64);
        assert_ne!(rebound.nonce_b64, vault.nonce_b64);
        assert_ne!(rebound.ciphertext_b64, vault.ciphertext_b64);

        let (decrypted_mnemonic, decrypted_kp) = rebound.decrypt_keypair("passphrase").unwrap();
        assert_eq!(decrypted_mnemonic.phrase(), mnemonic_a.phrase());
        assert_eq!(decrypted_kp.public_key_hex(), keypair_a.public_key_hex());
        assert_eq!(
            rebound.decrypt_keypair("wrong-pass").unwrap_err(),
            CryptoError::VaultCryptoFailed
        );

        // Forged vault with valid AEAD tag but mismatched ml_dsa_pk_hex fails with VaultIntegrityMismatch.
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [9u8; NONCE_LEN];
        let kek = params.derive_kek("passphrase", &salt).unwrap();
        let cipher = Aes256Gcm::new_from_slice(&*kek).unwrap();
        let ml_dsa_pk_hex = keypair_a.public_key_hex();
        let aad = build_aad(VAULT_VERSION, &c_address_a, &ml_dsa_pk_hex, params);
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
            c_address: c_address_a,
            ml_dsa_pk_hex,
            params,
            salt_b64: BASE64.encode(salt),
            nonce_b64: BASE64.encode(nonce_bytes),
            ciphertext_b64: BASE64.encode(ciphertext),
        };
        assert_eq!(
            forged
                .rebind_c_address("passphrase", &c_address_b)
                .unwrap_err(),
            CryptoError::VaultIntegrityMismatch
        );
    }
}
