import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerMethod,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from "@/lib/crypto/worker-protocol";
import { mirrorPublicIdentity } from "@/lib/crypto/vault-db";
import {
  clearBackgroundSession,
  clearOnboardingDraft,
  getBackgroundSession,
  setBackgroundAutoLockMinutes,
  setBackgroundUnlockedSession,
  touchBackgroundSession,
} from "@/lib/extension-bridge";
import type { PublicWalletIdentity } from "@/lib/types";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CryptoWorkerClient {
  private worker: Worker | null = null;
  private initPromise: Promise<void> | null = null;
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
          void clearBackgroundSession();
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

  private rawCall<T>(payload: WorkerMethod): Promise<T> {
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

  private async ensureInitialized(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = (async () => {
      const wasmUrl = browser.runtime.getURL("/wasm/turq_crypto_bg.wasm");
      const resp = await fetch(wasmUrl);
      if (!resp.ok) {
        throw new Error(`Failed loading crypto WASM module (HTTP ${resp.status})`);
      }
      const wasmBytes = await resp.arrayBuffer();
      const worker = this.ensureWorker();
      const id = `init_${++this.seq}_${Date.now()}`;
      await new Promise<void>((resolve, reject) => {
        this.pending.set(id, {
          resolve: () => resolve(),
          reject,
        });
        const msg: WorkerRequestMessage = { id, type: "INIT_WASM", wasmBytes };
        worker.postMessage(msg, [wasmBytes]);
      });
    })().catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  private async call<T>(payload: WorkerMethod): Promise<T> {
    await this.ensureInitialized();
    return this.rawCall<T>(payload);
  }

  onAutoLock(listener: (snap: VaultStatusSnapshot) => void): () => void {
    this.lockListeners.add(listener);
    return () => {
      this.lockListeners.delete(listener);
    };
  }

  async getStatus(): Promise<VaultStatusSnapshot> {
    await this.ensureInitialized();
    const localSnap = await this.rawCall<VaultStatusSnapshot>({ type: "GET_STATUS" });
    if (localSnap.status === "unlocked") {
      await mirrorPublicIdentity(localSnap.identity);
      return localSnap;
    }
    const bg = await getBackgroundSession();
    if (bg.unlocked && bg.passphrase && localSnap.status === "locked") {
      const hydrated = await this.rawCall<VaultStatusSnapshot>({
        type: "HYDRATE_SESSION",
        passphrase: bg.passphrase,
        autoLockMinutes: bg.autoLockMinutes,
      });
      await mirrorPublicIdentity(hydrated.identity);
      return hydrated;
    }
    await mirrorPublicIdentity(localSnap.identity);
    return {
      ...localSnap,
      autoLockMinutes: bg.autoLockMinutes,
    };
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

  async createOrImportVault(params: {
    mnemonicPhrase: string;
    passphrase: string;
    factoryCAddress: string;
    networkPassphrase: string;
  }): Promise<VaultStatusSnapshot> {
    const snap = await this.call<VaultStatusSnapshot>({
      type: "CREATE_OR_IMPORT_VAULT",
      ...params,
    });
    await Promise.all([
      mirrorPublicIdentity(snap.identity),
      setBackgroundUnlockedSession(params.passphrase, snap.autoLockMinutes),
      clearOnboardingDraft(),
    ]);
    return snap;
  }

  async rebindFactory(
    factoryCAddress: string,
    networkPassphrase: string,
  ): Promise<VaultStatusSnapshot> {
    const snap = await this.call<VaultStatusSnapshot>({
      type: "REBIND_FACTORY",
      factoryCAddress,
      networkPassphrase,
    });
    await mirrorPublicIdentity(snap.identity);
    void touchBackgroundSession();
    return snap;
  }

  async unlockVault(passphrase: string): Promise<VaultStatusSnapshot> {
    const bg = await getBackgroundSession();
    const snap = await this.call<VaultStatusSnapshot>({ type: "UNLOCK_VAULT", passphrase });
    await this.rawCall({ type: "SET_AUTO_LOCK_MINUTES", minutes: bg.autoLockMinutes });
    await Promise.all([
      mirrorPublicIdentity(snap.identity),
      setBackgroundUnlockedSession(passphrase, bg.autoLockMinutes),
    ]);
    return { ...snap, autoLockMinutes: bg.autoLockMinutes };
  }

  async lockVault(): Promise<VaultStatusSnapshot> {
    const snap = await this.call<VaultStatusSnapshot>({ type: "LOCK_VAULT" });
    await clearBackgroundSession();
    return snap;
  }

  async wipeVault(): Promise<VaultStatusSnapshot> {
    const snap = await this.call<VaultStatusSnapshot>({ type: "WIPE_VAULT" });
    await Promise.all([
      mirrorPublicIdentity(null),
      clearBackgroundSession(),
      clearOnboardingDraft(),
    ]);
    return snap;
  }

  async setAutoLockMinutes(minutes: number): Promise<VaultStatusSnapshot> {
    const snap = await this.call<VaultStatusSnapshot>({
      type: "SET_AUTO_LOCK_MINUTES",
      minutes,
    });
    await setBackgroundAutoLockMinutes(snap.autoLockMinutes);
    return snap;
  }

  exportMnemonic(passphrase: string): Promise<string> {
    void touchBackgroundSession();
    return this.call({ type: "EXPORT_MNEMONIC", passphrase });
  }

  signSorobanAuth(signaturePayloadHex: string): Promise<string> {
    void touchBackgroundSession();
    return this.call({ type: "SIGN_SOROBAN_AUTH", signaturePayloadHex });
  }

  signOffchainMessage(
    domain: string,
    message: string,
    timestamp?: number,
  ): Promise<SignedOffchainMessageResult> {
    void touchBackgroundSession();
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
    void touchBackgroundSession();
    return this.call({ type: "SIGN_ADMIN_PROOF", method, pathAndQuery, rawBody });
  }
}

export const cryptoWorker = new CryptoWorkerClient();
