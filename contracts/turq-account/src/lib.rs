#![no_std]
#![deny(unsafe_code)]

//! Post-quantum Soroban smart account contract verifying NIST FIPS 204 ML-DSA-65 signatures
//! through Stellar Protocol 30 (`CAP-0087`) host cryptography.

use soroban_sdk::auth::{Context, CustomAccountInterface};
use soroban_sdk::crypto::Hash;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, Address,
    Bytes, BytesN, ContractExecutable, Env, Symbol, TryFromVal, Vec,
};

/// Encoded length in bytes of a FIPS 204 ML-DSA-65 verifying key.
pub const PUBLIC_KEY_LEN: usize = 1952;
/// Encoded length in bytes of a FIPS 204 ML-DSA-65 signature.
pub const SIGNATURE_LEN: usize = 3309;
/// FIPS 204 context string for Soroban `__check_auth`.
pub const CONTEXT_ONCHAIN_AUTH: &[u8] = b"turq:soroban-auth:v1";

const LEDGERS_PER_DAY: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 3 * LEDGERS_PER_DAY;
const BUMP_TO: u32 = 14 * LEDGERS_PER_DAY;

/// Instance storage keys for [`TurqAccount`].
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// 1,952-byte encoded FIPS 204 ML-DSA-65 verifying key.
    OwnerPk,
    /// Emergency freeze kill-switch flag.
    Frozen,
    /// Optional per-transaction `i128` stroop cap across SEP-41 spending auth contexts
    /// (`transfer`, `transfer_from`, `transfer_muxed`, `approve`, `burn`, `burn_from`).
    MaxPerTx,
}

