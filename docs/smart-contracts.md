# Soroban Smart Contracts & Protocol 30 Specification

> **Related Docs:** [Architecture](./architecture.md) · [Cryptography](./cryptography.md) · [dApp Integration](./dapp-integration.md) · [Security & Testing](./security-and-testing.md)

---

## 1. Toolchain & Platform Constraints

All three Turq contracts (`turq-account`, `turq-factory`, `turq-pulse`) target **Stellar Protocol 30** and adhere to Soroban platform rules:

- **`#![no_std]`** using `soroban-sdk = "30"` (major version tracks Protocol 30).
- **Target:** `wasm32v1-none` (Rust `1.91+`), compiled and post-processed with `stellar contract build` (`stellar-cli` `30.0.0+`).
- **Release Profile:** `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`, `overflow-checks = true`.
- **Binary Size Ceiling:** Under the network's `128 KB` contract WASM limit.
- **Storage & TTL Discipline:** Single `#[contracttype] enum DataKey` per contract to eliminate storage key collisions, with explicit `extend_ttl` bumps on writes.

---

## 2. `TurqFactory` (`contracts/turq-factory`)

`TurqFactory` ensures deterministic counterfactual addressing: restoring the same 24-word BIP-39 mnemonic always computes and resolves the identical `C...` Smart Account address.

### Storage & State

```rust
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    AccountWasmHash, // BytesN<32>
}
```

### Public Entrypoints

| Function                | Signature                                                               | Auth                        | Behavior                                                                                                                                                                                                                                                                                                                                          |
| :---------------------- | :---------------------------------------------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `__constructor`         | `(env: Env, account_wasm_hash: BytesN<32>)`                             | Deploy-time atomic          | Stores `AccountWasmHash` in `instance()` storage.                                                                                                                                                                                                                                                                                                 |
| `deploy_account`        | `(env: Env, public_key: BytesN<1952>) -> Result<Address, FactoryError>` | Permissionless (idempotent) | Computes `salt = env.crypto().sha256(&(b"turq:account:v1" \|\| public_key))`. If an instance already exists at `deployed_address()`, returns it without error; otherwise deploys `TurqAccount` via `env.deployer().with_current_contract(salt).deploy_contract(ContractExecutable::Wasm(wasm_hash), (public_key,))`, and emits `AccountDeployed`. |
| `get_account_address`   | `(env: Env, public_key: BytesN<1952>) -> Address`                       | Read-only                   | Returns the deterministic `C...` address via `env.deployer().with_current_contract(salt).deployed_address()` prior to deployment.                                                                                                                                                                                                                 |
| `get_account_wasm_hash` | `(env: Env) -> Result<BytesN<32>, FactoryError>`                        | Read-only                   | Returns the stored `AccountWasmHash` used to deploy new `TurqAccount` instances (or `FactoryError::NotInitialized` if unset).                                                                                                                                                                                                                     |

### Events

- `AccountDeployed { #[topic] account: Address, public_key_hash: BytesN<32> }`: emits the 32-byte SHA-256 hash of the 1,952-byte public key (keeping event size minimal and well below the `16 KB` per-transaction event ceiling).

---

## 3. `TurqAccount` (`contracts/turq-account`)

`TurqAccount` is a self-custodial post-quantum Smart Account implementing `soroban_sdk::auth::CustomAccountInterface`.

### 3.1 Storage Schema

```rust
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    OwnerPk,      // BytesN<1952>: ML-DSA-65 public key (instance storage)
    Frozen,       // bool: emergency pause flag (instance storage)
    MaxPerTx,     // Option<i128>: optional on-chain per-tx SEP-41 cap in stroops
}
```

Storing `OwnerPk`, `Frozen`, and `MaxPerTx` in `instance()` storage (~2 KB total, well below the `64 KB` entry limit) ensures every `__check_auth` invocation loads all account state in a single ledger footprint read and refreshes instance TTL (`BUMP_THRESHOLD = 3 * 17280`, `BUMP_TO = 14 * 17280` ledgers) automatically.

### 3.2 Error Codes (`#[contracterror]`)

Error discriminants are part of the public ABI and must never be renumbered across upgrades:

