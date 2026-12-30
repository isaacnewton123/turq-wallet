import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readStoredVault,
  requestVaultPersistence,
  writeStoredVault,
} from "@turq/wallet-core/crypto/vault-db";

interface FakeIdbRequest {
  result: unknown;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
  onblocked?: (() => void) | null;
}

function createFakeIndexedDb(options?: { blocked?: boolean }) {
  const storeData = new Map<string, unknown>();
  const closeSpy = vi.fn();
  let versionChangeHandler: (() => void) | null = null;

  const fakeDb = {
    objectStoreNames: {
      contains: () => true,
    },
    createObjectStore: vi.fn(),
    close: closeSpy,
    get onversionchange() {
      return versionChangeHandler;
    },
    set onversionchange(fn: (() => void) | null) {
      versionChangeHandler = fn;
    },
    transaction: vi.fn(() => {
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        objectStore: () => ({
          get: (key: string) => {
            const getReq: FakeIdbRequest = {
              result: storeData.get(key),
              error: null,
              onsuccess: null,
              onerror: null,
            };
            queueMicrotask(() => getReq.onsuccess?.());
            return getReq;
          },
          put: (value: { id: string }) => {
            storeData.set(value.id, value);
            queueMicrotask(() => tx.oncomplete?.());
          },
          clear: () => {
            storeData.clear();
            queueMicrotask(() => tx.oncomplete?.());
          },
        }),
      };
      return tx;
    }),
  };

  const openSpy = vi.fn(() => {
    const req: FakeIdbRequest = {
      result: fakeDb,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
    queueMicrotask(() => {
      if (options?.blocked) {
        req.onblocked?.();
      } else {
        req.onsuccess?.();
      }
    });
    return req;
  });

  return {
    indexedDB: { open: openSpy },
    fakeDb,
    closeSpy,
    triggerVersionChange: () => versionChangeHandler?.(),
    storeData,
  };
}

const SAMPLE_RECORD = {
  vaultJson: '{"v":1}',
  cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
  publicKeyHex: "aa".repeat(32),
  publicKeySha256Hex: "bb".repeat(32),
  deploySaltHex: "cc".repeat(32),
  factoryContractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("vault-db lifecycle guards", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("registers onversionchange to close the database handle cleanly", async () => {
    const fake = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fake.indexedDB);

    const record = await readStoredVault();
    expect(record).toBeNull();
    // readStoredVault closes in finally; trigger onversionchange to verify handler closes db too.
    expect(fake.fakeDb.onversionchange).toBeTypeOf("function");
    fake.closeSpy.mockClear();
    fake.triggerVersionChange();
    expect(fake.closeSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects with an actionable multi-tab error when openVaultDb is blocked", async () => {
    const fake = createFakeIndexedDb({ blocked: true });
    vi.stubGlobal("indexedDB", fake.indexedDB);

    await expect(readStoredVault()).rejects.toThrow(/blocked by another open tab/i);
  });

  it("invokes navigator.storage.persist() best-effort during writeStoredVault and succeeds even if denied or unavailable", async () => {
    const fake = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fake.indexedDB);

    // 1. Denied (returns false)
    const persistDenied = vi.fn(async () => false);
    vi.stubGlobal("navigator", { storage: { persist: persistDenied } });
    const saved1 = await writeStoredVault(SAMPLE_RECORD);
    expect(saved1.id).toBe("primary");
    expect(persistDenied).toHaveBeenCalledTimes(1);

    // 2. Throws an error
    const persistThrows = vi.fn(async () => {
      throw new Error("storage permission error");
    });
    vi.stubGlobal("navigator", { storage: { persist: persistThrows } });
    const saved2 = await writeStoredVault(SAMPLE_RECORD);
    expect(saved2.id).toBe("primary");
    expect(persistThrows).toHaveBeenCalledTimes(1);

    // 3. navigator.storage is absent
    vi.stubGlobal("navigator", {});
    expect(await requestVaultPersistence()).toBe(false);
    const saved3 = await writeStoredVault(SAMPLE_RECORD);
    expect(saved3.id).toBe("primary");
  });
});