/// Errors returned by [`TurqAccount`].
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    /// Account is in emergency-freeze mode and rejects external authorizations.
    AccountFrozen = 1,
    /// Supplied amount or cap is negative or outside valid bounds.
    InvalidAmount = 2,
    /// Cumulative SEP-41 spending amount exceeds the configured `MaxPerTx` cap.
    ExceedsMaxPerTx = 3,
    /// Auth context arguments do not match the expected SEP-41 shape.
    InvalidContextShape = 4,
    /// Supplied ML-DSA-65 public key is malformed (e.g., all zero bytes).
    InvalidPublicKey = 5,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FreezeToggled {
    #[topic]
    pub account: Address,
    pub frozen: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    #[topic]
    pub account: Address,
    pub max_per_tx: Option<i128>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerRotated {
    #[topic]
    pub account: Address,
    /// SHA-256 digest of the new 1,952-byte ML-DSA-65 verifying key.
    pub new_public_key_hash: BytesN<32>,
}

/// Post-quantum Soroban smart account contract.
#[contract]
pub struct TurqAccount;

#[contractimpl]
impl TurqAccount {
    /// Initializes the smart account with its 1,952-byte ML-DSA-65 public key.
    pub fn __constructor(env: Env, owner_pk: BytesN<PUBLIC_KEY_LEN>) -> Result<(), AccountError> {
        if is_all_zero(&owner_pk) {
            return Err(AccountError::InvalidPublicKey);
        }
        env.storage().instance().set(&DataKey::OwnerPk, &owner_pk);
        env.storage().instance().set(&DataKey::Frozen, &false);
        bump_instance(&env);
        Ok(())
    }

    /// Toggles the emergency freeze flag (self-authorized).
    pub fn set_frozen(env: Env, frozen: bool) {
        let account = env.current_contract_address();
        account.require_auth();
        env.storage().instance().set(&DataKey::Frozen, &frozen);
        bump_instance(&env);
        FreezeToggled { account, frozen }.publish(&env);
    }

    /// Updates or clears the per-transaction stroop ceiling (self-authorized).
    pub fn set_max_per_tx(env: Env, max_per_tx: Option<i128>) -> Result<(), AccountError> {
        let account = env.current_contract_address();
        account.require_auth();
        match max_per_tx {
            Some(cap) if cap < 0 => return Err(AccountError::InvalidAmount),
            Some(cap) => env.storage().instance().set(&DataKey::MaxPerTx, &cap),
            None => env.storage().instance().remove(&DataKey::MaxPerTx),
        }
        bump_instance(&env);
        PolicyUpdated {
            account,
            max_per_tx,
        }
        .publish(&env);
        Ok(())
    }

    /// Rotates the account's ML-DSA-65 verifying key (self-authorized).
    pub fn rotate_signer(env: Env, new_pk: BytesN<PUBLIC_KEY_LEN>) -> Result<(), AccountError> {
        let account = env.current_contract_address();
        account.require_auth();
        if is_all_zero(&new_pk) {
            return Err(AccountError::InvalidPublicKey);
        }
        env.storage().instance().set(&DataKey::OwnerPk, &new_pk);
        bump_instance(&env);
        let new_public_key_hash: BytesN<32> = env.crypto().sha256(&new_pk.to_bytes()).into();
        SignerRotated {
            account,
            new_public_key_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Upgrades the contract executable WASM hash (self-authorized).
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        env.current_contract_address().require_auth();
        bump_instance(&env);
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
    }

    /// Returns the active 1,952-byte ML-DSA-65 public key.
    pub fn get_owner(env: Env) -> BytesN<PUBLIC_KEY_LEN> {
        env.storage()
            .instance()
            .get(&DataKey::OwnerPk)
            .unwrap_or_else(|| env.panic_with_error(AccountError::InvalidPublicKey))
    }

    /// Returns whether the account is currently frozen.
    pub fn is_frozen(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Frozen)
            .unwrap_or(false)
    }

    /// Returns the active per-transaction stroop cap, if configured.
    pub fn get_max_per_tx(env: Env) -> Option<i128> {
        env.storage().instance().get(&DataKey::MaxPerTx)
    }
}

#[contractimpl]
impl CustomAccountInterface for TurqAccount {
    type Signature = BytesN<SIGNATURE_LEN>;
    type Error = AccountError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Self::Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        bump_instance(&env);

        let owner_pk: BytesN<PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::OwnerPk)
            .ok_or(AccountError::InvalidPublicKey)?;

        // Verify ML-DSA-65 before reading policy state so unauthenticated calls cannot probe policy errors.
        let payload = signature_payload.to_bytes().into_bytes();
        let context = Bytes::from_slice(&env, CONTEXT_ONCHAIN_AUTH);
        env.crypto()
            .ml_dsa_65_verify(&owner_pk, &payload, &signatures, &context);

        if env
            .storage()
            .instance()
            .get(&DataKey::Frozen)
            .unwrap_or(false)
        {
            if auth_contexts.is_empty() {
                return Err(AccountError::AccountFrozen);
            }
            let self_addr = env.current_contract_address();
            let set_frozen_sym = Symbol::new(&env, "set_frozen");
            let rotate_signer_sym = Symbol::new(&env, "rotate_signer");
            for ctx in auth_contexts.iter() {
                match ctx {
                    Context::Contract(c)
                        if c.contract == self_addr
                            && (c.fn_name == set_frozen_sym || c.fn_name == rotate_signer_sym) => {}
                    _ => return Err(AccountError::AccountFrozen),
                }
            }
        }

        if let Some(cap) = env.storage().instance().get::<_, i128>(&DataKey::MaxPerTx) {
            let burn_sym = symbol_short!("burn");
            let transfer_sym = symbol_short!("transfer");
            let approve_sym = symbol_short!("approve");
            let burn_from_sym = symbol_short!("burn_from");
            let transfer_muxed_sym = Symbol::new(&env, "transfer_muxed");
            let transfer_from_sym = Symbol::new(&env, "transfer_from");
            let mut cumulative_amount: i128 = 0;
            for ctx in auth_contexts.iter() {
                let Context::Contract(c) = ctx else {
                    continue;
                };
                let amount_idx: u32 = if c.fn_name == burn_sym {
                    1
                } else if c.fn_name == transfer_sym
                    || c.fn_name == approve_sym
                    || c.fn_name == burn_from_sym
                    || c.fn_name == transfer_muxed_sym
                {
                    2
                } else if c.fn_name == transfer_from_sym {
                    3
                } else {
                    continue;
                };
                let amount_val = c
                    .args
                    .get(amount_idx)
                    .ok_or(AccountError::InvalidContextShape)?;
                let amount = i128::try_from_val(&env, &amount_val)
                    .map_err(|_| AccountError::InvalidContextShape)?;
                if amount < 0 {
                    return Err(AccountError::InvalidAmount);
                }
                cumulative_amount = cumulative_amount
                    .checked_add(amount)
                    .ok_or(AccountError::ExceedsMaxPerTx)?;
                if cumulative_amount > cap {
                    return Err(AccountError::ExceedsMaxPerTx);
                }
            }
        }

        Ok(())
    }
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn is_all_zero(bytes: &BytesN<PUBLIC_KEY_LEN>) -> bool {
    bytes.to_array().iter().all(|&b| b == 0)
}

#[cfg(test)]
mod test;
