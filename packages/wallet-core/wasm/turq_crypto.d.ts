/* tslint:disable */
/* eslint-disable */

/**
 * Result of importing and encrypting a 24-word mnemonic in a single Argon2id + ML-DSA-65 pass.
 *
 * Holds both serialized public vault metadata JSON and the ready-to-use [`WasmUnlockedSigner`]
 * handle without re-decrypting the vault.
 */
export class WasmImportedVault {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Returns the serialized public identity and encrypted `vault_json` metadata JSON.
     */
    metadata_json(): string;
    /**
     * Takes ownership of the unlocked [`WasmUnlockedSigner`] handle.
     *
     * Can only be called once; subsequent calls return an error.
     */
    take_signer(): WasmUnlockedSigner;
}

/**
 * Unlocked in-memory ML-DSA-65 signer handle kept inside WASM linear memory.
 *
 * Holds an expanded `TurqKeypair` and bound `c_address` so repeated signing calls avoid
 * re-running Argon2id decryption, BIP-39 derivation, and ML-DSA-65 key expansion.
 * Calling [`WasmUnlockedSigner::lock`] immediately drops and zeroizes the underlying keypair.
 */
export class WasmUnlockedSigner {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Discards any pending `c_address` staged by [`WasmUnlockedSigner::rebind_factory`].
     */
    abort_rebind(): void;
    /**
     * Drops and zeroizes any cached 32-byte seed without locking the expanded signer.
     */
    clear_seed(): void;
    /**
     * Commits the `c_address` staged by [`WasmUnlockedSigner::rebind_factory`] onto this signer.
     */
    commit_rebind(): void;
    /**
     * Expands a cached signer handle directly from a 32-byte ML-DSA-65 seed (`ξ`) without
     * running Argon2id, verifying that the derived public key matches the vault `ml_dsa_pk_hex`.
     */
    static from_seed(vault_json: string, seed_bytes: Uint8Array | number[]): WasmUnlockedSigner;
    /**
     * Imports a 24-word BIP-39 phrase, derives ML-DSA-65 + `C...` once, encrypts the vault once
     * with default Argon2id parameters, and returns both vault metadata and an unlocked signer.
     */
    static import_and_unlock(mnemonic_phrase: string, passphrase: string, factory_c_address: string, network_passphrase: string): WasmImportedVault;
    /**
     * Drops and zeroizes the in-memory `TurqKeypair` and expanded `SigningKey<MlDsa65>`.
     */
    lock(): void;
    /**
     * Returns the public identity JSON metadata for this unlocked signer without exposing secrets.
     */
    public_identity_json(): string;
    /**
     * Decrypts `vault_json` once inside WASM, verifies it matches this active signer,
     * re-encrypts it for the Soroban Smart Account derived from `factory_c_address` and
     * `network_passphrase`, and stages the new `c_address` until
     * [`WasmUnlockedSigner::commit_rebind`] is called after durable storage succeeds.
     */
    rebind_factory(vault_json: string, passphrase: string, factory_c_address: string, network_passphrase: string): string;
    /**
     * Signs an HTTP administrative proof under `turq:admin-proof:v1` (`turq-admin:v1`).
     */
    sign_admin_proof(timestamp_unix_secs: bigint, http_method: string, canonical_path_and_query: string, raw_body_utf8: string, nonce: string): string;
    /**
     * Signs an off-chain message under `turq:message:v1`, returning hex `signature`.
     */
    sign_offchain_message(domain: string, timestamp_unix_secs: bigint, message_utf8: string): string;
    /**
     * Signs a 32-byte Soroban `signature_payload` hex under `turq:soroban-auth:v1`, returning hex `signature`.
     */
    sign_soroban_auth(signature_payload_hex: string): string;
    /**
     * Returns the 32-byte ML-DSA-65 seed once after [`WasmUnlockedSigner::unlock`] and
     * immediately drops and zeroizes the internal copy inside WASM memory.
     */
    take_seed(): Uint8Array;
    /**
     * Decrypts the encrypted vault once and constructs a cached signer handle in WASM memory.
     */
    static unlock(vault_json: string, passphrase: string): WasmUnlockedSigner;
}

