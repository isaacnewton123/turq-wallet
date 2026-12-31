import initWasm, {
  WasmUnlockedSigner,
  turq_crypto_version,
  wasm_compute_offchain_digest,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_validate_mnemonic,
} from "../../wasm/turq_crypto";
import {
  deleteStoredVault,
  readStoredVault,
  type StoredVaultRecord,
  writeStoredVault,
} from "./vault-db";
import {
  WalletCryptoError,
  parseWasmCryptoError,
  type AdminProofResult,
  type SignedOffchainMessageResult,
  type VaultStatusSnapshot,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
} from "./worker-protocol";
import type { PublicWalletIdentity } from "../types";

interface UnlockedSession {
  record: StoredVaultRecord;
  passphrase: string;
  identity: PublicWalletIdentity;
  signer: WasmUnlockedSigner;
}

export interface CryptoWorkerOptions {
  /**
   * When provided, `startCryptoWorker` prewarms WASM immediately on worker boot
   * (used by web wallet and browser extension), while direct
   * `createCryptoWorkerHandler` callers initialize lazily on the first message.
   * When omitted, the worker requires an explicit `INIT_WASM` message carrying
   * `wasmBytes` (used by Node unit tests).
   */
  autoInitWasm?: () => Promise<void>;
  messages?: {
    lockedError?: string;
    noVaultError?: string;
  };
  postMessage?: (msg: WorkerResponseMessage) => void;
}

function randomAdminNonceHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function createCryptoWorkerRuntime(options: CryptoWorkerOptions = {}) {
  const lockedError =
    options.messages?.lockedError ?? "Vault is locked. Unlock with your passphrase first.";
  const noVaultError = options.messages?.noVaultError ?? "No encrypted wallet found in IndexedDB";
  const emitMessage =
    options.postMessage ?? ((msg: WorkerResponseMessage) => self.postMessage(msg));

  let wasmReadyPromise: Promise<void> | null = null;
  let unlockedSession: UnlockedSession | null = null;
  let autoLockMinutes = 15;
  let autoLockTimer: ReturnType<typeof setTimeout> | null = null;

  function initWasmBytes(wasmBytes?: ArrayBuffer): Promise<void> {
    if (wasmReadyPromise) {
      return wasmReadyPromise;
    }
    if (!wasmBytes) {
      throw new Error("Crypto WASM module was not initialized with bytes");
    }
    wasmReadyPromise = initWasm({ module_or_path: wasmBytes })
      .then(() => undefined)
      .catch((err) => {
        wasmReadyPromise = null;
        throw err;
      });
    return wasmReadyPromise;
  }

  function ensureWasmReady(): Promise<void> {
    if (wasmReadyPromise) {
      return wasmReadyPromise;
    }
    if (options.autoInitWasm) {
      wasmReadyPromise = options.autoInitWasm().catch((err) => {
        wasmReadyPromise = null;
        throw err;
      });
      return wasmReadyPromise;
    }
    throw new Error("Crypto WASM module not initialized");
  }

  function prewarmWasm(): void {
    if (!options.autoInitWasm) {
      return;
    }
    try {
      void ensureWasmReady().catch(() => {
        // Transient boot prewarm failures are swallowed so they do not trigger
        // unhandled rejections in the worker scope; ensureWasmReady resets
        // wasmReadyPromise to null so the next RPC retries cleanly.
      });
    } catch {
      wasmReadyPromise = null;
    }
  }

  function clearAutoLockTimer() {
    if (autoLockTimer !== null) {
      clearTimeout(autoLockTimer);
      autoLockTimer = null;
    }
  }

  function releaseSession(session: UnlockedSession) {
    session.signer.lock();
    session.signer.free();
    session.passphrase = "";
  }

  function replaceUnlockedSession(next: UnlockedSession) {
    if (unlockedSession) {
      releaseSession(unlockedSession);
    }
    unlockedSession = next;
    resetAutoLockTimer();
  }

  function lockMemorySession(notify = false) {
    clearAutoLockTimer();
    if (unlockedSession) {
      releaseSession(unlockedSession);
      unlockedSession = null;
    }
    if (notify) {
      void buildStatusSnapshot().then((snap) => {
        const msg: WorkerResponseMessage = { id: "__event_locked__", ok: true, result: snap };
        emitMessage(msg);
      });
    }
  }

  function resetAutoLockTimer() {
    clearAutoLockTimer();
    if (!unlockedSession || autoLockMinutes <= 0) {
      return;
    }
    autoLockTimer = setTimeout(() => {
      lockMemorySession(true);
    }, autoLockMinutes * 60_000);
  }

  function requireUnlocked(): UnlockedSession {
    if (!unlockedSession) {
      throw new Error(lockedError);
    }
    resetAutoLockTimer();
    return unlockedSession;
  }

  async function buildStatusSnapshot(
    storedOverride?: StoredVaultRecord | null,
  ): Promise<VaultStatusSnapshot> {
    await ensureWasmReady();
    const wasmVersion = turq_crypto_version();
    if (unlockedSession) {
      return {
        status: "unlocked",
        identity: unlockedSession.identity,
        autoLockMinutes,
        wasmVersion,
      };
    }
    const stored = storedOverride !== undefined ? storedOverride : await readStoredVault();
    if (!stored) {
      return {
        status: "no_vault",
        identity: null,
        autoLockMinutes,
        wasmVersion,
      };
    }
    return {
      status: "locked",
      identity: {
        c_address: stored.cAddress,
        public_key_hex: stored.publicKeyHex,
        public_key_sha256_hex: stored.publicKeySha256Hex,
        deploy_salt_hex: stored.deploySaltHex,
        factory_contract_id: stored.factoryContractId,
      },
      autoLockMinutes,
      wasmVersion,
    };
  }

  async function dispatchRequest(msg: WorkerRequestMessage): Promise<unknown> {
    if (msg.type === "INIT_WASM") {
      await initWasmBytes(msg.wasmBytes);
      return { ready: true, version: turq_crypto_version() };
    }

    await ensureWasmReady();

    switch (msg.type) {
      case "GET_STATUS":
        return buildStatusSnapshot();

      case "GENERATE_MNEMONIC":
        return wasm_generate_mnemonic();

      case "VALIDATE_MNEMONIC":
        wasm_validate_mnemonic(msg.mnemonicPhrase);
        return true;

      case "PREVIEW_IDENTITY": {
        const json = wasm_derive_public_identity(
          msg.mnemonicPhrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        return JSON.parse(json) as PublicWalletIdentity;
      }

      case "CREATE_OR_IMPORT_VAULT": {
        const imported = WasmUnlockedSigner.import_and_unlock(
          msg.mnemonicPhrase,
          msg.passphrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        let metadataJson: string;
        let signer: WasmUnlockedSigner;
        try {
          metadataJson = imported.metadata_json();
          signer = imported.take_signer();
        } finally {
          imported.free();
        }

        let signingSeed: Uint8Array | undefined;
        try {
          const parsed = JSON.parse(metadataJson) as {
            public_key_hex: string;
            public_key_sha256_hex: string;
            deploy_salt_hex: string;
            c_address: string;
            vault_json: string;
          };
          const record = await writeStoredVault({
            vaultJson: parsed.vault_json,
            cAddress: parsed.c_address,
            publicKeyHex: parsed.public_key_hex,
            publicKeySha256Hex: parsed.public_key_sha256_hex,
            deploySaltHex: parsed.deploy_salt_hex,
            factoryContractId: msg.factoryCAddress,
            createdAt: new Date().toISOString(),
          });
          const identity: PublicWalletIdentity = {
            c_address: record.cAddress,
            public_key_hex: record.publicKeyHex,
            public_key_sha256_hex: record.publicKeySha256Hex,
            deploy_salt_hex: record.deploySaltHex,
            factory_contract_id: record.factoryContractId,
          };
          if (msg.includeSigningSeed) {
            signingSeed = signer.take_seed();
          } else {
            signer.clear_seed();
          }
          replaceUnlockedSession({ record, passphrase: msg.passphrase, identity, signer });
        } catch (err) {
          signingSeed?.fill(0);
          signer.lock();
          signer.free();
          throw err;
        }
        const snap = await buildStatusSnapshot();
        return signingSeed ? { ...snap, signingSeed } : snap;
      }

      case "REKEY_VAULT": {
        const session = requireUnlocked();
        const effectivePassphrase = msg.passphrase ?? session.passphrase;
        if (!effectivePassphrase) {
          throw new Error("Wallet password is required to re-encrypt the local vault.");
        }
        const rekeyed = WasmUnlockedSigner.import_for_account(
          msg.mnemonicPhrase,
          effectivePassphrase,
          session.identity.c_address,
        );
        let metadataJson: string;
        let signer: WasmUnlockedSigner;
        try {
          metadataJson = rekeyed.metadata_json();
          signer = rekeyed.take_signer();
        } finally {
          rekeyed.free();
        }

        let signingSeed: Uint8Array | undefined;
        try {
          const parsed = JSON.parse(metadataJson) as {
            public_key_hex: string;
            public_key_sha256_hex: string;
            deploy_salt_hex: string;
            c_address: string;
            vault_json: string;
          };
          const record = await writeStoredVault({
            vaultJson: parsed.vault_json,
            cAddress: session.identity.c_address,
            publicKeyHex: parsed.public_key_hex,
            publicKeySha256Hex: parsed.public_key_sha256_hex,
            deploySaltHex: parsed.deploy_salt_hex,
            factoryContractId: session.record.factoryContractId,
            createdAt: session.record.createdAt,
          });
          if (unlockedSession !== session) {
            throw new Error(lockedError);
          }
          const identity: PublicWalletIdentity = {
            c_address: record.cAddress,
            public_key_hex: record.publicKeyHex,
            public_key_sha256_hex: record.publicKeySha256Hex,
            deploy_salt_hex: record.deploySaltHex,
            factory_contract_id: record.factoryContractId,
          };
          if (msg.includeSigningSeed) {
            signingSeed = signer.take_seed();
          } else {
            signer.clear_seed();
          }
          replaceUnlockedSession({
            record,
            passphrase: effectivePassphrase,
            identity,
            signer,
          });
        } catch (err) {
          signingSeed?.fill(0);
          signer.lock();
          signer.free();
          throw err;
        }
        const snap = await buildStatusSnapshot();
        return signingSeed ? { ...snap, signingSeed } : snap;
      }

      case "REBIND_FACTORY": {
        const session = requireUnlocked();
        const reboundJson = session.signer.rebind_factory(
          session.record.vaultJson,
          session.passphrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        try {
          const parsed = JSON.parse(reboundJson) as {
            public_key_hex: string;
            public_key_sha256_hex: string;
            deploy_salt_hex: string;
            c_address: string;
            vault_json: string;
          };
          const record = await writeStoredVault({
            vaultJson: parsed.vault_json,
            cAddress: parsed.c_address,
            publicKeyHex: parsed.public_key_hex,
            publicKeySha256Hex: parsed.public_key_sha256_hex,
            deploySaltHex: parsed.deploy_salt_hex,
            factoryContractId: msg.factoryCAddress,
            createdAt: session.record.createdAt,
          });
          if (unlockedSession !== session) {
            throw new Error(lockedError);
          }
          const identity: PublicWalletIdentity = {
            c_address: record.cAddress,
            public_key_hex: record.publicKeyHex,
            public_key_sha256_hex: record.publicKeySha256Hex,
            deploy_salt_hex: record.deploySaltHex,
            factory_contract_id: record.factoryContractId,
          };
          session.signer.commit_rebind();
          session.record = record;
          session.identity = identity;
          resetAutoLockTimer();
        } catch (err) {
          if (unlockedSession === session) {
            session.signer.abort_rebind();
          }
          throw err;
        }
        return buildStatusSnapshot();
      }

      case "UNLOCK_VAULT": {
        const stored = await readStoredVault();
        if (!stored) {
          throw new Error(noVaultError);
        }
        const signer = WasmUnlockedSigner.unlock(stored.vaultJson, msg.passphrase);
        let parsed: PublicWalletIdentity;
        let signingSeed: Uint8Array | undefined;
        try {
          parsed = JSON.parse(signer.public_identity_json()) as PublicWalletIdentity;
          if (msg.includeSigningSeed) {
            signingSeed = signer.take_seed();
          } else {
            signer.clear_seed();
          }
        } catch (err) {
          signingSeed?.fill(0);
          signer.lock();
          signer.free();
          throw err;
        }
        const identity: PublicWalletIdentity = {
          ...parsed,
          factory_contract_id: stored.factoryContractId,
        };
        replaceUnlockedSession({ record: stored, passphrase: msg.passphrase, identity, signer });
        const snap = await buildStatusSnapshot();
        return signingSeed ? { ...snap, signingSeed } : snap;
      }

      case "HYDRATE_SESSION": {
        try {
          if (msg.skipIfUnlocked && unlockedSession) {
            autoLockMinutes = Math.max(0, Math.min(240, Math.trunc(msg.autoLockMinutes)));
            resetAutoLockTimer();
            return buildStatusSnapshot();
          }
          const stored = await readStoredVault();
          if (!stored) {
            lockMemorySession(false);
            return buildStatusSnapshot(null);
          }
          let signer: WasmUnlockedSigner | null = null;
          try {
            if (msg.signingSeed) {
              if (msg.publicKeyHex && msg.publicKeyHex !== stored.publicKeyHex) {
                throw new Error("Session public key does not match stored vault");
              }
              signer = WasmUnlockedSigner.from_seed(stored.vaultJson, msg.signingSeed);
            } else {
              signer = WasmUnlockedSigner.unlock(stored.vaultJson, msg.passphrase);
              signer.clear_seed();
            }
            const parsed = JSON.parse(signer.public_identity_json()) as PublicWalletIdentity;
            if (parsed.public_key_hex !== stored.publicKeyHex) {
              throw new Error("Derived public key does not match stored vault");
            }
            const identity: PublicWalletIdentity = {
              ...parsed,
              factory_contract_id: stored.factoryContractId,
            };
            autoLockMinutes = Math.max(0, Math.min(240, Math.trunc(msg.autoLockMinutes)));
            replaceUnlockedSession({
              record: stored,
              passphrase: msg.passphrase,
              identity,
              signer,
            });
            return buildStatusSnapshot();
          } catch {
            if (signer) {
              signer.lock();
              signer.free();
            }
            lockMemorySession(false);
            return buildStatusSnapshot(stored);
          }
        } finally {
          msg.signingSeed?.fill(0);
        }
      }

      case "LOCK_VAULT": {
        lockMemorySession(false);
        return buildStatusSnapshot();
      }

      case "WIPE_VAULT": {
        lockMemorySession(false);
        await deleteStoredVault();
        return buildStatusSnapshot();
      }

      case "SET_AUTO_LOCK_MINUTES": {
        autoLockMinutes = Math.max(0, Math.min(240, Math.trunc(msg.minutes)));
        resetAutoLockTimer();
        return buildStatusSnapshot();
      }

      case "EXPORT_MNEMONIC": {
        const session = requireUnlocked();
        return wasm_export_mnemonic(session.record.vaultJson, msg.passphrase);
      }

      case "SIGN_SOROBAN_AUTH": {
        const session = requireUnlocked();
        return session.signer.sign_soroban_auth(msg.signaturePayloadHex);
      }

      case "SIGN_OFFCHAIN_MESSAGE": {
        const session = requireUnlocked();
        const ts = msg.timestamp ?? Math.floor(Date.now() / 1000);
        const tsBig = BigInt(ts);
        const signatureHex = session.signer.sign_offchain_message(msg.domain, tsBig, msg.message);
        const digestHex = wasm_compute_offchain_digest(
          msg.domain,
          session.identity.c_address,
          tsBig,
          msg.message,
        );
        const out: SignedOffchainMessageResult = {
          signatureHex,
          digestHex,
          timestamp: ts,
          cAddress: session.identity.c_address,
          publicKeyHex: session.identity.public_key_hex,
          context: "turq:message:v1",
          domain: msg.domain,
          message: msg.message,
        };
        return out;
      }

      case "SIGN_ADMIN_PROOF": {
        const session = requireUnlocked();
        const ts = Math.floor(Date.now() / 1000);
        const nonce = randomAdminNonceHex();
        const signatureHex = session.signer.sign_admin_proof(
          BigInt(ts),
          msg.method.toUpperCase(),
          msg.pathAndQuery,
          msg.rawBody,
          nonce,
        );
        const out: AdminProofResult = {
          address: session.identity.c_address,
          timestamp: ts,
          nonce,
          signatureHex,
        };
        return out;
      }
    }
  }

  async function handleRequest(msg: WorkerRequestMessage): Promise<unknown> {
    try {
      return await dispatchRequest(msg);
    } catch (err: unknown) {
      const parsed = parseWasmCryptoError(err);
      if (parsed.code) {
        throw new WalletCryptoError(parsed.code, parsed.message);
      }
      throw err;
    }
  }

  return { handleRequest, prewarmWasm };
}

export function createCryptoWorkerHandler(options: CryptoWorkerOptions = {}) {
  return createCryptoWorkerRuntime(options).handleRequest;
}

export function startCryptoWorker(options: CryptoWorkerOptions = {}): void {
  const { handleRequest, prewarmWasm } = createCryptoWorkerRuntime(options);
  self.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
    const req = event.data;
    void handleRequest(req)
      .then((result) => {
        const res: WorkerResponseMessage = { id: req.id, ok: true, result };
        if (
          result &&
          typeof result === "object" &&
          "signingSeed" in result &&
          result.signingSeed instanceof Uint8Array &&
          result.signingSeed.buffer instanceof ArrayBuffer
        ) {
          const workerPostMessage = self.postMessage as unknown as (
            message: WorkerResponseMessage,
            transfer?: Transferable[],
          ) => void;
          workerPostMessage(res, [result.signingSeed.buffer]);
        } else {
          self.postMessage(res);
        }
      })
      .catch((err: unknown) => {
        const parsed = parseWasmCryptoError(err);
        const res: WorkerResponseMessage = {
          id: req.id,
          ok: false,
          error: parsed.message,
          ...(parsed.code ? { errorCode: parsed.code } : {}),
        };
        self.postMessage(res);
      });
  };
  prewarmWasm();
}
