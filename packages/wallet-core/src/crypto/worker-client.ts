import {
  WalletCryptoError,
  isWalletCryptoErrorCode,
  type AdminProofResult,
  type SignedOffchainMessageResult,
  type VaultStatusSnapshot,
  type WorkerMethod,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
} from "./worker-protocol";
import type { PublicWalletIdentity } from "../types";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export interface CryptoWorkerClientOptions {
  createWorker: () => Worker;
  onAutoLockEvent?: (snap: VaultStatusSnapshot) => void;
}

export class CryptoWorkerClient {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingCall>();
  private lockListeners = new Set<(snap: VaultStatusSnapshot) => void>();
  private seq = 0;
  private readonly createWorkerFn: () => Worker;
  private readonly onAutoLockEvent?: (snap: VaultStatusSnapshot) => void;

  constructor(options: CryptoWorkerClientOptions) {
    this.createWorkerFn = options.createWorker;
    this.onAutoLockEvent = options.onAutoLockEvent;
  }

  protected ensureWorker(): Worker {
    if (typeof window === "undefined") {
      throw new Error("Crypto Web Worker is only available in browser sessions");
    }
    if (!this.worker) {
      this.worker = this.createWorkerFn();
      this.worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const msg = event.data;
        if (msg.id === "__event_locked__" && msg.ok) {
          const snap = msg.result as VaultStatusSnapshot;
          this.onAutoLockEvent?.(snap);
          for (const listener of this.lockListeners) {
            listener(snap);
          }
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else if (msg.errorCode && isWalletCryptoErrorCode(msg.errorCode)) {
          entry.reject(new WalletCryptoError(msg.errorCode, msg.error));
        } else {
          entry.reject(new Error(msg.error));
        }
      };
      this.worker.onerror = (err) => {
        const message = err.message || "Crypto Web Worker crashed";
        for (const [, entry] of this.pending) {
          entry.reject(new Error(message));
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  protected rawCall<T>(payload: WorkerMethod, transfer?: Transferable[]): Promise<T> {
    const worker = this.ensureWorker();
    const prefix = payload.type === "INIT_WASM" ? "init" : "rpc";
    const id = `${prefix}_${++this.seq}_${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
      });
      const msg: WorkerRequestMessage = { ...payload, id };
      if (transfer && transfer.length > 0) {
        worker.postMessage(msg, transfer);
      } else {
        worker.postMessage(msg);
      }
    });
  }

  protected call<T>(payload: WorkerMethod): Promise<T> {
    return this.rawCall<T>(payload);
  }

  onAutoLock(listener: (snap: VaultStatusSnapshot) => void): () => void {
    this.lockListeners.add(listener);
    return () => {
      this.lockListeners.delete(listener);
    };
  }

  getStatus(): Promise<VaultStatusSnapshot> {
    return this.call({ type: "GET_STATUS" });
  }

  generateMnemonic(): Promise<string> {
    return this.call({ type: "GENERATE_MNEMONIC" });
  }

  validateMnemonic(mnemonicPhrase: string): Promise<boolean> {
    return this.call({ type: "VALIDATE_MNEMONIC", mnemonicPhrase });
  }

  previewIdentity(
    mnemonicPhrase: string,
    factoryCAddress: string,
    networkPassphrase: string,
  ): Promise<PublicWalletIdentity> {
    return this.call({
      type: "PREVIEW_IDENTITY",
      mnemonicPhrase,
      factoryCAddress,
      networkPassphrase,
    });
  }

  createOrImportVault(params: {
    mnemonicPhrase: string;
    passphrase: string;
    factoryCAddress: string;
    networkPassphrase: string;
  }): Promise<VaultStatusSnapshot> {
    return this.call({ type: "CREATE_OR_IMPORT_VAULT", ...params });
  }

  rekeyVault(mnemonicPhrase: string, passphrase?: string): Promise<VaultStatusSnapshot> {
    return this.call({ type: "REKEY_VAULT", mnemonicPhrase, passphrase });
  }

  rebindFactory(factoryCAddress: string, networkPassphrase: string): Promise<VaultStatusSnapshot> {
    return this.call({ type: "REBIND_FACTORY", factoryCAddress, networkPassphrase });
  }

  unlockVault(passphrase: string): Promise<VaultStatusSnapshot> {
    return this.call({ type: "UNLOCK_VAULT", passphrase });
  }

  lockVault(): Promise<VaultStatusSnapshot> {
    return this.call({ type: "LOCK_VAULT" });
  }

  wipeVault(): Promise<VaultStatusSnapshot> {
    return this.call({ type: "WIPE_VAULT" });
  }

  setAutoLockMinutes(minutes: number): Promise<VaultStatusSnapshot> {
    return this.call({ type: "SET_AUTO_LOCK_MINUTES", minutes });
  }

  exportMnemonic(passphrase: string): Promise<string> {
    return this.call({ type: "EXPORT_MNEMONIC", passphrase });
  }

  signSorobanAuth(signaturePayloadHex: string): Promise<string> {
    return this.call({ type: "SIGN_SOROBAN_AUTH", signaturePayloadHex });
  }

  signOffchainMessage(
    domain: string,
    message: string,
    timestamp?: number,
  ): Promise<SignedOffchainMessageResult> {
    return this.call({ type: "SIGN_OFFCHAIN_MESSAGE", domain, message, timestamp });
  }

  signAdminProof(method: string, pathAndQuery: string, rawBody = ""): Promise<AdminProofResult> {
    return this.call({ type: "SIGN_ADMIN_PROOF", method, pathAndQuery, rawBody });
  }
}
