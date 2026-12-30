import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredVaultRecord } from "@turq/wallet-core/crypto/vault-db";
import type {
  AdminProofResult,
  SignedOffchainMessageResult,
  VaultStatusSnapshot,
  WorkerResponseMessage,
} from "@turq/wallet-core/crypto/worker-protocol";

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
  const wasmBytes = readFileSync(
    resolve(process.cwd(), "../../packages/wallet-core/wasm/turq_crypto_bg.wasm"),
  );
  let initialized = false;
  return {
    ...actual,
    default: vi.fn(async () => {
      if (!initialized) {
        actual.initSync({ module: wasmBytes });
        initialized = true;
      }
      return undefined;
    }),
  };
});

const SAMPLE_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TESTNET = "Test SDF Network ; September 2015";
const PASSPHRASE = "worker-test-passphrase";

type HandleRequestFn = typeof import("@/lib/crypto/crypto.worker").handleRequest;
let handleRequest: HandleRequestFn;
let WasmUnlockedSignerClass: typeof import("@turq/wallet-core/wasm").WasmUnlockedSigner;
let verifyOffchainMessage: typeof import("@turq/wallet-core/wasm").wasm_verify_offchain_message;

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
  const workerMod = await import("@/lib/crypto/crypto.worker");
  handleRequest = workerMod.handleRequest;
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

describe("web crypto.worker cached WasmUnlockedSigner lifecycle", () => {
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
      factoryCAddress: SAMPLE_FACTORY,
      networkPassphrase: TESTNET,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(1);

    // Lock and unlock explicitly to test UNLOCK_VAULT path too
    await handleRequest({ id: "3", type: "LOCK_VAULT" });
    expect(lockSpy).toHaveBeenCalledTimes(1);

    const unlocked = (await handleRequest({
      id: "4",
      type: "UNLOCK_VAULT",
      passphrase: PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(unlocked.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(2);

    // Perform all 3 signing operations: unlock count must stay at 2
    const sorobanSig = (await handleRequest({
      id: "5",
      type: "SIGN_SOROBAN_AUTH",
      signaturePayloadHex: "42".repeat(32),
    })) as string;
    expect(sorobanSig).toHaveLength(3309 * 2);

    const offchain = (await handleRequest({
      id: "6",
      type: "SIGN_OFFCHAIN_MESSAGE",
      domain: "turq.local",
      message: "cached signer test",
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
      id: "8",
      type: "SIGN_ADMIN_PROOF",
      method: "post",
      pathAndQuery: "/api/v1/tokens",
      rawBody: "{}",
    })) as AdminProofResult;
    expect(adminProof.signatureHex).toHaveLength(3309 * 2);
    expect(adminProof.address).toBe(unlocked.identity?.c_address);

    // Zero additional unlocks during signing
    expect(unlockSpy).toHaveBeenCalledTimes(2);
    expect(sorobanSpy).toHaveBeenCalledTimes(1);
    expect(offchainSpy).toHaveBeenCalledTimes(1);
    expect(adminSpy).toHaveBeenCalledTimes(1);

    // EXPORT_MNEMONIC still requires the passphrase
    await expect(
      handleRequest({
        id: "9",
        type: "EXPORT_MNEMONIC",
        passphrase: "wrong-passphrase",
      }),
    ).rejects.toThrow();
    const exported = (await handleRequest({
      id: "10",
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
      factoryCAddress: SAMPLE_FACTORY,
      networkPassphrase: TESTNET,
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
    ).rejects.toThrow("Vault is locked");
    await expect(
      handleRequest({
        id: "5",
        type: "SIGN_OFFCHAIN_MESSAGE",
        domain: "turq.local",
        message: "blocked",
      }),
    ).rejects.toThrow("Vault is locked");
    await expect(
      handleRequest({
        id: "6",
        type: "SIGN_ADMIN_PROOF",
        method: "POST",
        pathAndQuery: "/api/v1/tokens",
        rawBody: "{}",
      }),
    ).rejects.toThrow("Vault is locked");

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
    ).rejects.toThrow("Vault is locked");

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
        pathAndQuery: "/api/v1/tokens",
        rawBody: "{}",
      }),
    ).rejects.toThrow("Vault is locked");
  }, 20_000);
});
