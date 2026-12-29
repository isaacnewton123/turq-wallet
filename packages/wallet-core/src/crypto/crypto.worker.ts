import initWasm, {
  turq_crypto_version,
  wasm_compute_offchain_digest,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_import_wallet,
  wasm_sign_admin_proof,
  wasm_sign_offchain_message,
  wasm_sign_soroban_auth,
  wasm_unlock_vault,
  wasm_verify_offchain_message,
} from "../../wasm/turq_crypto";
import {
  deleteStoredVault,
  readStoredVault,
  type StoredVaultRecord,
  writeStoredVault,
} from "./vault-db";
import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from "./worker-protocol";
import type { PublicWalletIdentity } from "../types";

interface UnlockedSession {
  record: StoredVaultRecord;
  passphrase: string;
  identity: PublicWalletIdentity;
}

export interface CryptoWorkerOptions {
  /**
   * When provided, automatically initializes WASM on the first worker message
   * (used by web wallet). When omitted, the worker requires an explicit
   * `INIT_WASM` message carrying `wasmBytes` (used by browser extension).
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

export function createCryptoWorkerHandler(options: CryptoWorkerOptions = {}) {
  const lockedError =
    options.messages?.lockedError ?? "Vault is locked. Unlock with your passphrase first.";
  const noVaultError =
    options.messages?.noVaultError ?? "No encrypted wallet found in IndexedDB";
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
    wasmReadyPromise = initWasm({ module_or_path: wasmBytes }).then(() => undefined);
    return wasmReadyPromise;
  }

  function ensureWasmReady(): Promise<void> {
    if (wasmReadyPromise) {
      return wasmReadyPromise;
    }
    if (options.autoInitWasm) {
      wasmReadyPromise = options.autoInitWasm();
      return wasmReadyPromise;
    }
    throw new Error("Crypto WASM module not initialized");
  }

  function clearAutoLockTimer() {
    if (autoLockTimer !== null) {
      clearTimeout(autoLockTimer);
      autoLockTimer = null;
    }
  }

  function lockMemorySession(notify = false) {
    clearAutoLockTimer();
    if (unlockedSession) {
      unlockedSession.passphrase = "";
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

  async function buildStatusSnapshot(): Promise<VaultStatusSnapshot> {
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
    const stored = await readStoredVault();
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

  return async function handleRequest(msg: WorkerRequestMessage): Promise<unknown> {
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

      case "PREVIEW_IDENTITY": {
        const json = wasm_derive_public_identity(
          msg.mnemonicPhrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        return JSON.parse(json) as PublicWalletIdentity;
      }

      case "CREATE_OR_IMPORT_VAULT": {
        const createdJson = wasm_import_wallet(
          msg.mnemonicPhrase,
          msg.passphrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        const parsed = JSON.parse(createdJson) as {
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
        unlockedSession = { record, passphrase: msg.passphrase, identity };
        resetAutoLockTimer();
        return buildStatusSnapshot();
      }

      case "REBIND_FACTORY": {
        const session = requireUnlocked();
        const mnemonicPhrase = wasm_export_mnemonic(
          session.record.vaultJson,
          session.passphrase,
        );
        const createdJson = wasm_import_wallet(
          mnemonicPhrase,
          session.passphrase,
          msg.factoryCAddress,
          msg.networkPassphrase,
        );
        const parsed = JSON.parse(createdJson) as {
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
        const identity: PublicWalletIdentity = {
          c_address: record.cAddress,
          public_key_hex: record.publicKeyHex,
          public_key_sha256_hex: record.publicKeySha256Hex,
          deploy_salt_hex: record.deploySaltHex,
          factory_contract_id: record.factoryContractId,
        };
        unlockedSession = { record, passphrase: session.passphrase, identity };
        resetAutoLockTimer();
        return buildStatusSnapshot();
      }

      case "UNLOCK_VAULT": {
        const stored = await readStoredVault();
        if (!stored) {
          throw new Error(noVaultError);
        }
        const unlockedJson = wasm_unlock_vault(stored.vaultJson, msg.passphrase);
        const parsed = JSON.parse(unlockedJson) as PublicWalletIdentity;
        const identity: PublicWalletIdentity = {
          ...parsed,
          factory_contract_id: stored.factoryContractId,
        };
        unlockedSession = { record: stored, passphrase: msg.passphrase, identity };
        resetAutoLockTimer();
        return buildStatusSnapshot();
      }

      case "HYDRATE_SESSION": {
        const stored = await readStoredVault();
        if (!stored) {
          unlockedSession = null;
          return buildStatusSnapshot();
        }
        try {
          const unlockedJson = wasm_unlock_vault(stored.vaultJson, msg.passphrase);
          const parsed = JSON.parse(unlockedJson) as PublicWalletIdentity;
          const identity: PublicWalletIdentity = {
            ...parsed,
            factory_contract_id: stored.factoryContractId,
          };
          autoLockMinutes = Math.max(0, Math.min(240, Math.trunc(msg.autoLockMinutes)));
          unlockedSession = { record: stored, passphrase: msg.passphrase, identity };
          resetAutoLockTimer();
        } catch {
          unlockedSession = null;
        }
        return buildStatusSnapshot();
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
        return wasm_sign_soroban_auth(
          session.record.vaultJson,
          session.passphrase,
          msg.signaturePayloadHex,
        );
      }

      case "SIGN_OFFCHAIN_MESSAGE": {
        const session = requireUnlocked();
        const ts = msg.timestamp ?? Math.floor(Date.now() / 1000);
        const tsBig = BigInt(ts);
        const signatureHex = wasm_sign_offchain_message(
          session.record.vaultJson,
          session.passphrase,
          msg.domain,
          tsBig,
          msg.message,
        );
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

      case "VERIFY_OFFCHAIN_MESSAGE":
        return wasm_verify_offchain_message(
          msg.publicKeyHex,
          msg.domain,
          msg.cAddress,
          BigInt(msg.timestamp),
          msg.message,
          msg.signatureHex,
        );

      case "SIGN_ADMIN_PROOF": {
        const session = requireUnlocked();
        const ts = Math.floor(Date.now() / 1000);
        const nonce = randomAdminNonceHex();
        const signatureHex = wasm_sign_admin_proof(
          session.record.vaultJson,
          session.passphrase,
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
  };
}

export function startCryptoWorker(options: CryptoWorkerOptions = {}): void {
  const handleRequest = createCryptoWorkerHandler(options);
  self.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
    const req = event.data;
    void handleRequest(req)
      .then((result) => {
        const res: WorkerResponseMessage = { id: req.id, ok: true, result };
        self.postMessage(res);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const res: WorkerResponseMessage = { id: req.id, ok: false, error: message };
        self.postMessage(res);
      });
  };
}
