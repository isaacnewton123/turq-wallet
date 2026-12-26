#![no_std]
#![deny(unsafe_code)]

//! On-chain savings vault and post-quantum attestation contract for Turq.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String,
};

const LEDGERS_PER_DAY: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 3 * LEDGERS_PER_DAY;
const BUMP_TO: u32 = 14 * LEDGERS_PER_DAY;
const MAX_NOTE_BYTES: u32 = 128;

/// Persistent storage keys for [`TurqPulse`].
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Vault token balance keyed by `(user, token)`.
    Balance(Address, Address),
    /// Latest attestation record keyed by `author`.
    Attestation(Address),
}

/// On-chain post-quantum attestation payload recorded by [`TurqPulse`].
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    /// Arbitrary 32-byte digest committed by the author.
    pub digest: BytesN<32>,
    /// UTF-8 note bounded to 128 bytes.
    pub note: String,
    /// Ledger timestamp when recorded.
    pub timestamp: u64,
}

/// Errors returned by [`TurqPulse`].
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PulseError {
    /// Amount must be positive (`> 0`).
    InvalidAmount = 1,
    /// Withdrawal exceeds the caller's deposited vault balance.
    InsufficientBalance = 2,
    /// Checked `i128` addition overflowed.
    Overflow = 3,
    /// Attestation note exceeds the 128-byte ceiling.
    NoteTooLong = 4,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    #[topic]
    pub user: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub user: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
    pub remaining_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attested {
    #[topic]
    pub author: Address,
    pub digest: BytesN<32>,
    pub timestamp: u64,
}

/// Soroban savings vault and post-quantum attestation contract for Turq.
#[contract]
pub struct TurqPulse;

#[contractimpl]
impl TurqPulse {
    /// Deposits `amount` of `token` into `user`'s vault balance (`user.require_auth()`).
    pub fn deposit(
        env: Env,
        user: Address,
        token: Address,
        amount: i128,
    ) -> Result<i128, PulseError> {
        user.require_auth();
        if amount <= 0 {
            return Err(PulseError::InvalidAmount);
        }

        let key = DataKey::Balance(user.clone(), token.clone());
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        let new_balance = current.checked_add(amount).ok_or(PulseError::Overflow)?;

        token::Client::new(&env, &token).transfer(&user, env.current_contract_address(), &amount);

        env.storage().persistent().set(&key, &new_balance);
        bump_persistent_and_instance(&env, &key);

        Deposited {
            user,
            token,
            amount,
            new_balance,
        }
        .publish(&env);
        Ok(new_balance)
    }

    /// Withdraws `amount` of `token` back to `user` (`user.require_auth()`).
    pub fn withdraw(
        env: Env,
        user: Address,
        token: Address,
        amount: i128,
    ) -> Result<i128, PulseError> {
        user.require_auth();
        if amount <= 0 {
            return Err(PulseError::InvalidAmount);
        }

        let key = DataKey::Balance(user.clone(), token.clone());
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if current < amount {
            return Err(PulseError::InsufficientBalance);
        }
        let remaining_balance = current - amount;

        if remaining_balance == 0 {
            env.storage().persistent().remove(&key);
            env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        } else {
            env.storage().persistent().set(&key, &remaining_balance);
            bump_persistent_and_instance(&env, &key);
        }

        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &user, &amount);

        Withdrawn {
            user,
            token,
            amount,
            remaining_balance,
        }
        .publish(&env);
        Ok(remaining_balance)
    }

    /// Returns `user`'s deposited vault balance for `token`.
    pub fn balance_of(env: Env, user: Address, token: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(user, token))
            .unwrap_or(0)
    }

    /// Stores a short attestation (`note.len() <= 128`) authored by `author`.
    pub fn attest(
        env: Env,
        author: Address,
        digest: BytesN<32>,
        note: String,
    ) -> Result<Attestation, PulseError> {
        author.require_auth();
        if note.len() > MAX_NOTE_BYTES {
            return Err(PulseError::NoteTooLong);
        }

        let timestamp = env.ledger().timestamp();
        let record = Attestation {
            digest: digest.clone(),
            note,
            timestamp,
        };
        let key = DataKey::Attestation(author.clone());
        env.storage().persistent().set(&key, &record);
        bump_persistent_and_instance(&env, &key);

        Attested {
            author,
            digest,
            timestamp,
        }
        .publish(&env);
        Ok(record)
    }

    /// Returns the most recent attestation recorded for `author`, if any.
    pub fn get_attestation(env: Env, author: Address) -> Option<Attestation> {
        env.storage()
            .persistent()
            .get(&DataKey::Attestation(author))
    }
}

fn bump_persistent_and_instance(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, BUMP_THRESHOLD, BUMP_TO);
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

#[cfg(test)]
mod test;
