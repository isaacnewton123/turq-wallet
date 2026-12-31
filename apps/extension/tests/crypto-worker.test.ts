import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredVaultRecord } from "@turq/wallet-core/crypto/vault-db";
import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  VaultStatusWithSeed,
  WorkerResponseMessage,
} from "@turq/wallet-core/crypto/worker-protocol";
import { readStoredVault, writeStoredVault } from "@turq/wallet-core/crypto/vault-db";
import { deriveBootstrapFactoryId, STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core";

let storedVault: StoredVaultRecord | null = null;
const postedMessages: WorkerResponseMessage[] = [];

vi.mock("@turq/wallet-core/crypto/vault-db", () => ({
  readStoredVault: vi.fn(async () => storedVault),
  writeStoredVault: vi.fn(async (record: StoredVaultRecord) => {
    storedVault = record;
    return record;
  }),
  deleteStoredVault: vi.fn(async () => {
    storedVault = null;
  }),
}));

vi.mock("@turq/wallet-core/wasm", async () => {
  const actual =
    await vi.importActual<typeof import("@turq/wallet-core/wasm")>("@turq/wallet-core/wasm");
  return {
    ...actual,
    wasm_export_mnemonic: vi.fn(actual.wasm_export_mnemonic),
  };
});

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const SECOND_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const PASSPHRASE = "extension-worker-passphrase";

type HandleRequestFn = typeof import("@/lib/crypto/crypto.worker").handleRequest;
let handleRequest: HandleRequestFn;
let WasmUnlockedSignerClass: typeof import("@turq/wallet-core/wasm").WasmUnlockedSigner;
let verifyOffchainMessage: typeof import("@turq/wallet-core/wasm").wasm_verify_offchain_message;
let exportMnemonicMock: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  (
    globalThis as unknown as {
      self: { onmessage: unknown; postMessage: (m: WorkerResponseMessage) => void };
    }
  ).self = {
    onmessage: null,
    postMessage: (msg: WorkerResponseMessage) => {
      postedMessages.push(msg);
    },
  };
  const wasmMod = await import("@turq/wallet-core/wasm");
  WasmUnlockedSignerClass = wasmMod.WasmUnlockedSigner;
  verifyOffchainMessage = wasmMod.wasm_verify_offchain_message;
  exportMnemonicMock = vi.mocked(wasmMod.wasm_export_mnemonic);
  const workerMod = await import("@/lib/crypto/crypto.worker");
  handleRequest = workerMod.handleRequest;

  const wasmPath = path.resolve(
    __dirname,
    "../../../packages/wallet-core/wasm/turq_crypto_bg.wasm",
  );
  const bytes = readFileSync(wasmPath);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await handleRequest({ id: "init", type: "INIT_WASM", wasmBytes: arrayBuffer });
});

beforeEach(async () => {
  storedVault = null;
  postedMessages.length = 0;
  await handleRequest({ id: "cleanup-init", type: "LOCK_VAULT" });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await handleRequest({ id: "cleanup-after", type: "LOCK_VAULT" });
});

