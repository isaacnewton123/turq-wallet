"use client";

import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerMethod,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from "@/lib/crypto/worker-protocol";
import type { PublicWalletIdentity } from "@/lib/types";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CryptoWorkerClient {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingCall>();
  private lockListeners = new Set<(snap: VaultStatusSnapshot) => void>();
  private seq = 0;

  private ensureWorker(): Worker {
    if (typeof window === "undefined") {
      throw new Error("Crypto Web Worker is only available in browser sessions");
    }
    if (!this.worker) {
      this.worker = new Worker(new URL("./crypto.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const msg = event.data;
        if (msg.id === "__event_locked__" && msg.ok) {
          for (const listener of this.lockListeners) {
            listener(msg.result as VaultStatusSnapshot);
          }
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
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

  private call<T>(payload: WorkerMethod): Promise<T> {
    const worker = this.ensureWorker();
    const id = `rpc_${++this.seq}_${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
      });
      const msg: WorkerRequestMessage = { ...payload, id };
      worker.postMessage(msg);
    });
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

  verifyOffchainMessage(params: {
    publicKeyHex: string;
    domain: string;
    cAddress: string;
    timestamp: number;
    message: string;
    signatureHex: string;
  }): Promise<boolean> {
    return this.call({ type: "VERIFY_OFFCHAIN_MESSAGE", ...params });
  }

  signAdminProof(
    method: string,
    pathAndQuery: string,
    rawBody = "",
  ): Promise<AdminProofResult> {
    return this.call({ type: "SIGN_ADMIN_PROOF", method, pathAndQuery, rawBody });
  }
}

export const cryptoWorker = new CryptoWorkerClient();
