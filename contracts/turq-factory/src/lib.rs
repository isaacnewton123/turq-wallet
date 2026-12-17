#![no_std]
#![deny(unsafe_code)]

//! Deterministic factory for deploying post-quantum [`TurqAccount`] contracts.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN,
    ContractExecutable, Env,
};

const ACCOUNT_SALT_DOMAIN: &[u8] = b"turq:account:v1";
const PUBLIC_KEY_LEN: usize = 1952;
const BUMP_THRESHOLD: u32 = 30 * 17_280;
const BUMP_TO: u32 = 120 * 17_280;

/// Persistent/instance storage keys for [`TurqFactory`].
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// 32-byte WASM hash of the `turq-account` executable deployed for new accounts.
    AccountWasmHash,
}

/// Error codes returned by [`TurqFactory`].
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    /// Supplied ML-DSA-65 public key is malformed (e.g., all zero bytes).
    InvalidPublicKey = 1,
    /// Factory instance is missing `AccountWasmHash` initialization state.
    NotInitialized = 2,
}

/// Event emitted when a new [`TurqAccount`] instance is deployed.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountDeployed {
    /// Deterministic deployed `C...` Smart Account address.
    #[topic]
    pub account: Address,
    /// SHA-256 digest of the owner's 1,952-byte ML-DSA-65 public key.
    pub public_key_hash: BytesN<32>,
}

/// Deterministic deployer for post-quantum `TurqAccount` contracts.
#[contract]
pub struct TurqFactory;

#[contractimpl]
impl TurqFactory {
    /// Initializes the factory with the uploaded `turq-account` WASM hash.
    pub fn __constructor(env: Env, account_wasm_hash: BytesN<32>) {
        env.storage()
            .instance()
            .set(&DataKey::AccountWasmHash, &account_wasm_hash);
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
    }

    /// Deterministically deploys (or returns if already deployed) the `TurqAccount` for `public_key`.
    pub fn deploy_account(
        env: Env,
        public_key: BytesN<PUBLIC_KEY_LEN>,
    ) -> Result<Address, FactoryError> {
        if public_key.to_array().iter().all(|&b| b == 0) {
            return Err(FactoryError::InvalidPublicKey);
        }
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);

        let wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::AccountWasmHash)
            .ok_or(FactoryError::NotInitialized)?;

        let salt = compute_salt(&env, &public_key);
        let deployer = env.deployer().with_current_contract(salt);
        let account = deployer.deployed_address();
        if account.exists() {
            return Ok(account);
        }

        let deployed =
            deployer.deploy_contract(ContractExecutable::Wasm(wasm_hash), (public_key.clone(),));
        let public_key_hash: BytesN<32> = env
            .crypto()
            .sha256(&Bytes::from_slice(&env, &public_key.to_array()))
            .into();
        AccountDeployed {
            account: deployed.clone(),
            public_key_hash,
        }
        .publish(&env);

        Ok(deployed)
    }

    /// Computes the counterfactual `C...` address for `public_key` without deploying.
    pub fn get_account_address(env: Env, public_key: BytesN<PUBLIC_KEY_LEN>) -> Address {
        let salt = compute_salt(&env, &public_key);
        env.deployer()
            .with_current_contract(salt)
            .deployed_address()
    }

    /// Returns the configured `turq-account` WASM hash.
    pub fn get_account_wasm_hash(env: Env) -> Result<BytesN<32>, FactoryError> {
        env.storage()
            .instance()
            .get(&DataKey::AccountWasmHash)
            .ok_or(FactoryError::NotInitialized)
    }
}

fn compute_salt(env: &Env, public_key: &BytesN<PUBLIC_KEY_LEN>) -> BytesN<32> {
    let mut data = Bytes::from_slice(env, ACCOUNT_SALT_DOMAIN);
    data.append(&Bytes::from_slice(env, &public_key.to_array()));
    env.crypto().sha256(&data).into()
}

#[cfg(test)]
mod test;
