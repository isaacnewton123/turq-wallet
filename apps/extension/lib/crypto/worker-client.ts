import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  VaultStatusWithSeed,
} from "@turq/wallet-core/crypto/worker-protocol";
import { createTrustedWorkerFromFactory } from "@turq/wallet-core/crypto/trusted-worker";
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

export class ExtensionCryptoWorkerClient extends CryptoWorkerClient {
  constructor() {
    super({
      createWorker: () =>
        createTrustedWorkerFromFactory(
          () =>
            new Worker(new URL("./crypto.worker.ts", import.meta.url), {
              type: "module",
            }),
        ),
      onAutoLockEvent: () => {
        void clearBackgroundSession();
      },
    });
  }

  override async getStatus(): Promise<VaultStatusSnapshot> {
    this.ensureWorker();
    const bg = await getBackgroundSession();
    if (bg.unlocked && (bg.signingSeed || bg.passphrase)) {
      const seed = bg.signingSeed;
      try {
        const hydrated = await this.rawCall<VaultStatusSnapshot>(
          {
            type: "HYDRATE_SESSION",
            passphrase: bg.passphrase ?? "",
            autoLockMinutes: bg.autoLockMinutes,
            signingSeed: seed ?? undefined,
            publicKeyHex: bg.publicKeyHex ?? undefined,
            skipIfUnlocked: true,
          },
          seed ? [seed.buffer] : undefined,
        );
        if (hydrated.status !== "unlocked") {
          await clearBackgroundSession();
        }
        await mirrorPublicIdentity(hydrated.identity);
        return hydrated;
      } finally {
        if (seed && seed.byteLength > 0) {
          seed.fill(0);
        }
      }
    }
    const localSnap = await this.rawCall<VaultStatusSnapshot>({ type: "GET_STATUS" });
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
    const res = await this.call<VaultStatusWithSeed>({
      type: "CREATE_OR_IMPORT_VAULT",
      ...params,
      includeSigningSeed: true,
    });
    const { signingSeed, ...snap } = res;
    try {
      const seedMeta =
        signingSeed && snap.identity?.public_key_hex
          ? { signingSeed, publicKeyHex: snap.identity.public_key_hex }
          : undefined;
      await Promise.all([
        mirrorPublicIdentity(snap.identity),
        setBackgroundUnlockedSession(params.passphrase, snap.autoLockMinutes, seedMeta),
        clearOnboardingDraft(),
      ]);
    } finally {
      signingSeed?.fill(0);
    }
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

  override async rekeyVault(
    mnemonicPhrase: string,
    passphrase?: string,
  ): Promise<VaultStatusSnapshot> {
    const bg = await getBackgroundSession();
    bg.signingSeed?.fill(0);
    const effectivePassphrase = passphrase ?? bg.passphrase ?? undefined;
    const res = await this.call<VaultStatusWithSeed>({
      type: "REKEY_VAULT",
      mnemonicPhrase,
      passphrase: effectivePassphrase,
      includeSigningSeed: true,
    });
    const { signingSeed, ...snap } = res;
    try {
      const seedMeta =
        signingSeed && snap.identity?.public_key_hex
          ? { signingSeed, publicKeyHex: snap.identity.public_key_hex }
          : undefined;
      await Promise.all([
        mirrorPublicIdentity(snap.identity),
        setBackgroundUnlockedSession(effectivePassphrase ?? "", snap.autoLockMinutes, seedMeta),
      ]);
    } finally {
      signingSeed?.fill(0);
    }
    return snap;
  }

  override async unlockVault(passphrase: string): Promise<VaultStatusSnapshot> {
    const unlockPromise = this.call<VaultStatusWithSeed>({
      type: "UNLOCK_VAULT",
      passphrase,
      includeSigningSeed: true,
    });
    const bgPromise = getBackgroundSession();
    const [bgResult, unlockResult] = await Promise.allSettled([bgPromise, unlockPromise]);

    if (bgResult.status === "fulfilled") {
      bgResult.value.signingSeed?.fill(0);
    }

    if (unlockResult.status === "rejected") {
      throw unlockResult.reason;
    }

    const { signingSeed, ...snap } = unlockResult.value;
    try {
      if (bgResult.status === "rejected") {
        throw bgResult.reason;
      }
      const bg = bgResult.value;
      await this.rawCall({ type: "SET_AUTO_LOCK_MINUTES", minutes: bg.autoLockMinutes });
      const seedMeta =
        signingSeed && snap.identity?.public_key_hex
          ? { signingSeed, publicKeyHex: snap.identity.public_key_hex }
          : undefined;
      await Promise.all([
        mirrorPublicIdentity(snap.identity),
        setBackgroundUnlockedSession(passphrase, bg.autoLockMinutes, seedMeta),
      ]);
      return { ...snap, autoLockMinutes: bg.autoLockMinutes };
    } finally {
      signingSeed?.fill(0);
    }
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