describe("extension crypto.worker cached WasmUnlockedSigner lifecycle", () => {
  it("signs Soroban auth, off-chain messages, and admin proofs via cached handle without re-unlocking", async () => {
    const mnemonic = (await handleRequest({
      id: "1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const unlockSpy = vi.spyOn(WasmUnlockedSignerClass, "unlock");
    const importAndUnlockSpy = vi.spyOn(WasmUnlockedSignerClass, "import_and_unlock");
    const sorobanSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_soroban_auth");
    const offchainSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_offchain_message");
    const adminSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_admin_proof");
    const lockSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "lock");
    exportMnemonicMock.mockClear();

    const created = (await handleRequest({
      id: "2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");
    expect(importAndUnlockSpy).toHaveBeenCalledTimes(1);
    expect(unlockSpy).not.toHaveBeenCalled();
    expect(exportMnemonicMock).not.toHaveBeenCalled();

    // Hydrate session replaces and locks the previous signer
    const hydrated = (await handleRequest({
      id: "3",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
    })) as VaultStatusSnapshot;
    expect(hydrated.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(1);
    expect(lockSpy).toHaveBeenCalledTimes(1);

    // Perform all 3 signing operations: unlock count must stay at 1
    const sorobanSig = (await handleRequest({
      id: "4",
      type: "SIGN_SOROBAN_AUTH",
      signaturePayloadHex: "ab".repeat(32),
    })) as string;
    expect(sorobanSig).toHaveLength(3309 * 2);

    const offchain = (await handleRequest({
      id: "5",
      type: "SIGN_OFFCHAIN_MESSAGE",
      domain: "https://example.org",
      message: "cached extension signer test",
      timestamp: 1_790_000_000,
    })) as SignedOffchainMessageResult;
    expect(offchain.signatureHex).toHaveLength(3309 * 2);
    expect(offchain.context).toBe("turq:message:v1");

    const verified = verifyOffchainMessage(
      offchain.publicKeyHex,
      offchain.domain,
      offchain.cAddress,
      BigInt(offchain.timestamp),
      offchain.message,
      offchain.signatureHex,
    );
    expect(verified).toBe(true);

    const adminProof = (await handleRequest({
      id: "7",
      type: "SIGN_ADMIN_PROOF",
      method: "POST",
      pathAndQuery: "/api/v1/freeze",
      rawBody: '{"freeze":true}',
    })) as AdminProofResult;
    expect(adminProof.signatureHex).toHaveLength(3309 * 2);
    expect(adminProof.address).toBe(hydrated.identity?.c_address);

    // Zero additional unlocks during signing
    expect(unlockSpy).toHaveBeenCalledTimes(1);
    expect(sorobanSpy).toHaveBeenCalledTimes(1);
    expect(offchainSpy).toHaveBeenCalledTimes(1);
    expect(adminSpy).toHaveBeenCalledTimes(1);

    // EXPORT_MNEMONIC still requires the passphrase
    await expect(
      handleRequest({
        id: "8",
        type: "EXPORT_MNEMONIC",
        passphrase: "wrong-passphrase",
      }),
    ).rejects.toThrow();
    const exported = (await handleRequest({
      id: "9",
      type: "EXPORT_MNEMONIC",
      passphrase: PASSPHRASE,
    })) as string;
    expect(exported).toBe(mnemonic);
  }, 20_000);

  it("rejects signing after LOCK_VAULT, WIPE_VAULT, and auto-lock timeout", async () => {
    vi.useFakeTimers();

    const mnemonic = (await handleRequest({
      id: "1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const lockSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "lock");

    await handleRequest({
      id: "2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });

    // 1. Manual LOCK_VAULT
    const lockedStatus = (await handleRequest({
      id: "3",
      type: "LOCK_VAULT",
    })) as VaultStatusSnapshot;
    expect(lockedStatus.status).toBe("locked");
    expect(lockSpy).toHaveBeenCalledTimes(1);

    await expect(
      handleRequest({
        id: "4",
        type: "SIGN_SOROBAN_AUTH",
        signaturePayloadHex: "11".repeat(32),
      }),
    ).rejects.toThrow("Wallet is locked");
    await expect(
      handleRequest({
        id: "5",
        type: "SIGN_OFFCHAIN_MESSAGE",
        domain: "https://example.org",
        message: "blocked",
      }),
    ).rejects.toThrow("Wallet is locked");
    await expect(
      handleRequest({
        id: "6",
        type: "SIGN_ADMIN_PROOF",
        method: "POST",
        pathAndQuery: "/api/v1/freeze",
        rawBody: "{}",
      }),
    ).rejects.toThrow("Wallet is locked");

    // 2. Auto-lock timeout
    await handleRequest({
      id: "7",
      type: "UNLOCK_VAULT",
      passphrase: PASSPHRASE,
    });
    await handleRequest({
      id: "8",
      type: "SET_AUTO_LOCK_MINUTES",
      minutes: 1,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(lockSpy).toHaveBeenCalledTimes(2);
    expect(postedMessages.some((m) => m.id === "__event_locked__")).toBe(true);

    await expect(
      handleRequest({
        id: "9",
        type: "SIGN_SOROBAN_AUTH",
        signaturePayloadHex: "22".repeat(32),
      }),
    ).rejects.toThrow("Wallet is locked");

    // 3. WIPE_VAULT
    await handleRequest({
      id: "10",
      type: "UNLOCK_VAULT",
      passphrase: PASSPHRASE,
    });
    const wipedStatus = (await handleRequest({
      id: "11",
      type: "WIPE_VAULT",
    })) as VaultStatusSnapshot;
    expect(wipedStatus.status).toBe("no_vault");
    expect(lockSpy).toHaveBeenCalledTimes(3);

    await expect(
      handleRequest({
        id: "12",
        type: "SIGN_ADMIN_PROOF",
        method: "POST",
        pathAndQuery: "/api/v1/freeze",
        rawBody: "{}",
      }),
    ).rejects.toThrow("Wallet is locked");
  }, 20_000);

  it("hydrates from 32-byte seed without Argon2id, reads IndexedDB at most once, and zeroizes seed buffer", async () => {
    const mnemonic = (await handleRequest({
      id: "seed-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const created = (await handleRequest({
      id: "seed-2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      includeSigningSeed: true,
    })) as VaultStatusWithSeed;
    expect(created.status).toBe("unlocked");
    expect(created.signingSeed).toBeInstanceOf(Uint8Array);
    expect(created.signingSeed).toHaveLength(32);

    const expectedSig = (await handleRequest({
      id: "seed-3",
      type: "SIGN_SOROBAN_AUTH",
      signaturePayloadHex: "cd".repeat(32),
    })) as string;

    // Simulate a fresh extension view open (locked worker memory, vault in IndexedDB)
    await handleRequest({ id: "seed-4", type: "LOCK_VAULT" });

    const unlockSpy = vi.spyOn(WasmUnlockedSignerClass, "unlock");
    const fromSeedSpy = vi.spyOn(WasmUnlockedSignerClass, "from_seed");
    const readVaultMock = vi.mocked(readStoredVault);
    readVaultMock.mockClear();

    const seedForHydrate = new Uint8Array(created.signingSeed!);
    const hydrated = (await handleRequest({
      id: "seed-5",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
      signingSeed: seedForHydrate,
      publicKeyHex: created.identity?.public_key_hex,
      skipIfUnlocked: true,
    })) as VaultStatusSnapshot;

    expect(hydrated.status).toBe("unlocked");
    expect(hydrated.identity?.c_address).toBe(created.identity?.c_address);
    expect(unlockSpy).not.toHaveBeenCalled();
    expect(fromSeedSpy).toHaveBeenCalledTimes(1);
    expect(readVaultMock).toHaveBeenCalledTimes(1);
    // JS seed buffer must be zeroized immediately after hydration
    expect(seedForHydrate.every((b) => b === 0)).toBe(true);

    // Signatures match the Argon2id-unlocked signer
    const hydratedSig = (await handleRequest({
      id: "seed-6",
      type: "SIGN_SOROBAN_AUTH",
      signaturePayloadHex: "cd".repeat(32),
    })) as string;
    expect(hydratedSig).toBe(expectedSig);

    // Subsequent hydrated status check with skipIfUnlocked avoids IndexedDB and key expansion
    readVaultMock.mockClear();
    const secondSeed = new Uint8Array(created.signingSeed!);
    const cached = (await handleRequest({
      id: "seed-7",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
      signingSeed: secondSeed,
      publicKeyHex: created.identity?.public_key_hex,
      skipIfUnlocked: true,
    })) as VaultStatusSnapshot;
    expect(cached.status).toBe("unlocked");
    expect(readVaultMock).not.toHaveBeenCalled();
    expect(fromSeedSpy).toHaveBeenCalledTimes(1);
    expect(secondSeed.every((b) => b === 0)).toBe(true);

    created.signingSeed!.fill(0);
  }, 20_000);

  it("rejects mismatched seed against vault ml_dsa_pk_hex and leaves worker locked", async () => {
    const mnemonic = (await handleRequest({
      id: "mismatch-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const created = (await handleRequest({
      id: "mismatch-2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      includeSigningSeed: true,
    })) as VaultStatusWithSeed;
    expect(created.signingSeed).toHaveLength(32);

    await handleRequest({ id: "mismatch-3", type: "LOCK_VAULT" });

    const unlockSpy = vi.spyOn(WasmUnlockedSignerClass, "unlock");
    const readVaultMock = vi.mocked(readStoredVault);
    readVaultMock.mockClear();

    const tamperedSeed = new Uint8Array(created.signingSeed!);
    tamperedSeed[0] = (tamperedSeed[0] ?? 0) ^ 0xff;
    created.signingSeed!.fill(0);

    const result = (await handleRequest({
      id: "mismatch-4",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
      signingSeed: tamperedSeed,
      publicKeyHex: created.identity?.public_key_hex,
    })) as VaultStatusSnapshot;

    expect(result.status).toBe("locked");
    expect(unlockSpy).not.toHaveBeenCalled();
    expect(readVaultMock).toHaveBeenCalledTimes(1);
    expect(tamperedSeed.every((b) => b === 0)).toBe(true);

    await expect(
      handleRequest({
        id: "mismatch-5",
        type: "SIGN_SOROBAN_AUTH",
        signaturePayloadHex: "ee".repeat(32),
      }),
    ).rejects.toThrow("Wallet is locked");
  }, 20_000);

  it("rebinds factory in a single pass without unlock or export_mnemonic", async () => {
    const mnemonic = (await handleRequest({
      id: "ext-rebind-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const unlockSpy = vi.spyOn(WasmUnlockedSignerClass, "unlock");
    const rebindSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "rebind_factory");
    const commitSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "commit_rebind");
    exportMnemonicMock.mockClear();

    const created = (await handleRequest({
      id: "ext-rebind-2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");

    const rebound = (await handleRequest({
      id: "ext-rebind-3",
      type: "REBIND_FACTORY",
      factoryCAddress: SECOND_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(rebound.status).toBe("unlocked");
    expect(rebound.identity?.factory_contract_id).toBe(SECOND_FACTORY);
    expect(rebound.identity?.c_address).not.toBe(created.identity?.c_address);
    expect(rebound.identity?.public_key_hex).toBe(created.identity?.public_key_hex);
    expect(rebindSpy).toHaveBeenCalledTimes(1);
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(unlockSpy).not.toHaveBeenCalled();
    expect(exportMnemonicMock).not.toHaveBeenCalled();

    const offchain = (await handleRequest({
      id: "ext-rebind-4",
      type: "SIGN_OFFCHAIN_MESSAGE",
      domain: "https://example.org",
      message: "rebound extension message",
      timestamp: 1_790_000_002,
    })) as SignedOffchainMessageResult;
    expect(offchain.cAddress).toBe(rebound.identity?.c_address);
    expect(
      verifyOffchainMessage(
        offchain.publicKeyHex,
        offchain.domain,
        offchain.cAddress,
        BigInt(offchain.timestamp),
        offchain.message,
        offchain.signatureHex,
      ),
    ).toBe(true);

    await handleRequest({ id: "ext-rebind-5", type: "LOCK_VAULT" });
    const unlockedAfterRebind = (await handleRequest({
      id: "ext-rebind-6",
      type: "UNLOCK_VAULT",
      passphrase: PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(unlockedAfterRebind.status).toBe("unlocked");
    expect(unlockedAfterRebind.identity?.c_address).toBe(rebound.identity?.c_address);
  }, 20_000);

  it("locks and frees unattached signer on writeStoredVault failure during CREATE_OR_IMPORT_VAULT and preserves session on REBIND_FACTORY failure", async () => {
    const mnemonic = (await handleRequest({
      id: "ext-fail-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const writeMock = vi.mocked(writeStoredVault);
    const lockSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "lock");
    const freeSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "free");
    const abortRebindSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "abort_rebind");

    writeMock.mockRejectedValueOnce(new Error("IndexedDB quota exceeded"));
    await expect(
      handleRequest({
        id: "ext-fail-2",
        type: "CREATE_OR_IMPORT_VAULT",
        mnemonicPhrase: mnemonic,
        passphrase: PASSPHRASE,
        factoryCAddress: TEST_FACTORY,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
    ).rejects.toThrow("IndexedDB quota exceeded");

    expect(lockSpy).toHaveBeenCalledTimes(1);
    expect(freeSpy).toHaveBeenCalledTimes(1);
    const statusAfterCreateFail = (await handleRequest({
      id: "ext-fail-3",
      type: "GET_STATUS",
    })) as VaultStatusSnapshot;
    expect(statusAfterCreateFail.status).toBe("no_vault");

    const created = (await handleRequest({
      id: "ext-fail-4",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");

    writeMock.mockRejectedValueOnce(new Error("IndexedDB write error"));
    await expect(
      handleRequest({
        id: "ext-fail-5",
        type: "REBIND_FACTORY",
        factoryCAddress: SECOND_FACTORY,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
    ).rejects.toThrow("IndexedDB write error");

    expect(abortRebindSpy).toHaveBeenCalledTimes(1);
    const statusAfterRebindFail = (await handleRequest({
      id: "ext-fail-6",
      type: "GET_STATUS",
    })) as VaultStatusSnapshot;
    expect(statusAfterRebindFail.status).toBe("unlocked");
    expect(statusAfterRebindFail.identity?.c_address).toBe(created.identity?.c_address);
    expect(statusAfterRebindFail.identity?.factory_contract_id).toBe(TEST_FACTORY);
  }, 20_000);
});
