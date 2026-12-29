//! HKDF-SHA256 derivation and NIST FIPS 204 ML-DSA-65 keypair management.

use core::fmt;
use hkdf::Hkdf;
use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::CryptoError;
use crate::mnemonic::SecretMnemonic;

/// HKDF-SHA256 domain separation salt.
pub const HKDF_SALT: &[u8] = b"turq-wallet-stellar-mldsa65-v1";

/// HKDF-SHA256 derivation info path (`65'` = ML-DSA-65, `148'` = Stellar SLIP-0044, `0'` = account 0).
pub const HKDF_INFO_PATH: &[u8] = b"m/turq/65'/148'/0'";

/// Byte length of an ML-DSA-65 seed (`ξ`).
pub const ML_DSA_65_SEED_LEN: usize = 32;

/// Byte length of an encoded FIPS 204 ML-DSA-65 public key.
pub const ML_DSA_65_PK_LEN: usize = 1952;

/// Byte length of an encoded FIPS 204 ML-DSA-65 signature.
pub const ML_DSA_65_SIG_LEN: usize = 3309;

/// Zeroizing wrapper holding the 32-byte ML-DSA-65 seed `ξ`.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct MlDsaSeed(Zeroizing<[u8; ML_DSA_65_SEED_LEN]>);

impl MlDsaSeed {
    /// Wraps a 32-byte ML-DSA-65 seed in a zeroizing buffer.
    #[must_use]
    pub fn from_bytes(mut bytes: [u8; ML_DSA_65_SEED_LEN]) -> Self {
        let wrapped = Zeroizing::new(bytes);
        bytes.zeroize();
        Self(wrapped)
    }

    /// Deterministically derives `MlDsaSeed` from a validated 24-word BIP-39 mnemonic.
    pub fn from_mnemonic(mnemonic: &SecretMnemonic) -> Result<Self, CryptoError> {
        let bip39_seed = mnemonic.to_bip39_seed()?;
        let hk = Hkdf::<Sha256>::new(Some(HKDF_SALT), &*bip39_seed);
        let mut xi = Zeroizing::new([0u8; ML_DSA_65_SEED_LEN]);
        hk.expand(HKDF_INFO_PATH, &mut *xi)
            .map_err(|_| CryptoError::KeyDerivationFailed)?;
        Ok(Self(xi))
    }

    /// Borrows the 32-byte seed bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8; ML_DSA_65_SEED_LEN] {
        &self.0
    }
}

impl fmt::Debug for MlDsaSeed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MlDsaSeed([REDACTED])")
    }
}

/// ML-DSA-65 keypair holding a zeroizing expanded signing key and encoded public key.
#[derive(ZeroizeOnDrop)]
pub struct TurqKeypair {
    signing_key: SigningKey<MlDsa65>,
    #[zeroize(skip)]
    public_key: [u8; ML_DSA_65_PK_LEN],
}

impl TurqKeypair {
    /// Derives an ML-DSA-65 keypair deterministically from a 24-word mnemonic.
    pub fn from_mnemonic(mnemonic: &SecretMnemonic) -> Result<Self, CryptoError> {
        let seed = MlDsaSeed::from_mnemonic(mnemonic)?;
        Ok(Self::from_owned_seed(seed))
    }

    /// Derives an ML-DSA-65 keypair deterministically from a 32-byte ML-DSA seed `ξ`.
    #[must_use]
    pub fn from_seed(seed: &MlDsaSeed) -> Self {
        Self::from_owned_seed(seed.clone())
    }

    fn from_owned_seed(seed: MlDsaSeed) -> Self {
        let signing_key = Self::expand_signing_key(&seed);
        let encoded_vk = signing_key.verifying_key().encode();
        let mut public_key = [0u8; ML_DSA_65_PK_LEN];
        public_key.copy_from_slice(encoded_vk.as_slice());
        Self {
            signing_key,
            public_key,
        }
    }

    pub(crate) fn expand_signing_key(seed: &MlDsaSeed) -> SigningKey<MlDsa65> {
        let seed_ref: &Seed = seed.as_bytes().into();
        SigningKey::<MlDsa65>::from_seed(seed_ref)
    }

    pub(crate) fn signing_key(&self) -> &SigningKey<MlDsa65> {
        &self.signing_key
    }

    /// Returns the 1,952-byte encoded FIPS 204 ML-DSA-65 public key.
    #[must_use]
    pub fn public_key_bytes(&self) -> &[u8; ML_DSA_65_PK_LEN] {
        &self.public_key
    }

    /// Returns the lowercase hex encoding (3,904 characters) of the public key.
    #[must_use]
    pub fn public_key_hex(&self) -> String {
        hex::encode(self.public_key.as_slice())
    }

    /// Returns the SHA-256 commitment of the 1,952-byte public key.
    #[must_use]
    pub fn public_key_sha256(&self) -> [u8; 32] {
        Sha256::digest(self.public_key.as_slice()).into()
    }
}

impl fmt::Debug for TurqKeypair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TurqKeypair")
            .field("public_key_hex", &self.public_key_hex())
            .finish_non_exhaustive()
    }
}
