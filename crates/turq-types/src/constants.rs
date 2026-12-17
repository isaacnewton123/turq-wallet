//! Network constants and Stellar StrKey validation helpers.

use stellar_strkey::{ed25519::PublicKey, Contract, Strkey};

use crate::error::TypesError;

/// CAIP-2 identifier for Stellar Testnet.
pub const STELLAR_TESTNET_CAIP2: &str = "stellar:testnet";

/// Stellar Testnet network passphrase.
pub const STELLAR_TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";

/// Stellar Testnet Soroban RPC endpoint.
pub const STELLAR_TESTNET_RPC_URL: &str = "https://soroban-testnet.stellar.org";

/// Stellar Testnet Horizon REST API endpoint.
pub const STELLAR_TESTNET_HORIZON_URL: &str = "https://horizon-testnet.stellar.org";

/// Stellar Testnet Friendbot faucet endpoint (funds classic `G...` addresses only).
pub const STELLAR_TESTNET_FRIENDBOT_URL: &str = "https://friendbot.stellar.org";

/// Native XLM Stellar Asset Contract (SAC) address on Testnet.
pub const NATIVE_XLM_SAC_TESTNET: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/// Circle USDC classic issuer on Testnet.
pub const USDC_ISSUER_TESTNET: &str = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/// Circle USDC Stellar Asset Contract (SAC) address on Testnet.
pub const USDC_SAC_TESTNET: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/// Number of stroops per 1 XLM / standard 7-decimal Stellar asset unit (`10^7`).
pub const STROOPS_PER_UNIT: i128 = 10_000_000;

/// Validates a `C...` Soroban contract StrKey and returns its 32-byte contract ID.
pub fn validate_c_address(address: &str) -> Result<[u8; 32], TypesError> {
    Contract::from_string(address)
        .map(|c| c.0)
        .map_err(|_| TypesError::InvalidAddress {
            expected: "C...",
            address: address.to_owned(),
        })
}

/// Validates a classic `G...` Ed25519 account StrKey and returns its 32-byte public key.
pub fn validate_g_address(address: &str) -> Result<[u8; 32], TypesError> {
    PublicKey::from_string(address)
        .map(|pk| pk.0)
        .map_err(|_| TypesError::InvalidAddress {
            expected: "G...",
            address: address.to_owned(),
        })
}

/// Validates either a classic `G...` account or a `C...` contract StrKey.
pub fn validate_recipient_address(address: &str) -> Result<(), TypesError> {
    match Strkey::from_string(address) {
        Ok(Strkey::PublicKeyEd25519(_) | Strkey::Contract(_)) => Ok(()),
        _ => Err(TypesError::InvalidAddress {
            expected: "G... or C...",
            address: address.to_owned(),
        }),
    }
}