| Code | Variant               | Condition                                                                                                                                                    |
| :--- | :-------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1`  | `AccountFrozen`       | Account is frozen and `auth_contexts` attempts any call other than `self.set_frozen(false)` or `self.rotate_signer(...)`.                                    |
| `2`  | `InvalidAmount`       | A SEP-41 spending context carries a negative `i128` amount (or `set_max_per_tx` receives a negative cap).                                                    |
| `3`  | `ExceedsMaxPerTx`     | Cumulative SEP-41 spending (`transfer`, `transfer_from`, `transfer_muxed`, `approve`, `burn`, `burn_from`) exceeds the configured on-chain `MaxPerTx` guard. |
| `4`  | `InvalidContextShape` | Missing or invalid argument structure in `auth_contexts` during policy check.                                                                                |
| `5`  | `InvalidPublicKey`    | Attempted `rotate_signer` with empty or zeroed key bytes.                                                                                                    |

_(Note: When `env.crypto().ml_dsa_65_verify(...)` (the `soroban-sdk` 30 wrapper around the `CAP-0087` `verify_sig_ml_dsa_65` host function) rejects an invalid signature or mismatched FIPS 204 context, the Soroban host traps directly with `Error(Crypto, InvalidInput)`.)_

### 3.3 `__check_auth` Verification & Policy Enforcement

```rust
pub const PUBLIC_KEY_LEN: usize = 1952;
pub const SIGNATURE_LEN: usize = 3309;
pub const CONTEXT_ONCHAIN_AUTH: &[u8] = b"turq:soroban-auth:v1";
```

Execution order inside `__check_auth(env, signature_payload: Hash<32>, signature: BytesN<3309>, auth_contexts: Vec<Context>)`:

1. **Extend Instance TTL:** Bump instance storage TTL so active accounts never archive unexpectedly.
2. **Load `OwnerPk` and Verify Post-Quantum Signature (First):** Read `OwnerPk` (`BytesN<1952>`) from instance storage and verify the ML-DSA-65 signature **before** reading `Frozen` or `MaxPerTx`, so unauthenticated callers cannot probe policy errors:
   ```rust
   // Invokes the Protocol 30 CAP-0087 host function `verify_sig_ml_dsa_65`
   let payload = signature_payload.to_bytes().into_bytes();
   let context = Bytes::from_slice(&env, CONTEXT_ONCHAIN_AUTH);
   env.crypto().ml_dsa_65_verify(
       &owner_pk,
       &payload,
       &signature,
       &context,
   );
   ```
   Verifying `signature_payload` directly binds the ML-DSA-65 signature to the exact `network_id`, `nonce`, `signature_expiration_ledger`, and invocation call tree.
3. **Read and Inspect On-Chain Policy State (`Frozen` and `MaxPerTx`):**
   - Read `Frozen` (`bool`); if `Frozen == true`, inspect every `Context` in `auth_contexts`. Reject (`Err(AccountError::AccountFrozen)`) unless every context is a `Context::Contract` targeting `env.current_contract_address()` with `fn_name` equal to `"set_frozen"` or `"rotate_signer"`.
   - Read `MaxPerTx` (`Option<i128>`); if `MaxPerTx == Some(cap)`, inspect every `Context::Contract` whose `fn_name` is a SEP-41 spending method (`burn` at `args[1]`, `transfer` / `approve` / `burn_from` / `transfer_muxed` at `args[2]`, or `transfer_from` at `args[3]`), validate that each `amount` decodes as `i128` (`AccountError::InvalidContextShape`) and satisfies `amount >= 0` (`AccountError::InvalidAmount`), and accumulate `cumulative_amount` via `checked_add`, rejecting if overflow or `cumulative_amount > cap` (`AccountError::ExceedsMaxPerTx`) so single-call bypasses and mixed-method batches cannot exceed the ceiling.
4. **Return `Ok(())`.**

### 3.4 Self-Authorized Management Methods

Every management method calls `env.current_contract_address().require_auth()`, routing authorization back through `__check_auth` so only the ML-DSA-65 owner can invoke them:

- `set_frozen(env: Env, frozen: bool)`: Sets `DataKey::Frozen` and emits `FreezeToggled { account, frozen }`.
- `set_max_per_tx(env: Env, max_per_tx: Option<i128>) -> Result<(), AccountError>`: Updates on-chain per-tx SEP-41 spending cap (`max_per_tx >= 0`) and emits `PolicyUpdated`.
- `rotate_signer(env: Env, new_pk: BytesN<1952>) -> Result<(), AccountError>`: Replaces `DataKey::OwnerPk` in place without changing the `C...` address, and emits `SignerRotated`.
- `upgrade(env: Env, new_wasm_hash: BytesN<32>)`: Calls `env.deployer().update_current_contract(ContractExecutable::Wasm(new_wasm_hash))`.
- `get_owner(env: Env) -> BytesN<1952>` / `is_frozen(env: Env) -> bool` / `get_max_per_tx(env: Env) -> Option<i128>`: Read-only view helpers.

---

## 4. Two-Pass Soroban Simulation & Protocol 30 Resource Profile

A critical Protocol 30 implementation detail is the distinction between **Recording Mode** and **Enforcing Mode** simulation:

1. **Recording Mode (Pre-Sign):** Calling `simulateTransaction` on an unsigned transaction records which addresses require `require_auth` and emits `SorobanAuthorizationEntry` preimages, **but skips executing `__check_auth`**. Resource estimates from this pass omit ML-DSA-65 verification. Submitting with Recording Mode footprints fails on-chain with `INVOKE_HOST_FUNCTION_RESOURCE_LIMIT_EXCEEDED`.
2. **Enforcing Mode (Post-Sign):** After the browser signs the `signature_payload` with ML-DSA-65 (`3,309` bytes) and attaches the signature to the `SorobanAuthorizationEntry`, both the client and `turq-server` re-run `simulateTransaction`. Soroban executes `TurqAccount::__check_auth` end-to-end and returns accurate CPU instruction counts, read/write ledger bytes, and resource fees.

### Expected Resource Profile (ML-DSA-65 `TurqAccount` vs. Classic Ed25519 Smart Account)

| Metric                           | Ed25519 Custom Account | Turq `ML-DSA-65` Account | Protocol 30 Mainnet/Testnet Limit |
| :------------------------------- | :--------------------- | :----------------------- | :-------------------------------- |
| `__check_auth` CPU Instructions  | ~0.84 M                | **~2.74 M – 3.10 M**     | `400 M` per tx                    |
| Stored Public Key (`OwnerPk`)    | 32 bytes               | **1,952 bytes**          | `64 KB` per ledger entry          |
| Auth Entry Signature Payload     | 64 bytes               | **3,309 bytes**          | `~129 KB` tx size                 |
| Tx Size Overhead (Single Signer) | ~0.3 KB                | **~5.3 KB**              | `~129 KB` tx size                 |

_Note: Exact ledger stroop fees and CPU instructions are measured dynamically via Enforcing Mode simulation prior to every Testnet submission._

---

## 5. `TurqPulse` Vault & Attestation Contract (`contracts/turq-pulse`)

`contracts/turq-pulse` implements two on-chain workflows authorized via `Address::require_auth()`:

1. **Quantum Savings Vault:**
   - `deposit(env: Env, user: Address, token: Address, amount: i128) -> Result<i128, PulseError>`: Calls `user.require_auth()`, validates `amount > 0`, invokes `TokenClient::new(&env, &token).transfer(&user, &current_contract, &amount)`, updates `persistent()` balance `Balance(user, token)`, extends TTL, and emits `Deposited`.
   - `withdraw(env: Env, user: Address, token: Address, amount: i128) -> Result<i128, PulseError>`: Calls `user.require_auth()`, checks sufficient balance, transfers back to `user`, and emits `Withdrawn`.
   - `balance_of(env: Env, user: Address, token: Address) -> i128`: Read-only view.
2. **Post-Quantum Attestation Registry (contract bytecode only; `apps/pulse` UI focuses on the savings vault):**
   - `attest(env: Env, author: Address, digest: BytesN<32>, note: String) -> Result<Attestation, PulseError>`: Calls `author.require_auth()`, validates `note.len() <= 128`, records `(digest, note, ledger_timestamp)` in `persistent()` storage keyed by `author`, and emits `Attested`.
   - `get_attestation(env: Env, author: Address) -> Option<Attestation>`: Read-only view.

Because `TurqPulse` uses `Address::require_auth()` (never assuming `G...` Ed25519 keys), Soroban routes authorization directly to `TurqAccount::__check_auth`.
