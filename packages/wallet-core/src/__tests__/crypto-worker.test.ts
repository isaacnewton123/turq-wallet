import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredVaultRecord } from "../crypto/vault-db";
import {
  WalletCryptoError,
  type AdminProofResult,
  type SignedOffchainMessageResult,
  type VaultStatusSnapshot,
  type VaultStatusWithSeed,
  type WorkerRequestMessage,
  type WorkerResponseMessage,
} from "../crypto/worker-protocol";
import { CryptoWorkerClient } from "../crypto/worker-client";
import { readStoredVault, writeStoredVault } from "../crypto/vault-db";
import { deriveBootstrapFactoryId } from "../stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "../stroops-format";
import { createCryptoWorkerHandler, startCryptoWorker } from "../crypto/crypto.worker";
import {
  WasmUnlockedSigner,
  wasm_export_mnemonic,
  wasm_verify_offchain_message,
} from "../../wasm/turq_crypto";

let storedVault: StoredVaultRecord | null = null;
const postedMessages: WorkerResponseMessage[] = [];

vi.mock("../crypto/vault-db", () => ({
  readStoredVault: vi.fn(async () => storedVault),
  writeStoredVault: vi.fn(async (record: StoredVaultRecord) => {
    storedVault = record;
    return record;
  }),
  deleteStoredVault: vi.fn(async () => {
    storedVault = null;
  }),
}));

vi.mock("../../wasm/turq_crypto", async () => {
  const actual =
    await vi.importActual<typeof import("../../wasm/turq_crypto")>("../../wasm/turq_crypto");
  return {
    ...actual,
    wasm_export_mnemonic: vi.fn(actual.wasm_export_mnemonic),
  };
});

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const SECOND_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const PASSPHRASE = "worker-test-passphrase";
const currentDir = import.meta.dirname;
const exportMnemonicMock = vi.mocked(wasm_export_mnemonic);

const handleRequest = createCryptoWorkerHandler({
  postMessage: (msg) => {
    postedMessages.push(msg);
  },
});

