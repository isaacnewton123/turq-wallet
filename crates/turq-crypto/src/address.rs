//! Deterministic `TurqFactory` deployment salt and counterfactual `C...` StrKey derivation.

use sha2::{Digest, Sha256};
use stellar_strkey::Contract;

use crate::error::CryptoError;
use crate::keys::ML_DSA_65_PK_LEN;

/// Domain prefix mixed into the deterministic `TurqFactory` deployment salt.
pub const ACCOUNT_SALT_DOMAIN: &[u8] = b"turq:account:v1";

// Stellar XDR discriminant constants for HashIdPreimage::ContractId
const ENVELOPE_TYPE_CONTRACT_ID: u32 = 8;
const CONTRACT_ID_PREIMAGE_FROM_ADDRESS: u32 = 0;
const SC_ADDRESS_TYPE_CONTRACT: u32 = 1;

/// Computes the 32-byte deterministic `TurqFactory` salt: `SHA-256(b"turq:account:v1" || pk_1952)`.
#[must_use]
pub fn derive_account_salt(public_key: &[u8; ML_DSA_65_PK_LEN]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(ACCOUNT_SALT_DOMAIN);
    hasher.update(public_key);
    hasher.finalize().into()
}

/// Computes the counterfactual Soroban `C...` contract StrKey matching
/// `env.deployer().with_address(factory, salt).deployed_address()`.
pub fn derive_smart_account_address(
    factory_c_address: &str,
    network_passphrase: &str,
    public_key: &[u8; ML_DSA_65_PK_LEN],
) -> Result<String, CryptoError> {
    if network_passphrase.is_empty() {
        return Err(CryptoError::InvalidAddress);
    }
    let factory =
        Contract::from_string(factory_c_address).map_err(|_| CryptoError::InvalidAddress)?;
    let salt = derive_account_salt(public_key);

    let network_id: [u8; 32] = Sha256::digest(network_passphrase.as_bytes()).into();

    // XDR serialization of HashIdPreimage::ContractId:
    // - EnvelopeType (4 bytes BE): 8 (ENVELOPE_TYPE_CONTRACT_ID)
    // - networkID (32 bytes)
    // - ContractIdPreimageType (4 bytes BE): 0 (CONTRACT_ID_PREIMAGE_FROM_ADDRESS)
    // - SCAddressType (4 bytes BE): 1 (SC_ADDRESS_TYPE_CONTRACT)
    // - contractId (32 bytes): factory.0
    // - salt (32 bytes)
    let mut preimage_hasher = Sha256::new();
    preimage_hasher.update(ENVELOPE_TYPE_CONTRACT_ID.to_be_bytes());
    preimage_hasher.update(network_id);
    preimage_hasher.update(CONTRACT_ID_PREIMAGE_FROM_ADDRESS.to_be_bytes());
    preimage_hasher.update(SC_ADDRESS_TYPE_CONTRACT.to_be_bytes());
    preimage_hasher.update(factory.0);
    preimage_hasher.update(salt);
    let contract_id: [u8; 32] = preimage_hasher.finalize().into();

    Ok(Contract(contract_id).to_string().as_str().to_owned())
}
