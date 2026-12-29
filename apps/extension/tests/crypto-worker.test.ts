import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredVaultRecord } from "@turq/wallet-core/crypto/vault-db";
import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerResponseMessage,
} from "@turq/wallet-core/crypto/worker-protocol";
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

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const PASSPHRASE = "extension-worker-passphrase";

type HandleRequestFn = typeof import("@/lib/crypto/crypto.worker").handleRequest;
let handleRequest: HandleRequestFn;
let WasmUnlockedSignerClass: typeof import("@turq/wallet-core/wasm").WasmUnlockedSigner;
let verifyOffchainMessage: typeof import("@turq/wallet-core/wasm").wasm_verify_offchain_message;

beforeAll(async () => {
  (globalThis as unknown as { self: { onmessage: unknown; postMessage: (m: WorkerResponseMessage) => void } }).self = {
    onmessage: null,
    postMessage: (msg: WorkerResponseMessage) => {
      postedMessages.push(msg);
    },
  };
  const wasmMod = await import("@turq/wallet-core/wasm");
  WasmUnlockedSignerClass = wasmMod.WasmUnlockedSigner;
  verifyOffchainMessage = wasmMod.wasm_verify_offchain_message;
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
    const sorobanSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_soroban_auth");
    const offchainSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_offchain_message");
    const adminSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "sign_admin_proof");
    const lockSpy = vi.spyOn(WasmUnlockedSignerClass.prototype, "lock");

    const created = (await handleRequest({
      id: "2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(1);

    // Hydrate session replaces and locks the previous signer
    const hydrated = (await handleRequest({
      id: "3",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
    })) as VaultStatusSnapshot;
    expect(hydrated.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(2);
    expect(lockSpy).toHaveBeenCalledTimes(1);

    // Perform all 3 signing operations: unlock count must stay at 2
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
    expect(unlockSpy).toHaveBeenCalledTimes(2);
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
});
