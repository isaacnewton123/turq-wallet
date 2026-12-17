//! 24-word BIP-39 mnemonic generation, validation, and zeroized secret wrapper.

use bip39::{Language, Mnemonic};
use core::fmt;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::CryptoError;

/// Required BIP-39 entropy length (`256 bits`).
pub const BIP39_ENTROPY_LEN: usize = 32;

/// Required BIP-39 word count (`24` words).
pub const BIP39_WORD_COUNT: usize = 24;

/// Zeroizing wrapper holding a validated 24-word English BIP-39 mnemonic phrase.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct SecretMnemonic(Zeroizing<String>);

impl SecretMnemonic {
    /// Generates a fresh 24-word English BIP-39 mnemonic using CSPRNG entropy.
    pub fn generate_24_words() -> Result<Self, CryptoError> {
        let mut entropy = Zeroizing::new([0u8; BIP39_ENTROPY_LEN]);
        getrandom::fill(&mut *entropy).map_err(|_| CryptoError::EntropyFailure)?;
        let mnemonic = Mnemonic::from_entropy_in(Language::English, &*entropy)
            .map_err(|_| CryptoError::InvalidMnemonic)?;
        let phrase = Zeroizing::new(mnemonic.to_string());
        Ok(Self(phrase))
    }

    /// Parses and validates a 24-word English BIP-39 mnemonic (rejecting 12/15/18/21-word phrases).
    pub fn parse_24_words(phrase: &str) -> Result<Self, CryptoError> {
        let normalized_input = Zeroizing::new(phrase.to_lowercase());
        let mnemonic = Mnemonic::parse_in(Language::English, normalized_input.as_str())
            .map_err(|_| CryptoError::InvalidMnemonic)?;
        if mnemonic.word_count() != BIP39_WORD_COUNT {
            return Err(CryptoError::InvalidMnemonic);
        }
        Ok(Self(Zeroizing::new(mnemonic.to_string())))
    }

    /// Borrows the normalized 24-word mnemonic phrase.
    #[must_use]
    pub fn phrase(&self) -> &str {
        &self.0
    }

    pub(crate) fn to_bip39_seed(&self) -> Result<Zeroizing<[u8; 64]>, CryptoError> {
        let mnemonic = Mnemonic::parse_in(Language::English, self.0.as_str())
            .map_err(|_| CryptoError::InvalidMnemonic)?;
        if mnemonic.word_count() != BIP39_WORD_COUNT {
            return Err(CryptoError::InvalidMnemonic);
        }
        Ok(Zeroizing::new(mnemonic.to_seed("")))
    }
}

impl fmt::Debug for SecretMnemonic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretMnemonic([REDACTED])")
    }
}
