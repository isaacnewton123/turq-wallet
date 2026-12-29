import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerMethod,
} from "@turq/wallet-core";
import { CryptoWorkerClient } from "@turq/wallet-core/crypto/worker-client";
import { mirrorPublicIdentity } from "@/lib/crypto/identity-mirror";
import {
  clearBackgroundSession,
  clearOnboardingDraft,
  getBackgroundSession,
  setBackgroundAutoLockMinutes,
  setBackgroundUnlockedSession,
  touchBackgroundSession,
} from "@/lib/extension-bridge";

class ExtensionCryptoWorkerClient extends CryptoWorkerClient {
  private initPromise: Promise<void> | null = null;

  constructor() {
    super({
      createWorker: () =>
        new Worker(new URL("./crypto.worker.ts", import.meta.url), {
          type: "module",
        }),
      onAutoLockEvent: () => {
        void clearBackgroundSession();
      },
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
      await this.rawCall<void>({ type: "INIT_WASM", wasmBytes }, [wasmBytes]);
    })().catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  protected override async call<T>(payload: WorkerMethod): Promise<T> {
    await this.ensureInitialized();
    return this.rawCall<T>(payload);
  }

  override async getStatus(): Promise<VaultStatusSnapshot> {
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

  override async createOrImportVault(params: {
    mnemonicPhrase: string;
    passphrase: string;
    factoryCAddress: string;
    networkPassphrase: string;
  }): Promise<VaultStatusSnapshot> {
    const snap = await super.createOrImportVault(params);
    await Promise.all([
      mirrorPublicIdentity(snap.identity),
      setBackgroundUnlockedSession(params.passphrase, snap.autoLockMinutes),
      clearOnboardingDraft(),
    ]);
    return snap;
  }

  override async rebindFactory(
    factoryCAddress: string,
    networkPassphrase: string,
  ): Promise<VaultStatusSnapshot> {
    const snap = await super.rebindFactory(factoryCAddress, networkPassphrase);
    await mirrorPublicIdentity(snap.identity);
    void touchBackgroundSession();
    return snap;
  }

  override async unlockVault(passphrase: string): Promise<VaultStatusSnapshot> {
    const bg = await getBackgroundSession();
    const snap = await super.unlockVault(passphrase);
    await this.rawCall({ type: "SET_AUTO_LOCK_MINUTES", minutes: bg.autoLockMinutes });
    await Promise.all([
      mirrorPublicIdentity(snap.identity),
      setBackgroundUnlockedSession(passphrase, bg.autoLockMinutes),
    ]);
    return { ...snap, autoLockMinutes: bg.autoLockMinutes };
  }

  override async lockVault(): Promise<VaultStatusSnapshot> {
    const snap = await super.lockVault();
    await clearBackgroundSession();
    return snap;
  }

  override async wipeVault(): Promise<VaultStatusSnapshot> {
    const snap = await super.wipeVault();
    await Promise.all([
      mirrorPublicIdentity(null),
      clearBackgroundSession(),
      clearOnboardingDraft(),
    ]);
    return snap;
  }

  override async setAutoLockMinutes(minutes: number): Promise<VaultStatusSnapshot> {
    const snap = await super.setAutoLockMinutes(minutes);
    await setBackgroundAutoLockMinutes(snap.autoLockMinutes);
    return snap;
  }

  override exportMnemonic(passphrase: string): Promise<string> {
    void touchBackgroundSession();
    return super.exportMnemonic(passphrase);
  }

  override signSorobanAuth(signaturePayloadHex: string): Promise<string> {
    void touchBackgroundSession();
    return super.signSorobanAuth(signaturePayloadHex);
  }

  override signOffchainMessage(
    domain: string,
    message: string,
    timestamp?: number,
  ): Promise<SignedOffchainMessageResult> {
    void touchBackgroundSession();
    return super.signOffchainMessage(domain, message, timestamp);
  }

  override signAdminProof(
    method: string,
    pathAndQuery: string,
    rawBody = "",
  ): Promise<AdminProofResult> {
    void touchBackgroundSession();
    return super.signAdminProof(method, pathAndQuery, rawBody);
  }
}

export const cryptoWorker = new ExtensionCryptoWorkerClient();