/**
 * Returns the crate version compiled into the WASM bundle.
 */
export function turq_crypto_version(): string;

/**
 * Computes the canonical 32-byte off-chain message digest (`Turq Signed Message`) as hex.
 */
export function wasm_compute_offchain_digest(domain: string, c_address: string, timestamp_unix_secs: bigint, message_utf8: string): string;

/**
 * Generates a fresh 24-word BIP-39 wallet, derives ML-DSA-65 + `C...`, and encrypts the vault.
 */
export function wasm_create_wallet(passphrase: string, factory_c_address: string, network_passphrase: string): string;

/**
 * Derives the deterministic ML-DSA-65 public identity and `C...` Smart Account address from 24 words.
 */
export function wasm_derive_public_identity(mnemonic_phrase: string, factory_c_address: string, network_passphrase: string): string;

/**
 * Decrypts the encrypted vault and reveals the 24-word backup phrase after passphrase verification.
 */
export function wasm_export_mnemonic(vault_json: string, passphrase: string): string;

/**
 * Generates a fresh 24-word BIP-39 mnemonic phrase in browser WASM.
 */
export function wasm_generate_mnemonic(): string;

/**
 * Imports an existing 24-word BIP-39 phrase, derives deterministic ML-DSA-65 + `C...`, and encrypts the vault.
 */
export function wasm_import_wallet(mnemonic_phrase: string, passphrase: string, factory_c_address: string, network_passphrase: string): string;

/**
 * Verifies an off-chain message signature in the browser.
 */
export function wasm_verify_offchain_message(public_key_hex: string, domain: string, c_address: string, timestamp_unix_secs: bigint, message_utf8: string, signature_hex: string): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmimportedvault_free: (a: number, b: number) => void;
    readonly __wbg_wasmunlockedsigner_free: (a: number, b: number) => void;
    readonly turq_crypto_version: (a: number) => void;
    readonly wasm_compute_offchain_digest: (a: number, b: number, c: number, d: number, e: number, f: bigint, g: number, h: number) => void;
    readonly wasm_create_wallet: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly wasm_derive_public_identity: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly wasm_export_mnemonic: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly wasm_generate_mnemonic: (a: number) => void;
    readonly wasm_import_wallet: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly wasm_verify_offchain_message: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint, i: number, j: number, k: number, l: number) => void;
    readonly wasmimportedvault_metadata_json: (a: number, b: number) => void;
    readonly wasmimportedvault_take_signer: (a: number, b: number) => void;
    readonly wasmunlockedsigner_abort_rebind: (a: number) => void;
    readonly wasmunlockedsigner_clear_seed: (a: number) => void;
    readonly wasmunlockedsigner_commit_rebind: (a: number, b: number) => void;
    readonly wasmunlockedsigner_from_seed: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly wasmunlockedsigner_import_and_unlock: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly wasmunlockedsigner_lock: (a: number) => void;
    readonly wasmunlockedsigner_public_identity_json: (a: number, b: number) => void;
    readonly wasmunlockedsigner_rebind_factory: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly wasmunlockedsigner_sign_admin_proof: (a: number, b: number, c: bigint, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly wasmunlockedsigner_sign_offchain_message: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number) => void;
    readonly wasmunlockedsigner_sign_soroban_auth: (a: number, b: number, c: number, d: number) => void;
    readonly wasmunlockedsigner_take_seed: (a: number, b: number) => void;
    readonly wasmunlockedsigner_unlock: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly __wbindgen_export: (a: number) => void;
    readonly __wbindgen_export2: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number, b: number) => number;
    readonly __wbindgen_export5: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