beforeAll(async () => {
  const wasmPath = path.resolve(currentDir, "../../wasm/turq_crypto_bg.wasm");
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

describe("crypto.worker cached WasmUnlockedSigner lifecycle", () => {
  it("signs Soroban auth, off-chain messages, and admin proofs via cached handle without re-unlocking", async () => {
    const mnemonic = (await handleRequest({
      id: "1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const unlockSpy = vi.spyOn(WasmUnlockedSigner, "unlock");
    const importAndUnlockSpy = vi.spyOn(WasmUnlockedSigner, "import_and_unlock");
    const sorobanSpy = vi.spyOn(WasmUnlockedSigner.prototype, "sign_soroban_auth");
    const offchainSpy = vi.spyOn(WasmUnlockedSigner.prototype, "sign_offchain_message");
    const adminSpy = vi.spyOn(WasmUnlockedSigner.prototype, "sign_admin_proof");
    const lockSpy = vi.spyOn(WasmUnlockedSigner.prototype, "lock");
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

    // Explicit lock + UNLOCK_VAULT path
    await handleRequest({ id: "3", type: "LOCK_VAULT" });
    expect(lockSpy).toHaveBeenCalledTimes(1);

    const unlocked = (await handleRequest({
      id: "4",
      type: "UNLOCK_VAULT",
      passphrase: PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(unlocked.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(1);

    // Hydrate session replaces and locks the previous signer
    const hydrated = (await handleRequest({
      id: "5",
      type: "HYDRATE_SESSION",
      passphrase: PASSPHRASE,
      autoLockMinutes: 15,
    })) as VaultStatusSnapshot;
    expect(hydrated.status).toBe("unlocked");
    expect(unlockSpy).toHaveBeenCalledTimes(2);
    expect(lockSpy).toHaveBeenCalledTimes(2);

    // Perform all 3 signing operations: unlock count must stay at 2
    const sorobanSig = (await handleRequest({
      id: "6",
      type: "SIGN_SOROBAN_AUTH",
      signaturePayloadHex: "ab".repeat(32),
    })) as string;
    expect(sorobanSig).toHaveLength(3309 * 2);

    const offchain = (await handleRequest({
      id: "7",
      type: "SIGN_OFFCHAIN_MESSAGE",
      domain: "https://example.org",
      message: "cached signer test",
      timestamp: 1_790_000_000,
    })) as SignedOffchainMessageResult;
    expect(offchain.signatureHex).toHaveLength(3309 * 2);
    expect(offchain.context).toBe("turq:message:v1");

    const verified = wasm_verify_offchain_message(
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

    const lockSpy = vi.spyOn(WasmUnlockedSigner.prototype, "lock");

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
    ).rejects.toThrow("Vault is locked");
    await expect(
      handleRequest({
        id: "5",
        type: "SIGN_OFFCHAIN_MESSAGE",
        domain: "https://example.org",
        message: "blocked",
      }),
    ).rejects.toThrow("Vault is locked");
    await expect(
      handleRequest({
        id: "6",
        type: "SIGN_ADMIN_PROOF",
        method: "POST",
        pathAndQuery: "/api/v1/freeze",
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
        pathAndQuery: "/api/v1/freeze",
        rawBody: "{}",
      }),
    ).rejects.toThrow("Vault is locked");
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

    // Simulate a fresh view open (locked worker memory, vault in IndexedDB)
    await handleRequest({ id: "seed-4", type: "LOCK_VAULT" });

    const unlockSpy = vi.spyOn(WasmUnlockedSigner, "unlock");
    const fromSeedSpy = vi.spyOn(WasmUnlockedSigner, "from_seed");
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

    const unlockSpy = vi.spyOn(WasmUnlockedSigner, "unlock");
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
    ).rejects.toThrow("Vault is locked");
  }, 20_000);

  it("rebinds factory in a single pass without unlock or export_mnemonic", async () => {
    const mnemonic = (await handleRequest({
      id: "ext-rebind-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const unlockSpy = vi.spyOn(WasmUnlockedSigner, "unlock");
    const rebindSpy = vi.spyOn(WasmUnlockedSigner.prototype, "rebind_factory");
    const commitSpy = vi.spyOn(WasmUnlockedSigner.prototype, "commit_rebind");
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
      wasm_verify_offchain_message(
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
    const lockSpy = vi.spyOn(WasmUnlockedSigner.prototype, "lock");
    const freeSpy = vi.spyOn(WasmUnlockedSigner.prototype, "free");
    const abortRebindSpy = vi.spyOn(WasmUnlockedSigner.prototype, "abort_rebind");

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

  it("clears wasmReadyPromise when autoInitWasm rejects so subsequent calls retry cleanly", async () => {
    const autoInitWasm = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Transient WASM fetch failure"))
      .mockResolvedValueOnce(undefined);

    const retryHandler = createCryptoWorkerHandler({ autoInitWasm });

    await expect(retryHandler({ id: "retry-1", type: "GET_STATUS" })).rejects.toThrow(
      "Transient WASM fetch failure",
    );
    expect(autoInitWasm).toHaveBeenCalledTimes(1);

    const snap = (await retryHandler({
      id: "retry-2",
      type: "GET_STATUS",
    })) as VaultStatusSnapshot;
    expect(autoInitWasm).toHaveBeenCalledTimes(2);
    expect(snap.status).toBe("no_vault");

    // Once initialized, subsequent calls reuse the cached promise without re-invoking autoInitWasm
    await retryHandler({ id: "retry-3", type: "GET_STATUS" });
    expect(autoInitWasm).toHaveBeenCalledTimes(2);
  });

  it("propagates WalletCryptoError with typed errorCode through worker handler and CryptoWorkerClient, falling back to Error when errorCode is absent", async () => {
    const mnemonic = (await handleRequest({
      id: "typed-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    await handleRequest({
      id: "typed-2",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: mnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
    await handleRequest({ id: "typed-3", type: "LOCK_VAULT" });

    // Handler throws WalletCryptoError directly for wrong passphrase, invalid mnemonic, and empty passphrase
    await expect(
      handleRequest({
        id: "typed-4",
        type: "UNLOCK_VAULT",
        passphrase: "wrong-passphrase",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WalletCryptoError && err.code === "VAULT_CRYPTO_FAILED",
    );

    await expect(
      handleRequest({
        id: "typed-5",
        type: "CREATE_OR_IMPORT_VAULT",
        mnemonicPhrase: "invalid mnemonic words",
        passphrase: PASSPHRASE,
        factoryCAddress: TEST_FACTORY,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WalletCryptoError && err.code === "INVALID_MNEMONIC",
    );

    await expect(
      handleRequest({
        id: "typed-6",
        type: "CREATE_OR_IMPORT_VAULT",
        mnemonicPhrase: mnemonic,
        passphrase: "",
        factoryCAddress: TEST_FACTORY,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WalletCryptoError && err.code === "EMPTY_PASSPHRASE",
    );

    // CryptoWorkerClient reconstructs WalletCryptoError when errorCode is present, and falls back to plain Error when absent
    vi.stubGlobal("window", {});
    const fakeWorker: {
      onmessage: ((ev: MessageEvent<WorkerResponseMessage>) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    } = {
      onmessage: null,
      onerror: null,
      postMessage: vi.fn((msg: WorkerRequestMessage) => {
        if (msg.type === "UNLOCK_VAULT" && msg.passphrase === "wrong") {
          fakeWorker.onmessage?.({
            data: {
              id: msg.id,
              ok: false,
              error: "vault encryption/decryption failed",
              errorCode: "VAULT_CRYPTO_FAILED",
            },
          } as MessageEvent<WorkerResponseMessage>);
        } else {
          fakeWorker.onmessage?.({
            data: {
              id: msg.id,
              ok: false,
              error: "Legacy worker error without code",
            },
          } as MessageEvent<WorkerResponseMessage>);
        }
      }),
      terminate: vi.fn(),
    };

    const client = new CryptoWorkerClient({
      createWorker: () => fakeWorker as unknown as Worker,
    });

    try {
      await expect(client.unlockVault("wrong")).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof WalletCryptoError &&
          err.code === "VAULT_CRYPTO_FAILED" &&
          err.message === "vault encryption/decryption failed",
      );

      await expect(client.getStatus()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof Error &&
          !(err instanceof WalletCryptoError) &&
          err.message === "Legacy worker error without code",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);

  it("validates 24-word BIP-39 mnemonics via VALIDATE_MNEMONIC without requiring a factory", async () => {
    const validMnemonic = (await handleRequest({
      id: "val-1",
      type: "GENERATE_MNEMONIC",
    })) as string;

    const ok = await handleRequest({
      id: "val-2",
      type: "VALIDATE_MNEMONIC",
      mnemonicPhrase: `  ${validMnemonic.toUpperCase()}  `,
    });
    expect(ok).toBe(true);

    // Invalid word in BIP-39 wordlist
    const badWordWords = validMnemonic.split(" ");
    badWordWords[0] = "notabip39word";
    await expect(
      handleRequest({
        id: "val-3",
        type: "VALIDATE_MNEMONIC",
        mnemonicPhrase: badWordWords.join(" "),
      }),
    ).rejects.toThrow();

    // Bad checksum (24 valid BIP-39 words with invalid checksum)
    await expect(
      handleRequest({
        id: "val-4",
        type: "VALIDATE_MNEMONIC",
        mnemonicPhrase: Array(24).fill("abandon").join(" "),
      }),
    ).rejects.toThrow();

    // Wrong word count
    await expect(
      handleRequest({
        id: "val-5",
        type: "VALIDATE_MNEMONIC",
        mnemonicPhrase: validMnemonic.split(" ").slice(0, 12).join(" "),
      }),
    ).rejects.toThrow();
  });

  it("re-keys the encrypted vault via REKEY_VAULT preserving c_address, zeroizing old signer, and rolling back on storage failure", async () => {
    const originalMnemonic = (await handleRequest({
      id: "rk-1",
      type: "GENERATE_MNEMONIC",
    })) as string;
    const replacementMnemonic = (await handleRequest({
      id: "rk-2",
      type: "GENERATE_MNEMONIC",
    })) as string;
    expect(replacementMnemonic).not.toBe(originalMnemonic);

    const created = (await handleRequest({
      id: "rk-3",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: originalMnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    })) as VaultStatusSnapshot;
    expect(created.status).toBe("unlocked");
    const originalCAddress = created.identity!.c_address;
    const originalPkHex = created.identity!.public_key_hex;

    const lockSpy = vi.spyOn(WasmUnlockedSigner.prototype, "lock");
    const freeSpy = vi.spyOn(WasmUnlockedSigner.prototype, "free");
    const writeMock = vi.mocked(writeStoredVault);

    // 1. Storage failure preserves the existing unlocked session and frees the candidate signer
    writeMock.mockRejectedValueOnce(new Error("IndexedDB write failed during rekey"));
    await expect(
      handleRequest({
        id: "rk-4",
        type: "REKEY_VAULT",
        mnemonicPhrase: replacementMnemonic,
      }),
    ).rejects.toThrow("IndexedDB write failed during rekey");

    expect(lockSpy).toHaveBeenCalledTimes(1);
    expect(freeSpy).toHaveBeenCalledTimes(1);
    const statusAfterFail = (await handleRequest({
      id: "rk-5",
      type: "GET_STATUS",
    })) as VaultStatusSnapshot;
    expect(statusAfterFail.status).toBe("unlocked");
    expect(statusAfterFail.identity?.c_address).toBe(originalCAddress);
    expect(statusAfterFail.identity?.public_key_hex).toBe(originalPkHex);

    // 2. Successful REKEY_VAULT preserves c_address, updates public_key_hex, and locks/frees old signer
    const rekeyed = (await handleRequest({
      id: "rk-6",
      type: "REKEY_VAULT",
      mnemonicPhrase: replacementMnemonic,
      includeSigningSeed: true,
    })) as VaultStatusWithSeed;
    expect(rekeyed.status).toBe("unlocked");
    expect(rekeyed.identity?.c_address).toBe(originalCAddress);
    expect(rekeyed.identity?.factory_contract_id).toBe(TEST_FACTORY);
    expect(rekeyed.identity?.public_key_hex).not.toBe(originalPkHex);
    expect(rekeyed.signingSeed).toBeInstanceOf(Uint8Array);
    expect(rekeyed.signingSeed?.length).toBe(32);
    expect(lockSpy).toHaveBeenCalledTimes(2);
    expect(freeSpy).toHaveBeenCalledTimes(2);

    // 3. Signing now uses the new keypair and verifies against the new public key
    const signed = (await handleRequest({
      id: "rk-7",
      type: "SIGN_OFFCHAIN_MESSAGE",
      domain: "https://example.org",
      message: "post-rotation signature",
      timestamp: 1_790_000_123,
    })) as SignedOffchainMessageResult;
    expect(signed.cAddress).toBe(originalCAddress);
    expect(signed.publicKeyHex).toBe(rekeyed.identity?.public_key_hex);
    expect(
      wasm_verify_offchain_message(
        rekeyed.identity!.public_key_hex,
        signed.domain,
        signed.cAddress,
        BigInt(signed.timestamp),
        signed.message,
        signed.signatureHex,
      ),
    ).toBe(true);

    // 4. Exported mnemonic matches the replacement phrase with the same vault passphrase
    const exported = (await handleRequest({
      id: "rk-8",
      type: "EXPORT_MNEMONIC",
      passphrase: PASSPHRASE,
    })) as string;
    expect(exported).toBe(replacementMnemonic);
  }, 20_000);

  it("rejects REKEY_VAULT with lockedError and locks/frees candidate signer if vault locks during storage write", async () => {
    const originalMnemonic = (await handleRequest({
      id: "rk-race-1",
      type: "GENERATE_MNEMONIC",
    })) as string;
    const replacementMnemonic = (await handleRequest({
      id: "rk-race-2",
      type: "GENERATE_MNEMONIC",
    })) as string;

    await handleRequest({
      id: "rk-race-3",
      type: "CREATE_OR_IMPORT_VAULT",
      mnemonicPhrase: originalMnemonic,
      passphrase: PASSPHRASE,
      factoryCAddress: TEST_FACTORY,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });

    const lockSpy = vi.spyOn(WasmUnlockedSigner.prototype, "lock");
    const freeSpy = vi.spyOn(WasmUnlockedSigner.prototype, "free");
    const takeSeedSpy = vi.spyOn(WasmUnlockedSigner.prototype, "take_seed");
    const writeMock = vi.mocked(writeStoredVault);

    let resolveWrite!: (record: StoredVaultRecord) => void;
    let writeStarted!: () => void;
    const writeStartedPromise = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    writeMock.mockImplementationOnce(
      (record) =>
        new Promise<StoredVaultRecord>((resolve) => {
          resolveWrite = resolve;
          storedVault = { id: "primary", ...record };
          writeStarted();
        }),
    );

    const rekeyPromise = handleRequest({
      id: "rk-race-4",
      type: "REKEY_VAULT",
      mnemonicPhrase: replacementMnemonic,
      includeSigningSeed: true,
    });

    await writeStartedPromise;
    await handleRequest({ id: "rk-race-5", type: "LOCK_VAULT" });
    resolveWrite(storedVault!);

    await expect(rekeyPromise).rejects.toThrow("Vault is locked");
    expect(takeSeedSpy).not.toHaveBeenCalled();
    // 1st lock/free from LOCK_VAULT on original session, 2nd from catch-block cleanup of candidate signer
    expect(lockSpy).toHaveBeenCalledTimes(2);
    expect(freeSpy).toHaveBeenCalledTimes(2);

    const status = (await handleRequest({
      id: "rk-race-6",
      type: "GET_STATUS",
    })) as VaultStatusSnapshot;
    expect(status.status).toBe("locked");
  }, 20_000);
});

describe("startCryptoWorker boot WASM prewarming", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("prewarms autoInitWasm immediately on boot and reuses the in-flight promise for the first RPC", async () => {
    let resolveInit!: () => void;
    const initPromise = new Promise<void>((resolve) => {
      resolveInit = resolve;
    });
    const autoInitWasm = vi.fn<() => Promise<void>>(() => initPromise);

    const posted: WorkerResponseMessage[] = [];
    const fakeSelf: {
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: (msg: WorkerResponseMessage) => void;
    } = {
      onmessage: null,
      postMessage: vi.fn((msg: WorkerResponseMessage) => {
        posted.push(msg);
      }),
    };
    vi.stubGlobal("self", fakeSelf);

    startCryptoWorker({ autoInitWasm });

    // autoInitWasm starts immediately at boot before any worker message arrives
    expect(autoInitWasm).toHaveBeenCalledTimes(1);
    expect(fakeSelf.onmessage).toBeTypeOf("function");

    fakeSelf.onmessage?.({
      data: { id: "boot-1", type: "GET_STATUS" },
    } as MessageEvent);
    await Promise.resolve();
    await Promise.resolve();

    // First RPC awaits the same in-flight promise without calling autoInitWasm again
    expect(autoInitWasm).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(0);

    resolveInit();
    await vi.waitFor(() => expect(posted).toHaveLength(1));

    expect(autoInitWasm).toHaveBeenCalledTimes(1);
    expect(posted[0]).toEqual({
      id: "boot-1",
      ok: true,
      result: expect.objectContaining({ status: "no_vault" }),
    });
  });

  it("swallows transient boot autoInitWasm rejection without unhandledRejection and retries cleanly on next RPC", async () => {
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    try {
      const autoInitWasm = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error("Transient boot WASM fetch failure"))
        .mockResolvedValueOnce(undefined);

      const posted: WorkerResponseMessage[] = [];
      const fakeSelf: {
        onmessage: ((event: MessageEvent) => void) | null;
        postMessage: (msg: WorkerResponseMessage) => void;
      } = {
        onmessage: null,
        postMessage: vi.fn((msg: WorkerResponseMessage) => {
          posted.push(msg);
        }),
      };
      vi.stubGlobal("self", fakeSelf);

      startCryptoWorker({ autoInitWasm });
      expect(autoInitWasm).toHaveBeenCalledTimes(1);

      // Allow rejected boot promise to settle and verify no unhandledRejection fired
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandledRejections).toEqual([]);

      // Next RPC retries autoInitWasm cleanly and succeeds
      fakeSelf.onmessage?.({
        data: { id: "boot-retry-1", type: "GET_STATUS" },
      } as MessageEvent);
      await vi.waitFor(() => expect(posted).toHaveLength(1));

      expect(autoInitWasm).toHaveBeenCalledTimes(2);
      expect(posted[0]).toEqual({
        id: "boot-retry-1",
        ok: true,
        result: expect.objectContaining({ status: "no_vault" }),
      });

      // Subsequent RPC reuses the initialized promise
      fakeSelf.onmessage?.({
        data: { id: "boot-retry-2", type: "GET_STATUS" },
      } as MessageEvent);
      await vi.waitFor(() => expect(posted).toHaveLength(2));
      expect(autoInitWasm).toHaveBeenCalledTimes(2);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it("overlaps boot WASM prewarming with background IPC delay instead of summing sequentially", async () => {
    vi.useFakeTimers();
    const WASM_DELAY_MS = 100;
    const BG_IPC_DELAY_MS = 100;

    const delayedWasmInit = () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, WASM_DELAY_MS);
      });
    const delayedBgIpc = () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, BG_IPC_DELAY_MS);
      });

    // Baseline: lazy handler only starts WASM after background IPC resolves and RPC arrives
    const lazyHandler = createCryptoWorkerHandler({ autoInitWasm: delayedWasmInit });
    const lazyStart = Date.now();
    const lazyFlow = (async () => {
      await delayedBgIpc();
      await lazyHandler({ id: "lazy-1", type: "GET_STATUS" });
    })();
    await vi.advanceTimersByTimeAsync(WASM_DELAY_MS + BG_IPC_DELAY_MS);
    await lazyFlow;
    const lazyElapsed = Date.now() - lazyStart;

    // Prewarmed: startCryptoWorker begins WASM init at boot while background IPC is in flight
    const posted: WorkerResponseMessage[] = [];
    const fakeSelf: {
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: (msg: WorkerResponseMessage) => void;
    } = {
      onmessage: null,
      postMessage: vi.fn((msg: WorkerResponseMessage) => {
        posted.push(msg);
      }),
    };
    vi.stubGlobal("self", fakeSelf);

    const prewarmStart = Date.now();
    startCryptoWorker({ autoInitWasm: delayedWasmInit });
    const prewarmFlow = (async () => {
      await delayedBgIpc();
      await new Promise<void>((resolve) => {
        const origPost = fakeSelf.postMessage;
        fakeSelf.postMessage = (msg: WorkerResponseMessage) => {
          origPost(msg);
          resolve();
        };
        fakeSelf.onmessage?.({
          data: { id: "prewarm-1", type: "GET_STATUS" },
        } as MessageEvent);
      });
    })();
    await vi.advanceTimersByTimeAsync(Math.max(WASM_DELAY_MS, BG_IPC_DELAY_MS));
    await prewarmFlow;
    const prewarmElapsed = Date.now() - prewarmStart;

    expect(lazyElapsed).toBe(WASM_DELAY_MS + BG_IPC_DELAY_MS);
    expect(prewarmElapsed).toBe(Math.max(WASM_DELAY_MS, BG_IPC_DELAY_MS));
    expect(prewarmElapsed).toBeLessThan(lazyElapsed);
    expect(posted[0]).toEqual({
      id: "prewarm-1",
      ok: true,
      result: expect.objectContaining({ status: "no_vault" }),
    });
  });
});
