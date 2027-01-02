import fs from "node:fs";
import path from "node:path";
import { TURQ_WALLET_ICON_DATA_URI } from "@turq/wallet-core/turq-connect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mirrorPublicIdentity, PUBLIC_IDENTITY_STORAGE_KEY } from "@/lib/crypto/identity-mirror";
import { CONNECTED_SITES_KEY, SESSION_TOUCH_MIN_INTERVAL_MS } from "@/lib/extension-bridge";
import {
  createIndexedDbSessionKeyStore,
  isAllowedDappOrigin,
  ML_DSA_65_SEED_LEN,
  parseSigningSeed,
  SEALED_SESSION_ENVELOPE_VERSION,
  sealSessionPassphrase,
  type SealedSessionEnvelope,
  type SessionKeyStore,
  unsealSessionPassphrase,
} from "@/lib/session-seal";

function createMemorySessionKeyStore(): SessionKeyStore {
  let currentKey: CryptoKey | null = null;
  return {
    async get(): Promise<CryptoKey | null> {
      return currentKey;
    },
    async set(key: CryptoKey): Promise<void> {
      currentKey = key;
    },
    async clear(): Promise<void> {
      currentKey = null;
    },
  };
}

interface FakeIdbHandle {
  closed: boolean;
  close: ReturnType<typeof vi.fn>;
  onversionchange?: () => void;
  onclose?: () => void;
  triggerVersionChange: () => void;
  closeExternally: (options?: { fireOnClose?: boolean }) => void;
}

function createInstrumentedFakeIndexedDb() {
  const records = new Map<string, unknown>();
  const objectStores = new Set<string>();
  const transactionModes: Array<"readonly" | "readwrite"> = [];
  const handles: FakeIdbHandle[] = [];
  let failNextOpenWith: "error" | "blocked" | null = null;
  let failNextWrite = false;

  const open = vi.fn(() => {
    const openReq: Record<string, unknown> = {};
    const failureMode = failNextOpenWith;
    failNextOpenWith = null;

    if (failureMode === "error") {
      queueMicrotask(() => {
        openReq.error = new Error("Simulated IndexedDB open failure");
        (openReq.onerror as (() => void) | undefined)?.();
      });
      return openReq;
    }

    if (failureMode === "blocked") {
      queueMicrotask(() => {
        (openReq.onblocked as (() => void) | undefined)?.();
      });
      return openReq;
    }

    let closed = false;
    const close = vi.fn(() => {
      closed = true;
    });

    const db: Record<string, unknown> = {
      objectStoreNames: {
        contains: (name: string) => objectStores.has(name),
      },
      createObjectStore: (name: string) => {
        objectStores.add(name);
        return {};
      },
      transaction: (_storeName: string, mode: "readonly" | "readwrite" = "readonly") => {
        if (closed) {
          throw new DOMException("The database connection is closing.", "InvalidStateError");
        }
        transactionModes.push(mode);
        const tx: Record<string, unknown> = {};
        return {
          get error() {
            return tx.error;
          },
          get oncomplete() {
            return tx.oncomplete;
          },
          set oncomplete(fn: unknown) {
            tx.oncomplete = fn;
          },
          get onerror() {
            return tx.onerror;
          },
          set onerror(fn: unknown) {
            tx.onerror = fn;
          },
          get onabort() {
            return tx.onabort;
          },
          set onabort(fn: unknown) {
            tx.onabort = fn;
          },
          objectStore: () => ({
            get: (key: string) => {
              const getReq: Record<string, unknown> = {};
              queueMicrotask(() => {
                getReq.result = records.get(key);
                (getReq.onsuccess as (() => void) | undefined)?.();
              });
              return getReq;
            },
            put: (value: unknown, key: string) => {
              const shouldFail = failNextWrite;
              failNextWrite = false;
              queueMicrotask(() => {
                if (shouldFail) {
                  tx.error = new Error("Simulated IndexedDB write failure");
                  (tx.onerror as (() => void) | undefined)?.();
                  return;
                }
                records.set(key, value);
                (tx.oncomplete as (() => void) | undefined)?.();
              });
            },
            delete: (key: string) => {
              records.delete(key);
              queueMicrotask(() => {
                (tx.oncomplete as (() => void) | undefined)?.();
              });
            },
          }),
        };
      },
      close,
    };

    const handle: FakeIdbHandle = {
      get closed() {
        return closed;
      },
      close,
      get onversionchange() {
        return db.onversionchange as (() => void) | undefined;
      },
      get onclose() {
        return db.onclose as (() => void) | undefined;
      },
      triggerVersionChange: () => {
        (db.onversionchange as (() => void) | undefined)?.();
      },
      closeExternally: (options) => {
        closed = true;
        if (options?.fireOnClose) {
          (db.onclose as (() => void) | undefined)?.();
        }
      },
    };
    handles.push(handle);

    queueMicrotask(() => {
      openReq.result = db;
      if (objectStores.size === 0) {
        (openReq.onupgradeneeded as (() => void) | undefined)?.();
      }
      (openReq.onsuccess as (() => void) | undefined)?.();
    });
    return openReq;
  });

  return {
    indexedDB: { open },
    open,
    records,
    handles,
    transactionModes,
    resetCounts: () => {
      open.mockClear();
      transactionModes.length = 0;
    },
    setFailNextOpenWith: (mode: "error" | "blocked" | null) => {
      failNextOpenWith = mode;
    },
    setFailNextWrite: (value: boolean) => {
      failNextWrite = value;
    },
  };
}

describe("extension session seal and origin checks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("seals and unseals passphrases via AES-256-GCM with a non-extractable CryptoKey", async () => {
    const keyStore = createMemorySessionKeyStore();
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase(
      "my-vault-passphrase",
      15,
      now,
      undefined,
      keyStore,
    );

    expect(envelope.version).toBe(SEALED_SESSION_ENVELOPE_VERSION);
    expect("keyB64" in envelope).toBe(false);
    expect(JSON.stringify(envelope)).not.toContain("keyB64");
    expect(envelope.ciphertextB64).not.toContain("my-vault-passphrase");
    expect(envelope.expiresAt).toBe(now + 15 * 60_000);

    const storedKey = await keyStore.get();
    expect(storedKey).not.toBeNull();
    expect(storedKey?.extractable).toBe(false);
    expect(storedKey?.usages).toEqual(expect.arrayContaining(["encrypt", "decrypt"]));
    await expect(crypto.subtle.exportKey("raw", storedKey!)).rejects.toThrow();

    const restored = await unsealSessionPassphrase(envelope, now + 60_000, keyStore);
    expect(restored?.passphrase).toBe("my-vault-passphrase");
    expect(restored?.autoLockMinutes).toBe(15);

    const expired = await unsealSessionPassphrase(envelope, now + 15 * 60_000, keyStore);
    expect(expired).toBeNull();
  });

  it("supports never-expiring session when autoLockMinutes is 0", async () => {
    const keyStore = createMemorySessionKeyStore();
    const now = 1_760_000_000_000;
    const envelope = await sealSessionPassphrase("long-session", 0, now, undefined, keyStore);
    expect(envelope.expiresAt).toBe(0);
    const restored = await unsealSessionPassphrase(envelope, now + 86_400_000, keyStore);
    expect(restored?.passphrase).toBe("long-session");
  });

  it("rejects tampered IV, tampered ciphertext, missing key, and legacy keyB64 envelopes", async () => {
    const keyStore = createMemorySessionKeyStore();
    const envelope = await sealSessionPassphrase("secret", 10, Date.now(), undefined, keyStore);

    const tamperedIv = { ...envelope, ivB64: btoa("123456789012") };
    expect(await unsealSessionPassphrase(tamperedIv, Date.now(), keyStore)).toBeNull();

    const tamperedCiphertext = {
      ...envelope,
      ciphertextB64: btoa("tampered-ciphertext-bytes-123456"),
    };
    expect(await unsealSessionPassphrase(tamperedCiphertext, Date.now(), keyStore)).toBeNull();

    // Legacy v2 envelope containing keyB64 must be rejected
    const legacyEnvelope = {
      ...envelope,
      version: 2,
      keyB64: btoa("0123456789abcdef0123456789abcdef"),
    } as unknown as SealedSessionEnvelope;
    expect(await unsealSessionPassphrase(legacyEnvelope, Date.now(), keyStore)).toBeNull();

    // Missing key fails closed
    await keyStore.clear();
    expect(await unsealSessionPassphrase(envelope, Date.now(), keyStore)).toBeNull();
  });

  it("seals and unseals 32-byte signing seed with bound publicKeyHex and rejects AAD tampering", async () => {
    const keyStore = createMemorySessionKeyStore();
    const now = 1_760_000_000_000;
    const seed = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
    const publicKeyHex = "ab".repeat(1952);
    const envelope = await sealSessionPassphrase(
      "vault-pass",
      15,
      now,
      {
        signingSeed: seed,
        publicKeyHex,
      },
      keyStore,
    );

    expect(envelope.version).toBe(SEALED_SESSION_ENVELOPE_VERSION);
    expect("keyB64" in envelope).toBe(false);
    expect(envelope.publicKeyHex).toBe(publicKeyHex);
    expect(envelope.ciphertextB64).not.toContain("vault-pass");

    const restored = await unsealSessionPassphrase(envelope, now + 30_000, keyStore);
    expect(restored?.passphrase).toBe("vault-pass");
    expect(restored?.publicKeyHex).toBe(publicKeyHex);
    expect(restored?.signingSeed).toEqual(seed);
    restored?.signingSeed?.fill(0);

    // Tampering with AAD-bound publicKeyHex, expiresAt, or autoLockMinutes must fail decryption
    expect(
      await unsealSessionPassphrase(
        { ...envelope, publicKeyHex: "cd".repeat(1952) },
        now + 30_000,
        keyStore,
      ),
    ).toBeNull();
    expect(
      await unsealSessionPassphrase(
        { ...envelope, expiresAt: envelope.expiresAt + 60_000 },
        now + 30_000,
        keyStore,
      ),
    ).toBeNull();
    expect(
      await unsealSessionPassphrase(
        { ...envelope, autoLockMinutes: envelope.autoLockMinutes + 1 },
        now + 30_000,
        keyStore,
      ),
    ).toBeNull();
  });

  it("persists, rotates, and clears non-extractable keys in createIndexedDbSessionKeyStore and fails closed without indexedDB", async () => {
    const idbStore = createIndexedDbSessionKeyStore();

    // Without globalThis.indexedDB in Node, get returns null, clear is a safe no-op, and set rejects
    expect(await idbStore.get()).toBeNull();
    await expect(idbStore.clear()).resolves.toBeUndefined();
    const dummyKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    await expect(idbStore.set(dummyKey)).rejects.toThrow("IndexedDB is unavailable");

    // With a stubbed IndexedDB runtime, put/get/delete round-trip CryptoKey records
    const records = new Map<string, unknown>();
    const objectStores = new Set<string>();
    const fakeIndexedDb = {
      open: vi.fn(() => {
        const openReq: Record<string, unknown> = {};
        const db = {
          objectStoreNames: {
            contains: (name: string) => objectStores.has(name),
          },
          createObjectStore: (name: string) => {
            objectStores.add(name);
            return {};
          },
          transaction: () => {
            const tx: Record<string, unknown> = {};
            return {
              get oncomplete() {
                return tx.oncomplete;
              },
              set oncomplete(fn: unknown) {
                tx.oncomplete = fn;
              },
              get onerror() {
                return tx.onerror;
              },
              set onerror(fn: unknown) {
                tx.onerror = fn;
              },
              get onabort() {
                return tx.onabort;
              },
              set onabort(fn: unknown) {
                tx.onabort = fn;
              },
              objectStore: () => ({
                get: (key: string) => {
                  const getReq: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    getReq.result = records.get(key);
                    (getReq.onsuccess as (() => void) | undefined)?.();
                  });
                  return getReq;
                },
                put: (value: unknown, key: string) => {
                  records.set(key, value);
                  queueMicrotask(() => {
                    (tx.oncomplete as (() => void) | undefined)?.();
                  });
                },
                delete: (key: string) => {
                  records.delete(key);
                  queueMicrotask(() => {
                    (tx.oncomplete as (() => void) | undefined)?.();
                  });
                },
              }),
            };
          },
          close: vi.fn(),
        };
        queueMicrotask(() => {
          openReq.result = db;
          if (objectStores.size === 0) {
            (openReq.onupgradeneeded as (() => void) | undefined)?.();
          }
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq;
      }),
    };
    vi.stubGlobal("indexedDB", fakeIndexedDb);

    const envelope = await sealSessionPassphrase(
      "idb-pass",
      15,
      1_760_000_000_000,
      undefined,
      idbStore,
    );
    const storedKey = await idbStore.get();
    expect(storedKey?.extractable).toBe(false);

    const restored = await unsealSessionPassphrase(envelope, 1_760_000_060_000, idbStore);
    expect(restored?.passphrase).toBe("idb-pass");

    await idbStore.clear();
    expect(await idbStore.get()).toBeNull();
    expect(await unsealSessionPassphrase(envelope, 1_760_000_060_000, idbStore)).toBeNull();
  });

  it("caches CryptoKey tri-state and reuses one IDBDatabase handle across get, set, and clear", async () => {
    const fakeIdb = createInstrumentedFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeIdb.indexedDB);

    const store = createIndexedDbSessionKeyStore();
    const key1 = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const key2 = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);

    // First set opens IndexedDB once and runs 1 readwrite transaction
    await store.set(key1);
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.handles[0]?.close).not.toHaveBeenCalled();

    // Repeated get() calls after set() perform 0 additional opens and 0 transactions
    fakeIdb.resetCounts();
    expect(await store.get()).toBe(key1);
    expect(await store.get()).toBe(key1);
    expect(await store.get()).toBe(key1);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // Rotating key via set() reuses the cached handle (0 opens, 1 readwrite tx)
    await store.set(key2);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(await store.get()).toBe(key2);

    // Failed write resets cache state to unknown without caching the failed key
    const key3 = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    fakeIdb.resetCounts();
    fakeIdb.setFailNextWrite(true);
    await expect(store.set(key3)).rejects.toThrow("Simulated IndexedDB write failure");
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);

    // Because cache was reset to unknown, next get() reads key2 back from IndexedDB
    fakeIdb.resetCounts();
    expect(await store.get()).toBe(key2);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readonly"]);

    // clear() on present state runs 1 readwrite delete; subsequent clear() and get() do 0 I/O
    fakeIdb.resetCounts();
    await store.clear();
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.records.has("active")).toBe(false);

    fakeIdb.resetCounts();
    await store.clear();
    expect(await store.get()).toBeNull();
    expect(await store.get()).toBeNull();
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // Fresh store instance (simulating MV3 restart) starts in unknown state:
    // 1) Cold get() reads once, caches empty, and subsequent get()/clear() do 0 I/O
    const coldEmptyStore = createIndexedDbSessionKeyStore();
    fakeIdb.resetCounts();
    expect(await coldEmptyStore.get()).toBeNull();
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readonly"]);

    fakeIdb.resetCounts();
    expect(await coldEmptyStore.get()).toBeNull();
    await coldEmptyStore.clear();
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // 2) Fresh store clear() on unknown state still deletes an orphaned persisted record
    fakeIdb.records.set("active", key2);
    const coldRestartStore = createIndexedDbSessionKeyStore();
    fakeIdb.resetCounts();
    await coldRestartStore.clear();
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.records.has("active")).toBe(false);

    // Subsequent clear() on the same store is now known-empty (0 opens, 0 transactions)
    fakeIdb.resetCounts();
    await coldRestartStore.clear();
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);
  });

  it("invalidates cached IDBDatabase handle on onversionchange, onclose, open failure, onblocked, and InvalidStateError", async () => {
    const fakeIdb = createInstrumentedFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeIdb.indexedDB);

    const store = createIndexedDbSessionKeyStore();
    const key1 = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const key2 = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);

    // Open failure and onblocked clear cached dbPromise so subsequent operations succeed
    fakeIdb.setFailNextOpenWith("error");
    await expect(store.set(key1)).rejects.toThrow("Simulated IndexedDB open failure");
    fakeIdb.setFailNextOpenWith("blocked");
    await expect(store.set(key1)).rejects.toThrow("upgrade is blocked");
    expect(fakeIdb.open).toHaveBeenCalledTimes(2);

    await store.set(key1);
    expect(fakeIdb.open).toHaveBeenCalledTimes(3);
    expect(fakeIdb.handles).toHaveLength(1);

    // 1. Triggering onversionchange closes and invalidates the handle; next write reopens cleanly
    fakeIdb.handles[0]!.triggerVersionChange();
    expect(fakeIdb.handles[0]!.close).toHaveBeenCalledTimes(1);

    fakeIdb.resetCounts();
    await store.set(key2);
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.handles).toHaveLength(2);

    // 2. Triggering onclose invalidates the handle; next write reopens cleanly
    fakeIdb.handles[1]!.closeExternally({ fireOnClose: true });
    fakeIdb.resetCounts();
    await store.set(key1);
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.handles).toHaveLength(3);

    // 3. Silent external close throws InvalidStateError and retries once transparently on a fresh handle
    fakeIdb.handles[2]!.closeExternally({ fireOnClose: false });
    fakeIdb.resetCounts();
    await store.set(key2);
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.handles).toHaveLength(4);
    expect(await store.get()).toBe(key2);
  });

  it("restricts dApp origins to http and https and rejects opaque null origins", () => {
    expect(isAllowedDappOrigin("https://app.turqwallet.xyz/swap?x=1")).toBe(
      "https://app.turqwallet.xyz",
    );
    expect(isAllowedDappOrigin("http://127.0.0.1:4123/test")).toBe("http://127.0.0.1:4123");
    expect(isAllowedDappOrigin("null")).toBeNull();
    expect(isAllowedDappOrigin("")).toBeNull();
    expect(isAllowedDappOrigin(null)).toBeNull();
    expect(isAllowedDappOrigin("blob:https://app.turqwallet.xyz/1234")).toBeNull();
    expect(isAllowedDappOrigin("data:text/html,<h1>sandbox</h1>")).toBeNull();
    expect(isAllowedDappOrigin("chrome-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("moz-extension://abcdef/popup.html")).toBeNull();
    expect(isAllowedDappOrigin("file:///tmp/index.html")).toBeNull();
    expect(isAllowedDappOrigin("javascript:alert(1)")).toBeNull();
    expect(isAllowedDappOrigin(undefined)).toBeNull();
  });

  it("parses valid Uint8Array and integer array signing seeds and zeroizes inputs", () => {
    const expected = new Uint8Array(ML_DSA_65_SEED_LEN).map((_, i) =>
      i === 0 ? 0 : i === ML_DSA_65_SEED_LEN - 1 ? 255 : (i * 11 + 5) & 0xff,
    );

    const uint8Input = new Uint8Array(expected);
    const parsedFromUint8 = parseSigningSeed(uint8Input);
    expect(parsedFromUint8).toBeInstanceOf(Uint8Array);
    expect(parsedFromUint8).not.toBe(uint8Input);
    expect(parsedFromUint8).toEqual(expected);
    expect(Array.from(uint8Input)).toEqual(new Array(ML_DSA_65_SEED_LEN).fill(0));
    parsedFromUint8?.fill(0);

    const arrayInput = Array.from(expected);
    const parsedFromArray = parseSigningSeed(arrayInput);
    expect(parsedFromArray).toBeInstanceOf(Uint8Array);
    expect(parsedFromArray).toEqual(expected);
    expect(arrayInput).toEqual(new Array(ML_DSA_65_SEED_LEN).fill(0));
    parsedFromArray?.fill(0);
  });

  it("rejects wrong lengths, invalid byte values, and non-array inputs while zeroizing buffers", () => {
    // Wrong lengths for Uint8Array and Array still zeroize the input buffer
    for (const len of [0, ML_DSA_65_SEED_LEN - 1, ML_DSA_65_SEED_LEN + 1]) {
      const badUint8 = new Uint8Array(len).fill(0x5a);
      expect(parseSigningSeed(badUint8)).toBeNull();
      expect(Array.from(badUint8)).toEqual(new Array(len).fill(0));

      const badArray = new Array<number>(len).fill(0x5a);
      expect(parseSigningSeed(badArray)).toBeNull();
      expect(badArray).toEqual(new Array(len).fill(0));
    }

    // Invalid element values mid-array return null and still zeroize the entire input array
    const invalidValues: unknown[] = [
      -1,
      256,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "1",
      null,
      undefined,
    ];
    for (const badValue of invalidValues) {
      const mixedArray: unknown[] = Array.from({ length: ML_DSA_65_SEED_LEN }, (_, i) => i + 1);
      mixedArray[10] = badValue;
      expect(parseSigningSeed(mixedArray)).toBeNull();
      expect(mixedArray).toEqual(new Array(ML_DSA_65_SEED_LEN).fill(0));
    }

    // Non-array / non-Uint8Array inputs return null
    for (const input of [
      null,
      undefined,
      "",
      "aa".repeat(ML_DSA_65_SEED_LEN),
      42,
      true,
      {},
      { length: ML_DSA_65_SEED_LEN },
      new ArrayBuffer(ML_DSA_65_SEED_LEN),
      new Uint16Array(ML_DSA_65_SEED_LEN),
    ]) {
      expect(parseSigningSeed(input)).toBeNull();
    }
  });
});

interface RpcResponse {
  ok: boolean;
  result?: unknown;
  error?: { code: number; message: string } | string;
}

interface SpiedSessionKeyStore extends SessionKeyStore {
  get: ReturnType<typeof vi.fn<SessionKeyStore["get"]>>;
  set: ReturnType<typeof vi.fn<SessionKeyStore["set"]>>;
  clear: ReturnType<typeof vi.fn<SessionKeyStore["clear"]>>;
}

function makeSpiedSessionKeyStore(backing?: SessionKeyStore): SpiedSessionKeyStore {
  const inner = backing ?? createMemorySessionKeyStore();
  return {
    get: vi.fn(() => inner.get()),
    set: vi.fn((key: CryptoKey) => inner.set(key)),
    clear: vi.fn(() => inner.clear()),
  };
}

interface BackgroundHarness {
  localStore: Record<string, unknown>;
  sessionStore: Record<string, unknown>;
  sessionKeyStore: SpiedSessionKeyStore;
  localArea: ReturnType<typeof makeStorageArea>;
  sessionArea: ReturnType<typeof makeStorageArea>;
  alarmsCreate: ReturnType<typeof vi.fn>;
  alarmsClear: ReturnType<typeof vi.fn>;
  actionSetBadgeText: ReturnType<typeof vi.fn>;
  tabsSendMessage: ReturnType<typeof vi.fn>;
  createdWindows: Array<{ id: number; url: string; reqId: string }>;
  removedWindowIds: number[];
  sendMessage: (
    msg: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => Promise<RpcResponse>;
  triggerAlarm: (name: string) => void;
  triggerInstalled: () => void;
  triggerStartup: () => void;
  closeWindow: (windowId: number) => void;
  closeAllOpenWindows: () => void;
}

const TEST_IDENTITY = {
  c_address: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  public_key_hex: "00".repeat(32),
  public_key_sha256_hex: "11".repeat(32),
  deploy_salt_hex: "22".repeat(32),
  factory_contract_id: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  created_at: "2026-01-01T00:00:00.000Z",
};

const TRUSTED_EXTENSION_SENDER = {
  id: "turq-test-ext",
  url: "chrome-extension://turq-test-ext/confirm.html",
};

function makeDappSender(
  tabId: number,
  url: string,
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: "turq-test-ext",
    frameId: 0,
    origin: new URL(url).origin,
    tab: { id: tabId, url },
    ...overrides,
  };
}

function makeStorageArea(store: Record<string, unknown>) {
  return {
    get: vi.fn(async (key?: string | string[] | null) => {
      if (typeof key === "string") {
        return { [key]: store[key] };
      }
      if (Array.isArray(key)) {
        const out: Record<string, unknown> = {};
        for (const k of key) out[k] = store[k];
        return out;
      }
      return { ...store };
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (key: string | string[]) => {
      for (const k of Array.isArray(key) ? key : [key]) {
        delete store[k];
      }
    }),
    setAccessLevel: vi.fn(async () => {}),
  };
}

async function createBackgroundHarness(options?: {
  identity?: typeof TEST_IDENTITY | null;
  connectedOrigins?: string[];
  tabs?: Array<{ id?: number; url?: string }>;
  sessionStore?: Record<string, unknown>;
  sessionKeyStore?: SessionKeyStore;
}): Promise<BackgroundHarness> {
  vi.resetModules();

  const localStore: Record<string, unknown> = {
    [CONNECTED_SITES_KEY]: (options?.connectedOrigins ?? []).map((origin) => ({
      origin,
      cAddress: TEST_IDENTITY.c_address,
      connectedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  if (options?.identity !== null) {
    localStore[PUBLIC_IDENTITY_STORAGE_KEY] = options?.identity ?? TEST_IDENTITY;
  }
  const sessionStore: Record<string, unknown> = options?.sessionStore ?? {};
  const sessionKeyStore = makeSpiedSessionKeyStore(options?.sessionKeyStore);

  type MessageListener = (
    message: unknown,
    sender: unknown,
    sendResponse: (resp: RpcResponse) => void,
  ) => boolean | undefined;
  const messageListeners: MessageListener[] = [];
  const windowRemovedListeners: Array<(windowId: number) => void> = [];
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];
  const installedListeners: Array<() => void> = [];
  const startupListeners: Array<() => void> = [];
  const createdWindows: Array<{ id: number; url: string; reqId: string }> = [];
  const removedWindowIds: number[] = [];
  let nextWindowId = 100;

  const localArea = makeStorageArea(localStore);
  const sessionArea = makeStorageArea(sessionStore);
  const alarmsCreate = vi.fn();
  const alarmsClear = vi.fn(async () => true);
  const actionSetBadgeText = vi.fn(async () => {});
  const tabsSendMessage = vi.fn(async () => {});

  const mockBrowser = {
    runtime: {
      id: "turq-test-ext",
      getURL: vi.fn((path: string) => `chrome-extension://turq-test-ext${path}`),
      sendMessage: vi.fn(async () => ({})),
      onInstalled: {
        addListener: vi.fn((fn: () => void) => {
          installedListeners.push(fn);
        }),
      },
      onStartup: {
        addListener: vi.fn((fn: () => void) => {
          startupListeners.push(fn);
        }),
      },
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListeners.push(fn);
        }),
      },
    },
    storage: {
      local: localArea,
      session: sessionArea,
    },
    alarms: {
      create: alarmsCreate,
      clear: alarmsClear,
      onAlarm: {
        addListener: vi.fn((fn: (alarm: { name: string }) => void) => {
          alarmListeners.push(fn);
        }),
      },
    },
    action: {
      setBadgeText: actionSetBadgeText,
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    tabs: {
      query: vi.fn(async () => options?.tabs ?? []),
      sendMessage: tabsSendMessage,
    },
    windows: {
      create: vi.fn(async (opts: { url: string }) => {
        const id = nextWindowId++;
        const parsed = new URL(opts.url);
        const reqId = parsed.searchParams.get("reqId") ?? "";
        createdWindows.push({ id, url: opts.url, reqId });
        return { id };
      }),
      remove: vi.fn(async (windowId: number) => {
        removedWindowIds.push(windowId);
      }),
      onRemoved: {
        addListener: vi.fn((fn: (windowId: number) => void) => {
          windowRemovedListeners.push(fn);
        }),
      },
    },
  };

  vi.stubGlobal("browser", mockBrowser);
  vi.stubGlobal("defineBackground", (fn: () => void) => {
    fn();
    return fn;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  );

  const bgMod = await import("@/entrypoints/background");
  bgMod.setSessionKeyStore(sessionKeyStore);
  expect(messageListeners.length).toBeGreaterThan(0);

  const listener = messageListeners[0];
  if (!listener) {
    throw new Error("Expected background onMessage listener to be registered");
  }

  const sendMessage = (
    msg: Record<string, unknown>,
    sender: Record<string, unknown>,
  ): Promise<RpcResponse> =>
    new Promise((resolve) => {
      listener(msg, sender, (resp) => resolve(resp));
    });

  const closeWindow = (windowId: number) => {
    for (const listener of windowRemovedListeners) {
      listener(windowId);
    }
  };

  const closeAllOpenWindows = () => {
    for (const win of createdWindows) {
      closeWindow(win.id);
    }
  };

  const triggerAlarm = (name: string) => {
    for (const fn of alarmListeners) {
      fn({ name });
    }
  };

  const triggerInstalled = () => {
    for (const fn of installedListeners) {
      fn();
    }
  };

  const triggerStartup = () => {
    for (const fn of startupListeners) {
      fn();
    }
  };

  return {
    localStore,
    sessionStore,
    sessionKeyStore,
    localArea,
    sessionArea,
    alarmsCreate,
    alarmsClear,
    actionSetBadgeText,
    tabsSendMessage,
    createdWindows,
    removedWindowIds,
    sendMessage,
    triggerAlarm,
    triggerInstalled,
    triggerStartup,
    closeWindow,
    closeAllOpenWindows,
  };
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe("background dApp RPC authorization and popup caps", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.unstubAllGlobals();
  });

  it("rejects signing RPCs from unconnected origins with 4100 and opens 0 popups", async () => {
    const h = await createBackgroundHarness({ connectedOrigins: [] });
    harnesses.push(h);

    const unconnectedSender = makeDappSender(42, "https://unconnected.example/probe");

    const responses = await Promise.all([
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hi" } },
        unconnectedSender,
      ),
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_auth_entry", params: { preimageXdr: "AAAA" } },
        unconnectedSender,
      ),
      h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:sign_transaction", params: { unsignedXdr: "AAAA" } },
        unconnectedSender,
      ),
    ]);

    expect(h.createdWindows).toHaveLength(0);
    for (const resp of responses) {
      expect(resp).toEqual({
        ok: false,
        error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
      });
    }
  });

  it("caps concurrent turq:connect requests per origin to 1 and rejects excess with -32002", async () => {
    const h = await createBackgroundHarness({ connectedOrigins: [] });
    harnesses.push(h);

    const sender = makeDappSender(10, "https://dapp.example/app");

    const firstPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    await flushMicrotasks();

    expect(h.createdWindows).toHaveLength(1);

    const secondResp = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    expect(secondResp).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "A Turq Wallet approval request is already pending for this site.",
      },
    });
    expect(h.createdWindows).toHaveLength(1);

    // Closing the popup releases the per-origin slot
    h.closeWindow(h.createdWindows[0]!.id);
    const firstResp = await firstPromise;
    expect(firstResp).toEqual({
      ok: false,
      error: { code: 4001, message: "Request declined in Turq Wallet." },
    });

    const thirdPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:connect", params: { appName: "Example" } },
      sender,
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(2);

    h.closeWindow(h.createdWindows[1]!.id);
    await thirdPromise;
  });

  it("caps concurrent signing requests from a connected origin and enforces global popup cap", async () => {
    const origins = [
      "https://one.example",
      "https://two.example",
      "https://three.example",
      "https://four.example",
      "https://five.example",
      "https://six.example",
    ];
    const h = await createBackgroundHarness({ connectedOrigins: origins });
    harnesses.push(h);

    const firstSender = makeDappSender(1, `${origins[0]}/sign`);
    const firstSign = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "msg-1" } },
      firstSender,
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);

    // Same origin second concurrent signing request rejected with -32002
    const duplicateSign = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_transaction", params: { unsignedXdr: "AAAA" } },
      firstSender,
    );
    expect(duplicateSign).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "A Turq Wallet approval request is already pending for this site.",
      },
    });
    expect(h.createdWindows).toHaveLength(1);

    // Fill global cap (5 total across distinct origins)
    const otherPending: Promise<RpcResponse>[] = [firstSign];
    for (let i = 1; i < 5; i += 1) {
      otherPending.push(
        h.sendMessage(
          { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: `msg-${i}` } },
          makeDappSender(i + 1, `${origins[i]}/sign`),
        ),
      );
      await flushMicrotasks();
    }
    expect(h.createdWindows).toHaveLength(5);

    // 6th distinct origin hits global cap and is rejected with -32002
    const sixthResp = await h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "msg-6" } },
      makeDappSender(6, `${origins[5]}/sign`),
    );
    expect(sixthResp).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: "Too many Turq Wallet approval requests are already pending.",
      },
    });
    expect(h.createdWindows).toHaveLength(5);

    h.closeAllOpenWindows();
    await Promise.all(otherPending);
  });

  it("cancels and closes pending signing popups when the site is disconnected", async () => {
    const origin = "https://connected.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hello" } },
      makeDappSender(7, `${origin}/trade`),
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const popupId = h.createdWindows[0]!.id;

    await h.sendMessage(
      { type: "TURQ_INTERNAL_DISCONNECT_SITE", origin },
      TRUSTED_EXTENSION_SENDER,
    );

    const signResp = await signPromise;
    expect(signResp).toEqual({
      ok: false,
      error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
    });
    expect(h.removedWindowIds).toContain(popupId);
  });

  it("re-verifies site connection when resolving a pending signing approval", async () => {
    const origin = "https://race.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "hello" } },
      makeDappSender(9, `${origin}/sign`),
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const { reqId } = h.createdWindows[0]!;

    // Simulate the site being removed from connected storage before approval resolution
    h.localStore[CONNECTED_SITES_KEY] = [];

    const resolveResp = await h.sendMessage(
      {
        type: "TURQ_INTERNAL_RESOLVE_DAPP_REQ",
        reqId,
        approved: true,
        result: { signatureHex: "deadbeef" },
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(resolveResp.ok).toBe(false);

    const signResp = await signPromise;
    expect(signResp).toEqual({
      ok: false,
      error: { code: 4100, message: "Site is not connected to Turq Wallet yet." },
    });
  });

  it("allows a connected origin to approve and receive a signature", async () => {
    const origin = "https://legit.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "verify me" } },
      makeDappSender(12, `${origin}/app`),
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    const { reqId } = h.createdWindows[0]!;

    const resolveResp = await h.sendMessage(
      {
        type: "TURQ_INTERNAL_RESOLVE_DAPP_REQ",
        reqId,
        approved: true,
        result: { signatureHex: "abcd1234" },
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(resolveResp).toEqual({ ok: true });

    const signResp = await signPromise;
    expect(signResp).toEqual({ ok: true, result: { signatureHex: "abcd1234" } });
  });

  it("rejects dApp RPCs with opaque null sender.origin, missing/mismatched sender.origin, or non-zero sender.frameId", async () => {
    const origin = "https://connected.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    const invalidSenders: Array<{ label: string; sender: Record<string, unknown> }> = [
      {
        label: "opaque null sender.origin",
        sender: {
          id: "turq-test-ext",
          frameId: 0,
          origin: "null",
          tab: { id: 31, url: `${origin}/sandboxed` },
        },
      },
      {
        label: "missing sender.origin",
        sender: {
          id: "turq-test-ext",
          frameId: 0,
          tab: { id: 32, url: `${origin}/app` },
        },
      },
      {
        label: "mismatched sender.origin vs sender.tab.url",
        sender: {
          id: "turq-test-ext",
          frameId: 0,
          origin: "https://attacker.example",
          tab: { id: 33, url: `${origin}/app` },
        },
      },
      {
        label: "non-zero sender.frameId (subframe)",
        sender: {
          id: "turq-test-ext",
          frameId: 1,
          origin,
          tab: { id: 34, url: `${origin}/app` },
        },
      },
      {
        label: "missing sender.frameId",
        sender: {
          id: "turq-test-ext",
          origin,
          tab: { id: 35, url: `${origin}/app` },
        },
      },
    ];

    for (const { label, sender } of invalidSenders) {
      const resp = await h.sendMessage(
        { type: "TURQ_DAPP_RPC", method: "turq:get_account", params: {} },
        sender,
      );
      expect(resp, label).toEqual({
        ok: false,
        error: { code: 4100, message: "Turq Wallet only connects to http:// or https:// sites." },
      });
    }

    expect(h.createdWindows).toHaveLength(0);
  });

  it("broadcasts dApp events only to top-level frames (frameId: 0) of matching origins", async () => {
    const origin = "https://dapp.example";
    const h = await createBackgroundHarness({
      connectedOrigins: [origin],
      tabs: [
        { id: 101, url: `${origin}/swap` },
        { id: 102, url: "https://other.example/swap" },
        { id: 103, url: `${origin}/portfolio` },
        { id: 104, url: "chrome-extension://turq-test-ext/wallet.html" },
      ],
    });
    harnesses.push(h);

    await h.sendMessage(
      { type: "TURQ_INTERNAL_DISCONNECT_SITE", origin },
      TRUSTED_EXTENSION_SENDER,
    );

    expect(h.tabsSendMessage).toHaveBeenCalledTimes(2);
    expect(h.tabsSendMessage).toHaveBeenNthCalledWith(
      1,
      101,
      { type: "TURQ_DAPP_EVENT", event: "disconnect", data: { origin } },
      { frameId: 0 },
    );
    expect(h.tabsSendMessage).toHaveBeenNthCalledWith(
      2,
      103,
      { type: "TURQ_DAPP_EVENT", event: "disconnect", data: { origin } },
      { frameId: 0 },
    );
  });

  it("clears sealed seed on manual lock, auto-lock alarm, and browser startup, and never stores seed in local storage", async () => {
    const h = await createBackgroundHarness();
    harnesses.push(h);

    const seed = Array.from({ length: 32 }, (_, i) => (i + 11) & 0xff);
    const seedCopy = () => [...seed];

    // Seal session with seed + publicKeyHex
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    // Seed must live only in storage.session, never storage.local
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    expect(JSON.stringify(h.localStore)).not.toContain("turq_session_envelope_v1");

    const restored = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & {
      unlocked?: boolean;
      passphrase?: string | null;
      signingSeed?: number[] | null;
      publicKeyHex?: string | null;
    };
    expect(restored.ok).toBe(true);
    expect(restored.unlocked).toBe(true);
    expect(restored.passphrase).toBe("strong-passphrase");
    expect(restored.signingSeed).toEqual(seed);
    expect(restored.publicKeyHex).toBe(TEST_IDENTITY.public_key_hex);

    // Touch preserves the sealed seed
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);
    const afterTouch = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { signingSeed?: number[] | null };
    expect(afterTouch.signingSeed).toEqual(seed);

    // 1. Manual lock clears sealed seed and key store
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_CLEAR" }, TRUSTED_EXTENSION_SENDER);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();
    const afterManualLock = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string | null; signingSeed?: unknown };
    expect(afterManualLock.unlocked).toBe(false);
    expect(afterManualLock.passphrase).toBeNull();
    expect(afterManualLock.signingSeed).toBeNull();

    // 2. Auto-lock alarm clears sealed seed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 5,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    h.triggerAlarm("turq-auto-lock");
    await flushMicrotasks(12);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();
    const afterAutoLock = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; signingSeed?: unknown };
    expect(afterAutoLock.unlocked).toBe(false);
    expect(afterAutoLock.signingSeed).toBeNull();

    // 3. Browser startup clears sealed seed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: seedCopy(),
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const afterStartup = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; signingSeed?: unknown };
    expect(afterStartup.unlocked).toBe(false);
    expect(afterStartup.signingSeed).toBeNull();
    expect(await h.sessionKeyStore.get()).toBeNull();
  });

  it("keeps non-extractable keys out of storage.session, rotates keys on set/touch/auto-lock, and survives worker restarts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    try {
      const sharedSessionStore: Record<string, unknown> = {};
      const sharedKeyStore = createMemorySessionKeyStore();

      const h1 = await createBackgroundHarness({
        sessionStore: sharedSessionStore,
        sessionKeyStore: sharedKeyStore,
      });
      harnesses.push(h1);

      const seed = Array.from({ length: 32 }, (_, i) => (i * 3 + 9) & 0xff);
      await h1.sendMessage(
        {
          type: "TURQ_INTERNAL_SESSION_SET",
          passphrase: "worker-restart-pass",
          autoLockMinutes: 15,
          signingSeed: [...seed],
          publicKeyHex: TEST_IDENTITY.public_key_hex,
        },
        TRUSTED_EXTENSION_SENDER,
      );

      // browser.storage.session must never contain raw key material or keyB64
      expect(JSON.stringify(sharedSessionStore)).not.toContain("keyB64");
      const envelope1 = sharedSessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
      expect(envelope1.version).toBe(SEALED_SESSION_ENVELOPE_VERSION);

      const keyAfterSet = await sharedKeyStore.get();
      expect(keyAfterSet).not.toBeNull();
      expect(keyAfterSet?.extractable).toBe(false);
      await expect(crypto.subtle.exportKey("raw", keyAfterSet!)).rejects.toThrow();

      // Simulate MV3 service worker restart: fresh background module reusing storage.session + IndexedDB key store
      const h2 = await createBackgroundHarness({
        sessionStore: sharedSessionStore,
        sessionKeyStore: sharedKeyStore,
      });
      harnesses.push(h2);

      const restoredAfterRestart = (await h2.sendMessage(
        { type: "TURQ_INTERNAL_SESSION_GET" },
        TRUSTED_EXTENSION_SENDER,
      )) as RpcResponse & {
        unlocked?: boolean;
        passphrase?: string | null;
        signingSeed?: number[] | null;
        publicKeyHex?: string | null;
        autoLockMinutes?: number;
      };
      expect(restoredAfterRestart.unlocked).toBe(true);
      expect(restoredAfterRestart.passphrase).toBe("worker-restart-pass");
      expect(restoredAfterRestart.signingSeed).toEqual(seed);
      expect(restoredAfterRestart.publicKeyHex).toBe(TEST_IDENTITY.public_key_hex);
      expect(restoredAfterRestart.autoLockMinutes).toBe(15);

      // Touch after throttle interval rotates the stored CryptoKey and preserves secrets
      vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
      await h2.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);
      const keyAfterTouch = await sharedKeyStore.get();
      expect(keyAfterTouch).not.toBeNull();
      expect(keyAfterTouch).not.toBe(keyAfterSet);
      expect(keyAfterTouch?.extractable).toBe(false);

      // Updating autoLockMinutes rotates the stored CryptoKey and preserves secrets
      await h2.sendMessage(
        { type: "TURQ_INTERNAL_SET_AUTO_LOCK", minutes: 30 },
        TRUSTED_EXTENSION_SENDER,
      );
      const keyAfterAutoLock = await sharedKeyStore.get();
      expect(keyAfterAutoLock).not.toBeNull();
      expect(keyAfterAutoLock).not.toBe(keyAfterTouch);
      expect(keyAfterAutoLock?.extractable).toBe(false);

      const restoredAfterAutoLock = (await h2.sendMessage(
        { type: "TURQ_INTERNAL_SESSION_GET" },
        TRUSTED_EXTENSION_SENDER,
      )) as RpcResponse & {
        unlocked?: boolean;
        passphrase?: string | null;
        signingSeed?: number[] | null;
        publicKeyHex?: string | null;
        autoLockMinutes?: number;
      };
      expect(restoredAfterAutoLock.unlocked).toBe(true);
      expect(restoredAfterAutoLock.passphrase).toBe("worker-restart-pass");
      expect(restoredAfterAutoLock.signingSeed).toEqual(seed);
      expect(restoredAfterAutoLock.publicKeyHex).toBe(TEST_IDENTITY.public_key_hex);
      expect(restoredAfterAutoLock.autoLockMinutes).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears both session envelope and key store on onInstalled, missing key, legacy keyB64 envelope, and tampered metadata", async () => {
    const h = await createBackgroundHarness();
    harnesses.push(h);

    const seed = Array.from({ length: 32 }, (_, i) => (i + 1) & 0xff);
    const seedSession = async () => {
      await h.sendMessage(
        {
          type: "TURQ_INTERNAL_SESSION_SET",
          passphrase: "cleanup-pass",
          autoLockMinutes: 15,
          signingSeed: [...seed],
          publicKeyHex: TEST_IDENTITY.public_key_hex,
        },
        TRUSTED_EXTENSION_SENDER,
      );
      expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
      expect(await h.sessionKeyStore.get()).not.toBeNull();
    };

    // 1. browser.runtime.onInstalled removes both envelope and IndexedDB key
    await seedSession();
    h.triggerInstalled();
    await flushMicrotasks(12);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();

    // 2. Missing key in key store fails closed and deletes the session envelope
    await seedSession();
    await h.sessionKeyStore.clear();
    const afterMissingKey = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string | null };
    expect(afterMissingKey.unlocked).toBe(false);
    expect(afterMissingKey.passphrase).toBeNull();
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();

    // 3. Legacy v2 envelope containing keyB64 is discarded and clears both envelope and key store
    await seedSession();
    const currentEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    h.sessionStore["turq_session_envelope_v1"] = {
      ...currentEnvelope,
      version: 2,
      keyB64: btoa("0123456789abcdef0123456789abcdef"),
    };
    const afterLegacyGet = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean };
    expect(afterLegacyGet.unlocked).toBe(false);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();

    // 3b. Legacy v2 envelope containing keyB64 is also discarded on touch without skipping reseal
    await seedSession();
    const touchLegacyEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    h.sessionStore["turq_session_envelope_v1"] = {
      ...touchLegacyEnvelope,
      version: 2,
      keyB64: btoa("0123456789abcdef0123456789abcdef"),
    };
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();

    // 4. Tampering with ivB64, ciphertextB64, publicKeyHex, or expiresAt wipes both envelope and key store
    const tamperMutations: Array<(env: SealedSessionEnvelope) => SealedSessionEnvelope> = [
      (env) => ({ ...env, ivB64: btoa("123456789012") }),
      (env) => ({ ...env, ciphertextB64: btoa("corrupted-ciphertext-payload-1234") }),
      (env) => ({ ...env, publicKeyHex: "ff".repeat(32) }),
      (env) => ({ ...env, expiresAt: env.expiresAt + 60_000 }),
    ];

    for (const mutate of tamperMutations) {
      await seedSession();
      const env = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
      h.sessionStore["turq_session_envelope_v1"] = mutate(env);

      const resp = (await h.sendMessage(
        { type: "TURQ_INTERNAL_SESSION_GET" },
        TRUSTED_EXTENSION_SENDER,
      )) as RpcResponse & { unlocked?: boolean };
      expect(resp.unlocked).toBe(false);
      expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
      expect(await h.sessionKeyStore.get()).toBeNull();
    }
  });
});

describe("identity mirror deduplication and parallel worker client hydration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("skips redundant browser.storage.local writes when mirrored identity has not changed", async () => {
    const store: Record<string, unknown> = {};
    const localArea = makeStorageArea(store);
    vi.stubGlobal("browser", { storage: { local: localArea } });

    const idA = {
      c_address: TEST_IDENTITY.c_address,
      public_key_hex: TEST_IDENTITY.public_key_hex,
      public_key_sha256_hex: TEST_IDENTITY.public_key_sha256_hex,
      deploy_salt_hex: TEST_IDENTITY.deploy_salt_hex,
      factory_contract_id: TEST_IDENTITY.factory_contract_id,
    };

    await mirrorPublicIdentity(idA);
    expect(localArea.set).toHaveBeenCalledTimes(1);

    // Same identity again: no additional storage.local.set call
    await mirrorPublicIdentity({ ...idA });
    expect(localArea.set).toHaveBeenCalledTimes(1);

    // Changed factory triggers a write
    await mirrorPublicIdentity({ ...idA, factory_contract_id: "CNEWFACTORY" });
    expect(localArea.set).toHaveBeenCalledTimes(2);

    // Clearing removes once; clearing again is a no-op
    await mirrorPublicIdentity(null);
    expect(localArea.remove).toHaveBeenCalledTimes(1);
    await mirrorPublicIdentity(null);
    expect(localArea.remove).toHaveBeenCalledTimes(1);
  });

  it("spawns worker eagerly alongside getBackgroundSession without main-thread fetch or INIT_WASM and clears session on mismatched seed", async () => {
    const localStore: Record<string, unknown> = {};
    const localArea = makeStorageArea(localStore);
    const events: string[] = [];
    const sentMessages: Array<Record<string, unknown>> = [];

    let resolveBgSession!: (val: Record<string, unknown>) => void;
    const bgSessionPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveBgSession = resolve;
    });

    const fetchSpy = vi.fn(() => {
      events.push("fetch_start");
      return Promise.reject(new Error("main-thread WASM fetch should not be called"));
    });

    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("fetch", fetchSpy);

    const seed = Array.from({ length: 32 }, (_, i) => i + 1);
    vi.stubGlobal("browser", {
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://ext${p}`),
        sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
          sentMessages.push(msg);
          if (msg.type === "TURQ_INTERNAL_SESSION_GET") {
            events.push("bg_session_get");
            return bgSessionPromise;
          }
          return { ok: true };
        }),
      },
      storage: { local: localArea },
    });

    const workerMessages: Array<{ type: string }> = [];
    class FakeWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor() {
        events.push("worker_spawn");
      }
      postMessage(msg: { id: string; type: string }, transfer?: Transferable[]) {
        // Mirror real browser Worker.postMessage semantics by detaching transferred ArrayBuffers
        if (transfer && transfer.length > 0) {
          structuredClone(msg, { transfer });
        }
        workerMessages.push({ type: msg.type });
        if (msg.type === "HYDRATE_SESSION") {
          // Simulate mismatched seed rejection leaving worker locked
          this.onmessage?.({
            data: {
              id: msg.id,
              ok: true,
              result: {
                status: "locked",
                identity: TEST_IDENTITY,
                autoLockMinutes: 15,
                wasmVersion: "0.1.0",
              },
            },
          });
        }
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const { ExtensionCryptoWorkerClient } = await import("@/lib/crypto/worker-client");
    const client = new ExtensionCryptoWorkerClient();

    const statusPromise = client.getStatus();
    await flushMicrotasks(4);

    // Worker must be spawned eagerly alongside getBackgroundSession with zero main-thread fetch
    expect(events).toEqual(["worker_spawn", "bg_session_get"]);
    expect(fetchSpy).not.toHaveBeenCalled();

    resolveBgSession({
      ok: true,
      unlocked: true,
      passphrase: "pass",
      signingSeed: [...seed],
      publicKeyHex: TEST_IDENTITY.public_key_hex,
      autoLockMinutes: 15,
    });
    const snap = await statusPromise;

    expect(snap.status).toBe("locked");
    expect(fetchSpy).not.toHaveBeenCalled();
    // Direct HYDRATE_SESSION without INIT_WASM or a separate GET_STATUS RPC
    expect(workerMessages.map((m) => m.type)).toEqual(["HYDRATE_SESSION"]);
    // Failed hydration must clear the invalid background session envelope
    expect(sentMessages.some((m) => m.type === "TURQ_INTERNAL_SESSION_CLEAR")).toBe(true);
  });

  it("posts UNLOCK_VAULT while getBackgroundSession is still pending, applies bg.autoLockMinutes, and zeroes seeds", async () => {
    const localStore: Record<string, unknown> = {};
    const localArea = makeStorageArea(localStore);
    const events: string[] = [];
    const sentMessages: Array<Record<string, unknown>> = [];

    let resolveBgSession!: (val: Record<string, unknown>) => void;
    const bgSessionPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveBgSession = resolve;
    });

    let resolveWorkerUnlock!: () => void;
    const workerUnlockGate = new Promise<void>((resolve) => {
      resolveWorkerUnlock = resolve;
    });

    const unlockSeed = new Uint8Array(32).fill(0x5a);
    const workerMessages: Array<{ type: string; minutes?: number }> = [];

    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("browser", {
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://ext${p}`),
        sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
          sentMessages.push(msg);
          if (msg.type === "TURQ_INTERNAL_SESSION_GET") {
            events.push("bg_session_get");
            return bgSessionPromise;
          }
          return { ok: true };
        }),
      },
      storage: { local: localArea },
    });

    class FakeWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(msg: { id: string; type: string; minutes?: number }) {
        workerMessages.push({ type: msg.type, minutes: msg.minutes });
        if (msg.type === "UNLOCK_VAULT") {
          events.push("unlock_vault_posted");
          void workerUnlockGate.then(() => {
            this.onmessage?.({
              data: {
                id: msg.id,
                ok: true,
                result: {
                  status: "unlocked",
                  identity: TEST_IDENTITY,
                  autoLockMinutes: 15,
                  wasmVersion: "0.1.0",
                  signingSeed: unlockSeed,
                },
              },
            });
          });
        } else if (msg.type === "SET_AUTO_LOCK_MINUTES") {
          this.onmessage?.({
            data: {
              id: msg.id,
              ok: true,
              result: {
                status: "unlocked",
                identity: TEST_IDENTITY,
                autoLockMinutes: msg.minutes ?? 15,
                wasmVersion: "0.1.0",
              },
            },
          });
        }
      }
    }
    vi.stubGlobal("Worker", FakeWorker);

    const { ExtensionCryptoWorkerClient } = await import("@/lib/crypto/worker-client");
    const client = new ExtensionCryptoWorkerClient();

    const unlockPromise = client.unlockVault("secret-pass");
    await flushMicrotasks(4);

    // UNLOCK_VAULT must be dispatched while getBackgroundSession is still pending
    expect(events).toEqual(["unlock_vault_posted", "bg_session_get"]);

    resolveWorkerUnlock();
    resolveBgSession({
      ok: true,
      unlocked: true,
      passphrase: "old",
      signingSeed: Array.from({ length: 32 }, (_, i) => i + 1),
      publicKeyHex: TEST_IDENTITY.public_key_hex,
      autoLockMinutes: 45,
    });

    const snap = await unlockPromise;
    expect(snap.status).toBe("unlocked");
    expect(snap.autoLockMinutes).toBe(45);
    expect(workerMessages).toEqual([
      { type: "UNLOCK_VAULT", minutes: undefined },
      { type: "SET_AUTO_LOCK_MINUTES", minutes: 45 },
    ]);
    const setMsg = sentMessages.find((m) => m.type === "TURQ_INTERNAL_SESSION_SET");
    expect(setMsg).toBeDefined();
    expect(setMsg?.autoLockMinutes).toBe(45);
    expect(setMsg?.publicKeyHex).toBe(TEST_IDENTITY.public_key_hex);
    expect(unlockSeed.every((b) => b === 0)).toBe(true);
  });

  it("zeroes bg.signingSeed when UNLOCK_VAULT rejects and zeroes res.signingSeed when getBackgroundSession rejects", async () => {
    vi.stubGlobal("window", globalThis);
    const localStore: Record<string, unknown> = {};
    const localArea = makeStorageArea(localStore);
    vi.stubGlobal("browser", {
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://ext${p}`),
        sendMessage: vi.fn(async () => ({ ok: true })),
      },
      storage: { local: localArea },
    });

    try {
      // Case 1: UNLOCK_VAULT rejects while getBackgroundSession resolves with a signingSeed
      vi.resetModules();
      const bgSigningSeed = new Uint8Array(32).fill(0xab);
      let resolveBg!: (val: {
        unlocked: boolean;
        passphrase: string | null;
        signingSeed: Uint8Array | null;
        publicKeyHex: string | null;
        autoLockMinutes: number;
      }) => void;
      const bgPromise = new Promise<{
        unlocked: boolean;
        passphrase: string | null;
        signingSeed: Uint8Array | null;
        publicKeyHex: string | null;
        autoLockMinutes: number;
      }>((resolve) => {
        resolveBg = resolve;
      });
      const events: string[] = [];

      vi.doMock("@/lib/extension-bridge", async () => {
        const actual =
          await vi.importActual<typeof import("@/lib/extension-bridge")>("@/lib/extension-bridge");
        return {
          ...actual,
          getBackgroundSession: vi.fn(() => {
            events.push("bg_session_get");
            return bgPromise;
          }),
        };
      });

      class RejectingUnlockWorker {
        onmessage: ((ev: { data: unknown }) => void) | null = null;
        onerror: ((ev: unknown) => void) | null = null;
        postMessage(msg: { id: string; type: string }) {
          if (msg.type === "UNLOCK_VAULT") {
            events.push("unlock_vault_posted");
            queueMicrotask(() => {
              this.onmessage?.({
                data: { id: msg.id, ok: false, error: "Invalid passphrase" },
              });
            });
          }
        }
      }
      vi.stubGlobal("Worker", RejectingUnlockWorker);

      const { ExtensionCryptoWorkerClient: ClientCase1 } =
        await import("@/lib/crypto/worker-client");
      const client1 = new ClientCase1();
      const unlockRejectPromise = client1.unlockVault("wrong-pass");
      await flushMicrotasks(4);

      expect(events).toEqual(["unlock_vault_posted", "bg_session_get"]);

      resolveBg({
        unlocked: true,
        passphrase: "old",
        signingSeed: bgSigningSeed,
        publicKeyHex: TEST_IDENTITY.public_key_hex,
        autoLockMinutes: 30,
      });

      await expect(unlockRejectPromise).rejects.toThrow("Invalid passphrase");
      expect(bgSigningSeed.every((b) => b === 0)).toBe(true);

      // Case 2: getBackgroundSession rejects while UNLOCK_VAULT resolves with a signingSeed
      vi.resetModules();
      const resSigningSeed = new Uint8Array(32).fill(0xcd);
      vi.doMock("@/lib/extension-bridge", async () => {
        const actual =
          await vi.importActual<typeof import("@/lib/extension-bridge")>("@/lib/extension-bridge");
        return {
          ...actual,
          getBackgroundSession: vi.fn(() => Promise.reject(new Error("Background IPC failed"))),
        };
      });

      class ResolvingUnlockWorker {
        onmessage: ((ev: { data: unknown }) => void) | null = null;
        onerror: ((ev: unknown) => void) | null = null;
        postMessage(msg: { id: string; type: string }) {
          if (msg.type === "UNLOCK_VAULT") {
            queueMicrotask(() => {
              this.onmessage?.({
                data: {
                  id: msg.id,
                  ok: true,
                  result: {
                    status: "unlocked",
                    identity: TEST_IDENTITY,
                    autoLockMinutes: 15,
                    wasmVersion: "0.1.0",
                    signingSeed: resSigningSeed,
                  },
                },
              });
            });
          }
        }
      }
      vi.stubGlobal("Worker", ResolvingUnlockWorker);

      const { ExtensionCryptoWorkerClient: ClientCase2 } =
        await import("@/lib/crypto/worker-client");
      const client2 = new ClientCase2();
      await expect(client2.unlockVault("secret-pass")).rejects.toThrow("Background IPC failed");
      expect(resSigningSeed.every((b) => b === 0)).toBe(true);
    } finally {
      vi.doUnmock("@/lib/extension-bridge");
      vi.resetModules();
    }
  });

  it("overlaps UNLOCK_VAULT and getBackgroundSession latency instead of summing sequentially", async () => {
    vi.useFakeTimers();
    const BG_IPC_DELAY_MS = 100;
    const UNLOCK_DELAY_MS = 100;
    const localStore: Record<string, unknown> = {};
    const localArea = makeStorageArea(localStore);

    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("browser", {
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://ext${p}`),
        sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
          if (msg.type === "TURQ_INTERNAL_SESSION_GET") {
            await new Promise((resolve) => setTimeout(resolve, BG_IPC_DELAY_MS));
            return {
              ok: true,
              unlocked: false,
              passphrase: null,
              signingSeed: null,
              publicKeyHex: null,
              autoLockMinutes: 25,
            };
          }
          return { ok: true };
        }),
      },
      storage: { local: localArea },
    });

    class DelayedUnlockWorker {
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(msg: { id: string; type: string; minutes?: number }) {
        if (msg.type === "UNLOCK_VAULT") {
          setTimeout(() => {
            this.onmessage?.({
              data: {
                id: msg.id,
                ok: true,
                result: {
                  status: "unlocked",
                  identity: TEST_IDENTITY,
                  autoLockMinutes: 15,
                  wasmVersion: "0.1.0",
                  signingSeed: new Uint8Array(32).fill(0x11),
                },
              },
            });
          }, UNLOCK_DELAY_MS);
        } else if (msg.type === "SET_AUTO_LOCK_MINUTES") {
          this.onmessage?.({
            data: {
              id: msg.id,
              ok: true,
              result: {
                status: "unlocked",
                identity: TEST_IDENTITY,
                autoLockMinutes: msg.minutes ?? 15,
                wasmVersion: "0.1.0",
              },
            },
          });
        }
      }
    }
    vi.stubGlobal("Worker", DelayedUnlockWorker);

    try {
      const { ExtensionCryptoWorkerClient } = await import("@/lib/crypto/worker-client");
      const client = new ExtensionCryptoWorkerClient();
      const startedAt = Date.now();
      const unlockPromise = client.unlockVault("secret-pass");
      await vi.advanceTimersByTimeAsync(Math.max(BG_IPC_DELAY_MS, UNLOCK_DELAY_MS));
      const snap = await unlockPromise;
      const elapsed = Date.now() - startedAt;

      expect(snap.status).toBe("unlocked");
      expect(snap.autoLockMinutes).toBe(25);
      // Overlapped execution finishes in max(bg, unlock) rather than bg + unlock
      expect(elapsed).toBe(Math.max(BG_IPC_DELAY_MS, UNLOCK_DELAY_MS));
      expect(elapsed).toBeLessThan(BG_IPC_DELAY_MS + UNLOCK_DELAY_MS);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("session touch throttling, reseal gating, and mutation serialization", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("coalesces concurrent client touches, throttles within 15s, retries after failure, and syncs lifecycle timestamps", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    vi.resetModules();

    let resolveFirstTouch!: (val: { ok: boolean }) => void;
    let failNextTouch = false;
    const sendMessage = vi.fn((msg: { type: string }) => {
      if (msg.type === "TURQ_INTERNAL_SESSION_TOUCH") {
        if (failNextTouch) {
          failNextTouch = false;
          return Promise.reject(new Error("service worker reloading"));
        }
        if (sendMessage.mock.calls.length === 1) {
          return new Promise<{ ok: boolean }>((resolve) => {
            resolveFirstTouch = resolve;
          });
        }
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal("browser", {
      runtime: { sendMessage },
    });

    const bridge = await import("@/lib/extension-bridge");

    // Concurrent signing burst shares one in-flight touch message
    const burst = Promise.all([
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
      bridge.touchBackgroundSession(),
    ]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "TURQ_INTERNAL_SESSION_TOUCH" });

    resolveFirstTouch({ ok: true });
    await burst;

    // Calls within the 15s interval are skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS - 1);
    await Promise.all([bridge.touchBackgroundSession(), bridge.touchBackgroundSession()]);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // At 15s boundary, transient failure does not update timestamp so next call retries
    vi.advanceTimersByTime(1);
    failNextTouch = true;
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(2);

    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(3);

    // setBackgroundUnlockedSession updates timestamp so immediate touch is skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await bridge.setBackgroundUnlockedSession("pass", 15);
    expect(sendMessage).toHaveBeenCalledTimes(4);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(4);

    // setBackgroundAutoLockMinutes updates timestamp so immediate touch is skipped
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await bridge.setBackgroundAutoLockMinutes(10);
    expect(sendMessage).toHaveBeenCalledTimes(5);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(5);

    // clearBackgroundSession resets timestamp so next touch sends immediately
    await bridge.clearBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(6);
    await bridge.touchBackgroundSession();
    expect(sendMessage).toHaveBeenCalledTimes(7);
  });

  it("throttles background touch resealing to at most once per 15s interval and skips local storage writes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    const seed = Array.from({ length: 32 }, (_, i) => (i + 5) & 0xff);
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "strong-passphrase",
        autoLockMinutes: 15,
        signingSeed: [...seed],
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    const initialEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    expect(initialEnvelope).toBeDefined();

    h.localArea.set.mockClear();
    h.sessionArea.set.mockClear();
    h.alarmsCreate.mockClear();
    h.alarmsClear.mockClear();

    // Parallel touch burst within 15s performs zero reseals, storage writes, or alarm resets
    await Promise.all(
      Array.from({ length: 5 }, () =>
        h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER),
      ),
    );
    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(0);

    // After 15s, a parallel burst of 5 touches reseals exactly once and never writes local storage
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER),
      ),
    );

    expect(h.sessionArea.set).toHaveBeenCalledTimes(1);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(1);
    expect(h.alarmsCreate).toHaveBeenCalledWith("turq-auto-lock", { delayInMinutes: 15 });

    const resealedEnvelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    expect(resealedEnvelope.expiresAt).toBe(
      initialEnvelope.expiresAt + SESSION_TOUCH_MIN_INTERVAL_MS,
    );

    const restored = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string; signingSeed?: number[] };
    expect(restored.unlocked).toBe(true);
    expect(restored.passphrase).toBe("strong-passphrase");
    expect(restored.signingSeed).toEqual(seed);
  });

  it("skips resealing for never-expiring sessions when autoLockMinutes and expiresAt are both 0", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "never-lock-pass",
        autoLockMinutes: 0,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    h.localArea.set.mockClear();
    h.sessionArea.set.mockClear();
    h.alarmsCreate.mockClear();

    vi.advanceTimersByTime(60_000);
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.localArea.set).toHaveBeenCalledTimes(0);
    expect(h.alarmsCreate).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeDefined();
  });

  it("fails and clears storage on expired or AAD-tampered future expiresAt envelopes during touch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    // 1. Expired envelope is cleared instead of resealed
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "expiring-pass",
        autoLockMinutes: 1,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    h.sessionArea.set.mockClear();
    vi.advanceTimersByTime(60_000);
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();

    // 2. Tampered future expiresAt bypasses skip gate, fails AAD verification, and clears storage
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "tamper-test-pass",
        autoLockMinutes: 15,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    const envelope = h.sessionStore["turq_session_envelope_v1"] as SealedSessionEnvelope;
    h.sessionStore["turq_session_envelope_v1"] = {
      ...envelope,
      expiresAt: envelope.expiresAt + 60_000,
    };

    h.sessionArea.set.mockClear();
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);

    expect(h.sessionArea.set).toHaveBeenCalledTimes(0);
    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(await h.sessionKeyStore.get()).toBeNull();
  });

  it("serializes queued clear behind an in-flight touch so a locked session is never resurrected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const h = await createBackgroundHarness();
    harnesses.push(h);

    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "race-pass",
        autoLockMinutes: 15,
      },
      TRUSTED_EXTENSION_SENDER,
    );

    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);

    // Pause the session storage write triggered by the first touch
    let signalTouchWriteStarted!: () => void;
    const touchWriteStarted = new Promise<void>((resolve) => {
      signalTouchWriteStarted = resolve;
    });
    let releaseTouchWrite!: () => void;
    const origSet = h.sessionArea.set.getMockImplementation()!;
    h.sessionArea.set.mockImplementationOnce(async (items: Record<string, unknown>) => {
      signalTouchWriteStarted();
      await new Promise<void>((resolve) => {
        releaseTouchWrite = resolve;
      });
      await origSet(items);
    });

    const touchBeforeClear = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_TOUCH" },
      TRUSTED_EXTENSION_SENDER,
    );
    const clearPromise = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_CLEAR" },
      TRUSTED_EXTENSION_SENDER,
    );
    const touchAfterClear = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_TOUCH" },
      TRUSTED_EXTENSION_SENDER,
    );

    await touchWriteStarted;
    releaseTouchWrite();
    await Promise.all([touchBeforeClear, clearPromise, touchAfterClear]);

    expect(h.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    const state = (await h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string | null };
    expect(state.unlocked).toBe(false);
    expect(state.passphrase).toBeNull();
  });

  it("reads local and session storage in parallel when locked and avoids IndexedDB opens/transactions across locked reads, warm views, and touch reseals", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);

    const fakeIdb = createInstrumentedFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeIdb.indexedDB);

    const idbStore = createIndexedDbSessionKeyStore();
    const h = await createBackgroundHarness({ sessionKeyStore: idbStore });
    harnesses.push(h);

    // 1. Locked TURQ_INTERNAL_SESSION_GET runs local.get and session.get in parallel
    //    and triggers 0 sessionKeyStore.clear(), 0 indexedDB.open, and 0 IndexedDB transactions
    let releaseLocalGet!: () => void;
    const origLocalGet = h.localArea.get.getMockImplementation()!;
    h.localArea.get.mockImplementationOnce(async (key?: string | string[] | null) => {
      await new Promise<void>((resolve) => {
        releaseLocalGet = resolve;
      });
      return origLocalGet(key);
    });

    const lockedGetPromise = h.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    );
    await flushMicrotasks();

    // session.get must already have been started while local.get is still pending
    expect(h.localArea.get).toHaveBeenCalledTimes(1);
    expect(h.sessionArea.get).toHaveBeenCalledTimes(1);

    releaseLocalGet();
    const lockedResp = (await lockedGetPromise) as RpcResponse & { unlocked?: boolean };
    expect(lockedResp.unlocked).toBe(false);
    expect(h.sessionKeyStore.clear).toHaveBeenCalledTimes(0);
    expect(h.sessionKeyStore.get).toHaveBeenCalledTimes(0);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // 2. Unlocking persists the non-extractable key once (1 open, 1 readwrite tx)
    const seed = Array.from({ length: 32 }, (_, i) => (i * 5 + 1) & 0xff);
    await h.sendMessage(
      {
        type: "TURQ_INTERNAL_SESSION_SET",
        passphrase: "warm-cache-pass",
        autoLockMinutes: 15,
        signingSeed: [...seed],
        publicKeyHex: TEST_IDENTITY.public_key_hex,
      },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);

    // 3. Warm unlocked TURQ_INTERNAL_SESSION_GET burst across 5 views performs 0 opens and 0 transactions
    fakeIdb.resetCounts();
    const viewResponses = (await Promise.all(
      Array.from({ length: 5 }, () =>
        h.sendMessage({ type: "TURQ_INTERNAL_SESSION_GET" }, TRUSTED_EXTENSION_SENDER),
      ),
    )) as Array<RpcResponse & { unlocked?: boolean; passphrase?: string; signingSeed?: number[] }>;
    for (const resp of viewResponses) {
      expect(resp.unlocked).toBe(true);
      expect(resp.passphrase).toBe("warm-cache-pass");
      expect(resp.signingSeed).toEqual(seed);
    }
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // 4. Warm TURQ_INTERNAL_SESSION_TOUCH reseal performs 0 opens and 1 readwrite transaction
    fakeIdb.resetCounts();
    vi.advanceTimersByTime(SESSION_TOUCH_MIN_INTERVAL_MS);
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_TOUCH" }, TRUSTED_EXTENSION_SENDER);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);

    // 5. Cold service worker restart with a fresh key store loads the persisted key in 1 open + 1 readonly tx,
    //    and subsequent views use the cached key with 0 opens + 0 transactions
    const restartedStore = createIndexedDbSessionKeyStore();
    const hRestarted = await createBackgroundHarness({
      sessionStore: h.sessionStore,
      sessionKeyStore: restartedStore,
    });
    harnesses.push(hRestarted);

    fakeIdb.resetCounts();
    const coldResp = (await hRestarted.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string; signingSeed?: number[] };
    expect(coldResp.unlocked).toBe(true);
    expect(coldResp.passphrase).toBe("warm-cache-pass");
    expect(coldResp.signingSeed).toEqual(seed);
    expect(fakeIdb.open).toHaveBeenCalledTimes(1);
    expect(fakeIdb.transactionModes).toEqual(["readonly"]);

    fakeIdb.resetCounts();
    const warmAfterRestart = (await hRestarted.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean; passphrase?: string };
    expect(warmAfterRestart.unlocked).toBe(true);
    expect(warmAfterRestart.passphrase).toBe("warm-cache-pass");
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual([]);

    // 6. Expired envelope still removes SESSION_ENVELOPE_KEY and clears the IndexedDB key
    fakeIdb.resetCounts();
    vi.advanceTimersByTime(15 * 60_000);
    const expiredResp = (await hRestarted.sendMessage(
      { type: "TURQ_INTERNAL_SESSION_GET" },
      TRUSTED_EXTENSION_SENDER,
    )) as RpcResponse & { unlocked?: boolean };
    expect(expiredResp.unlocked).toBe(false);
    expect(hRestarted.sessionStore["turq_session_envelope_v1"]).toBeUndefined();
    expect(hRestarted.sessionKeyStore.clear).toHaveBeenCalledTimes(1);
    expect(fakeIdb.open).toHaveBeenCalledTimes(0);
    expect(fakeIdb.transactionModes).toEqual(["readwrite"]);
    expect(fakeIdb.records.has("active")).toBe(false);
  });
});

describe("background badge alarm removal and event-driven badge sync", () => {
  const harnesses: BackgroundHarness[] = [];

  afterEach(() => {
    for (const h of harnesses) {
      h.closeAllOpenWindows();
    }
    harnesses.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("never schedules a periodic badge poll alarm and performs zero storage reads or AES-GCM decryptions on startup", async () => {
    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt");
    const h = await createBackgroundHarness();
    harnesses.push(h);
    await flushMicrotasks();

    expect(h.alarmsCreate).not.toHaveBeenCalled();
    expect(h.sessionArea.get).not.toHaveBeenCalled();
    expect(h.localArea.get).not.toHaveBeenCalled();
    expect(decryptSpy).not.toHaveBeenCalled();

    // A stray legacy badge poll alarm firing does nothing
    h.triggerAlarm("turq-badge-poll");
    await flushMicrotasks();
    expect(h.sessionArea.get).not.toHaveBeenCalled();
    expect(h.localArea.get).not.toHaveBeenCalled();
    expect(decryptSpy).not.toHaveBeenCalled();
  });

  it("clears the legacy turq-badge-poll alarm on install/update and browser startup", async () => {
    const h = await createBackgroundHarness();
    harnesses.push(h);

    h.alarmsClear.mockClear();
    h.triggerInstalled();
    await flushMicrotasks();
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-badge-poll");
    expect(h.alarmsCreate).not.toHaveBeenCalled();
    expect(h.sessionArea.get).not.toHaveBeenCalled();

    h.alarmsClear.mockClear();
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-badge-poll");
    expect(h.alarmsClear).toHaveBeenCalledWith("turq-auto-lock");
    expect(h.alarmsCreate).not.toHaveBeenCalled();
  });

  it("syncs badge counts via TURQ_INTERNAL_SYNC_BADGE and dApp popups, and clears on lock, auto-lock, and startup", async () => {
    const origin = "https://badge-sync.example";
    const h = await createBackgroundHarness({ connectedOrigins: [origin] });
    harnesses.push(h);

    // Sync server pending count to 3
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 3 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "3" });

    // Queuing a dApp approval popup adds waitingDappRequests.size (3 + 1 = 4)
    const signPromise = h.sendMessage(
      { type: "TURQ_DAPP_RPC", method: "turq:sign_message", params: { message: "badge-test" } },
      makeDappSender(21, `${origin}/sign`),
    );
    await flushMicrotasks();
    expect(h.createdWindows).toHaveLength(1);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "4" });

    // Closing the popup drops badge back to server count (3)
    h.closeWindow(h.createdWindows[0]!.id);
    await signPromise;
    await flushMicrotasks();
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "3" });

    // Manual lock clears server pending count and badge
    await h.sendMessage({ type: "TURQ_INTERNAL_SESSION_CLEAR" }, TRUSTED_EXTENSION_SENDER);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // Auto-lock alarm clears server pending count and badge
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 2 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "2" });
    h.triggerAlarm("turq-auto-lock");
    await flushMicrotasks(12);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // Browser startup clears server pending count and badge
    await h.sendMessage(
      { type: "TURQ_INTERNAL_SYNC_BADGE", pendingApprovalsCount: 5 },
      TRUSTED_EXTENSION_SENDER,
    );
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "5" });
    h.triggerStartup();
    await flushMicrotasks(12);
    expect(h.actionSetBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });
});

describe("content and inpage postMessage origin enforcement", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function loadContentScript(options: {
    origin: string;
    contentType?: string;
    runtimeSendMessage?: ReturnType<typeof vi.fn>;
  }) {
    vi.resetModules();

    const windowListeners: Array<(event: unknown) => void> = [];
    const runtimeListeners: Array<(message: unknown) => void> = [];
    const postMessage = vi.fn();
    const injectScript = vi.fn(async () => {});
    const runtimeSendMessage = options.runtimeSendMessage ?? vi.fn(async () => ({ ok: true }));

    const mockWindow = {
      location: { origin: options.origin },
      addEventListener: vi.fn((type: string, fn: (event: unknown) => void) => {
        if (type === "message") {
          windowListeners.push(fn);
        }
      }),
      postMessage,
    };

    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", { contentType: options.contentType ?? "text/html" });
    vi.stubGlobal("injectScript", injectScript);
    vi.stubGlobal("browser", {
      runtime: {
        sendMessage: runtimeSendMessage,
        onMessage: {
          addListener: vi.fn((fn: (message: unknown) => void) => {
            runtimeListeners.push(fn);
          }),
        },
      },
    });
    vi.stubGlobal("defineContentScript", (def: { main: () => Promise<void> }) => def);

    const mod = await import("@/entrypoints/content");
    await (mod.default.main as () => Promise<void>)();

    return {
      mockWindow,
      windowListeners,
      runtimeListeners,
      postMessage,
      injectScript,
      runtimeSendMessage,
    };
  }

  async function loadInpageScript(origin: string, options?: { isSubframe?: boolean }) {
    vi.resetModules();

    const windowListeners: Array<(event: unknown) => void> = [];
    const requestProviderListeners: Array<(event: unknown) => void> = [];
    const postMessage = vi.fn();
    const dispatchEvent = vi.fn();

    const mockWindow: Record<string, unknown> = {
      location: { origin },
      addEventListener: vi.fn((type: string, fn: (event: unknown) => void) => {
        if (type === "message") {
          windowListeners.push(fn);
        } else if (type === "sep0060:requestProvider") {
          requestProviderListeners.push(fn);
        }
      }),
      postMessage,
      dispatchEvent,
    };
    mockWindow.top = options?.isSubframe ? {} : mockWindow;

    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", { title: "Test dApp" });
    vi.stubGlobal(
      "CustomEvent",
      class FakeCustomEvent {
        type: string;
        detail: unknown;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail ?? null;
        }
      },
    );
    vi.stubGlobal("defineUnlistedScript", (fn: () => void) => {
      fn();
      return fn;
    });

    await import("@/entrypoints/inpage");

    const turq = mockWindow.turq as {
      request: <T = unknown>(args: {
        method: string;
        params?: Record<string, unknown>;
      }) => Promise<T>;
      on: (event: string, listener: (payload: unknown) => void) => void;
    };

    const replyToLastPost = (
      handler: (msg: { id: string; method: string; params: Record<string, unknown> }) => {
        ok: boolean;
        result?: unknown;
        error?: { code?: number; message?: string };
      },
    ) => {
      const lastCall = postMessage.mock.calls[postMessage.mock.calls.length - 1] as
        [{ id: string; method: string; params: Record<string, unknown> }, string] | undefined;
      if (!lastCall) throw new Error("No postMessage call to reply to");
      const [msg] = lastCall;
      const resp = handler(msg);
      windowListeners[0]!({
        source: mockWindow,
        origin,
        data: {
          channel: "turq:content->inpage",
          id: msg.id,
          ok: resp.ok,
          result: resp.result,
          error: resp.error,
        },
      });
    };

    return {
      mockWindow,
      windowListeners,
      requestProviderListeners,
      postMessage,
      dispatchEvent,
      turq,
      replyToLastPost,
    };
  }

  it("content.ts exits early on opaque null or non-HTTP(S) origins without injecting inpage.js or listeners", async () => {
    for (const invalidOrigin of ["null", "file://", "chrome-extension://abcdef"]) {
      const env = await loadContentScript({ origin: invalidOrigin });
      expect(env.injectScript).not.toHaveBeenCalled();
      expect(env.windowListeners).toHaveLength(0);
      expect(env.runtimeListeners).toHaveLength(0);
      expect(env.postMessage).not.toHaveBeenCalled();
    }
  });

  it("content.ts ignores mismatched event.origin and uses explicit expectedOrigin for RPC replies and events", async () => {
    const expectedOrigin = "https://dapp.example";
    const runtimeSendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, result: { connected: true } })
      .mockRejectedValueOnce(new Error("worker unavailable"));

    const env = await loadContentScript({
      origin: expectedOrigin,
      runtimeSendMessage,
    });

    expect(env.injectScript).toHaveBeenCalledWith("/inpage.js");
    expect(env.windowListeners).toHaveLength(1);
    expect(env.runtimeListeners).toHaveLength(1);

    const onWindowMessage = env.windowListeners[0]!;
    const onRuntimeMessage = env.runtimeListeners[0]!;

    // Mismatched or opaque origins are ignored completely
    onWindowMessage({
      source: env.mockWindow,
      origin: "https://evil.example",
      data: { channel: "turq:inpage->content", id: "req_1", method: "turq:is_connected" },
    });
    onWindowMessage({
      source: env.mockWindow,
      origin: "null",
      data: { channel: "turq:inpage->content", id: "req_2", method: "turq:is_connected" },
    });
    expect(runtimeSendMessage).not.toHaveBeenCalled();
    expect(env.postMessage).not.toHaveBeenCalled();

    // Matching origin forwards RPC and replies with exact expectedOrigin (never "*")
    onWindowMessage({
      source: env.mockWindow,
      origin: expectedOrigin,
      data: { channel: "turq:inpage->content", id: "req_ok", method: "turq:is_connected" },
    });
    await flushMicrotasks();
    expect(env.postMessage).toHaveBeenNthCalledWith(
      1,
      {
        channel: "turq:content->inpage",
        id: "req_ok",
        ok: true,
        result: { connected: true },
        error: undefined,
      },
      expectedOrigin,
    );

    // Runtime rejection also replies with exact expectedOrigin (never "*")
    onWindowMessage({
      source: env.mockWindow,
      origin: expectedOrigin,
      data: { channel: "turq:inpage->content", id: "req_err", method: "turq:get_account" },
    });
    await flushMicrotasks();
    expect(env.postMessage).toHaveBeenNthCalledWith(
      2,
      {
        channel: "turq:content->inpage",
        id: "req_err",
        ok: false,
        error: { code: -32603, message: "worker unavailable" },
      },
      expectedOrigin,
    );

    // TURQ_DAPP_EVENT relay uses exact expectedOrigin (never "*")
    onRuntimeMessage({
      type: "TURQ_DAPP_EVENT",
      event: "disconnect",
      data: { origin: expectedOrigin },
    });
    expect(env.postMessage).toHaveBeenNthCalledWith(
      3,
      {
        channel: "turq:content->inpage:event",
        event: "disconnect",
        data: { origin: expectedOrigin },
      },
      expectedOrigin,
    );
  });

  it("inpage.ts rejects sendRequest on opaque null origins without calling postMessage", async () => {
    const env = await loadInpageScript("null");
    const listener = vi.fn();
    env.turq.on("disconnect", listener);

    await expect(env.turq.request({ method: "turq:is_connected" })).rejects.toMatchObject({
      code: 4100,
    });
    expect(env.postMessage).not.toHaveBeenCalled();

    // Incoming events are also ignored when document origin is opaque
    env.windowListeners[0]!({
      source: env.mockWindow,
      origin: "null",
      data: { channel: "turq:content->inpage:event", event: "disconnect", data: {} },
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it("inpage.ts passes explicit expectedOrigin and ignores messages with mismatched event.origin", async () => {
    const expectedOrigin = "https://dapp.example";
    const env = await loadInpageScript(expectedOrigin);
    const eventListener = vi.fn();
    env.turq.on("accountsChanged", eventListener);

    const pendingPromise = env.turq.request<{ connected: boolean }>({
      method: "turq:is_connected",
    });

    expect(env.postMessage).toHaveBeenCalledTimes(1);
    const [postedPayload, postedTargetOrigin] = env.postMessage.mock.calls[0] as [
      { channel: string; id: string; method: string },
      string,
    ];
    expect(postedPayload.channel).toBe("turq:inpage->content");
    expect(postedTargetOrigin).toBe(expectedOrigin);

    const onWindowMessage = env.windowListeners[0]!;

    // Mismatched origins must not resolve pending RPC or trigger event listeners
    onWindowMessage({
      source: env.mockWindow,
      origin: "https://evil.example",
      data: {
        channel: "turq:content->inpage",
        id: postedPayload.id,
        ok: true,
        result: { connected: false },
      },
    });
    onWindowMessage({
      source: env.mockWindow,
      origin: "null",
      data: {
        channel: "turq:content->inpage:event",
        event: "accountsChanged",
        data: { cAddress: "CSPOOFED" },
      },
    });
    expect(eventListener).not.toHaveBeenCalled();

    // Matching origin resolves the pending RPC and delivers events
    onWindowMessage({
      source: env.mockWindow,
      origin: expectedOrigin,
      data: {
        channel: "turq:content->inpage",
        id: postedPayload.id,
        ok: true,
        result: { connected: true },
      },
    });
    onWindowMessage({
      source: env.mockWindow,
      origin: expectedOrigin,
      data: {
        channel: "turq:content->inpage:event",
        event: "accountsChanged",
        data: { cAddress: "CVALID" },
      },
    });

    await expect(pendingPromise).resolves.toEqual({ connected: true });
    expect(eventListener).toHaveBeenCalledTimes(1);
    expect(eventListener).toHaveBeenCalledWith({ cAddress: "CVALID" });
  });

  it("inpage.ts announces a frozen SEP-60 provider on top-level HTTP(S) origins and re-announces identically", async () => {
    const env = await loadInpageScript("https://dapp.example");
    const announcedEvents = env.dispatchEvent.mock.calls
      .map((call) => call[0] as { type: string; detail?: unknown })
      .filter((ev) => ev.type === "sep0060:announceProvider");

    expect(announcedEvents).toHaveLength(1);
    const detail = announcedEvents[0]!.detail as {
      info: { uuid: string; name: string; icon: string; rdns: string; version: string };
      provider: Record<string, unknown>;
    };
    expect(Object.isFrozen(detail)).toBe(true);
    expect(Object.isFrozen(detail.info)).toBe(true);
    expect(Object.isFrozen(detail.provider)).toBe(true);
    expect(detail.info.name).toBe("Turq Wallet");
    expect(detail.info.rdns).toBe("xyz.turqwallet");
    expect(detail.info.icon).toBe(TURQ_WALLET_ICON_DATA_URI);
    const expectedPng = fs.readFileSync(path.resolve(__dirname, "../public/icon/96.png"));
    expect(
      Buffer.from(detail.info.icon.slice("data:image/png;base64,".length), "base64").equals(
        expectedPng,
      ),
    ).toBe(true);
    expect(detail.info.uuid.length).toBeGreaterThan(8);

    // Re-announce on sep0060:requestProvider returns the exact same uuid and provider reference
    expect(env.requestProviderListeners).toHaveLength(1);
    env.requestProviderListeners[0]!({ type: "sep0060:requestProvider" });

    const allAnnounced = env.dispatchEvent.mock.calls
      .map((call) => call[0] as { type: string; detail?: unknown })
      .filter((ev) => ev.type === "sep0060:announceProvider");
    expect(allAnnounced).toHaveLength(2);
    const secondDetail = allAnnounced[1]!.detail as typeof detail;
    expect(secondDetail.info.uuid).toBe(detail.info.uuid);
    expect(secondDetail.provider).toBe(detail.provider);
  });

  it("inpage.ts does not announce SEP-60 on opaque null origins or cross-frame subframes", async () => {
    const nullEnv = await loadInpageScript("null");
    expect(
      nullEnv.dispatchEvent.mock.calls.some(
        (call) => (call[0] as { type: string }).type === "sep0060:announceProvider",
      ),
    ).toBe(false);

    const subframeEnv = await loadInpageScript("https://dapp.example", { isSubframe: true });
    expect(
      subframeEnv.dispatchEvent.mock.calls.some(
        (call) => (call[0] as { type: string }).type === "sep0060:announceProvider",
      ),
    ).toBe(false);
    expect(subframeEnv.requestProviderListeners).toHaveLength(0);
  });

  it("inpage.ts SEP-43 provider implements all 5 methods with base64 ML-DSA-65 encoding and error mapping", async () => {
    const env = await loadInpageScript("https://dapp.example");
    const announced = env.dispatchEvent.mock.calls
      .map((call) => call[0] as { type: string; detail?: unknown })
      .find((ev) => ev.type === "sep0060:announceProvider");
    const provider = (
      announced!.detail as {
        provider: {
          getAddress: () => Promise<{ address: string; publicKeyHex?: string; network?: string }>;
          getNetwork: () => Promise<{ network: string; networkPassphrase: string }>;
          signTransaction: (
            xdr: string,
            opts?: { networkPassphrase?: string; address?: string },
          ) => Promise<{
            signedTxXdr: string;
            signerAddress?: string;
            minResourceFeeStroops?: string;
          }>;
          signAuthEntry: (
            authEntry: string,
            opts?: { networkPassphrase?: string; address?: string },
          ) => Promise<{ signedAuthEntry: string; signerAddress?: string; signatureHex?: string }>;
          signMessage: (
            message: string,
            opts?: { networkPassphrase?: string; address?: string },
          ) => Promise<{
            signedMessage: string;
            signerAddress?: string;
            signatureHex?: string;
            context?: string;
          }>;
        };
      }
    ).provider;

    const testPassphrase = "Test SDF Network ; September 2015";
    const testAccount = {
      cAddress: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
      publicKeyHex: "ab".repeat(1952),
      network: "stellar:testnet",
    };
    const fakeSigHex = "cd".repeat(3309);

    // 1. getAddress()
    const addrPromise = provider.getAddress();
    env.replyToLastPost(() => ({ ok: true, result: testAccount }));
    await expect(addrPromise).resolves.toEqual({
      address: testAccount.cAddress,
      publicKeyHex: testAccount.publicKeyHex,
      network: "stellar:testnet",
    });

    // 2. getNetwork() maps passphrase to SEP-43 "TESTNET"
    const netPromise = provider.getNetwork();
    env.replyToLastPost(() => ({
      ok: true,
      result: { network: "stellar:testnet", networkPassphrase: testPassphrase },
    }));
    await expect(netPromise).resolves.toEqual({
      network: "TESTNET",
      networkPassphrase: testPassphrase,
    });

    // 3. signTransaction() auto-connects when initially disconnected, then signs
    const txPromise = provider.signTransaction("AAAA_TX_XDR", {
      networkPassphrase: testPassphrase,
      address: testAccount.cAddress,
    });
    env.replyToLastPost((msg) => {
      expect(msg.method).toBe("turq:is_connected");
      return { ok: true, result: { connected: false } };
    });
    await flushMicrotasks();
    env.replyToLastPost((msg) => {
      expect(msg.method).toBe("turq:connect");
      return { ok: true, result: testAccount };
    });
    await flushMicrotasks();
    env.replyToLastPost((msg) => {
      expect(msg.method).toBe("turq:sign_transaction");
      expect(msg.params.networkPassphrase).toBe(testPassphrase);
      return {
        ok: true,
        result: {
          cAddress: testAccount.cAddress,
          signedXdr: "AAAA_SIGNED",
          minResourceFeeStroops: "42000",
        },
      };
    });
    await expect(txPromise).resolves.toEqual({
      signedTxXdr: "AAAA_SIGNED",
      signerAddress: testAccount.cAddress,
      minResourceFeeStroops: "42000",
    });

    // 4. signAuthEntry() returns base64-encoded 3,309-byte signature
    const authPromise = provider.signAuthEntry("AAAA_AUTH_PREIMAGE", {
      networkPassphrase: testPassphrase,
      address: testAccount.cAddress,
    });
    env.replyToLastPost(() => ({ ok: true, result: { connected: true } }));
    await flushMicrotasks();
    env.replyToLastPost(() => ({ ok: true, result: testAccount }));
    await flushMicrotasks();
    env.replyToLastPost((msg) => {
      expect(msg.method).toBe("turq:sign_auth_entry");
      return {
        ok: true,
        result: {
          cAddress: testAccount.cAddress,
          payloadHex: "ee".repeat(32),
          signatureHex: fakeSigHex,
        },
      };
    });
    const authResult = await authPromise;
    expect(authResult.signedAuthEntry).toHaveLength(4412);
    expect(Buffer.from(authResult.signedAuthEntry, "base64").toString("hex")).toBe(fakeSigHex);
    expect(authResult.signerAddress).toBe(testAccount.cAddress);

    // 5. signMessage() returns base64 signedMessage plus PQ verification metadata
    const msgPromise = provider.signMessage("hello sep60");
    env.replyToLastPost(() => ({ ok: true, result: { connected: true } }));
    await flushMicrotasks();
    env.replyToLastPost(() => ({ ok: true, result: testAccount }));
    await flushMicrotasks();
    env.replyToLastPost((msg) => {
      expect(msg.method).toBe("turq:sign_message");
      return {
        ok: true,
        result: {
          cAddress: testAccount.cAddress,
          signatureHex: fakeSigHex,
          digestHex: "ff".repeat(32),
          timestamp: 1760000000,
          publicKeyHex: testAccount.publicKeyHex,
          context: "turq:message:v1",
          domain: "https://dapp.example",
          message: "hello sep60",
        },
      };
    });
    const msgResult = await msgPromise;
    expect(msgResult.signedMessage).toHaveLength(4412);
    expect(Buffer.from(msgResult.signedMessage, "base64").toString("hex")).toBe(fakeSigHex);
    expect(msgResult.context).toBe("turq:message:v1");

    // 6. Error mapping checks (-3 invalid input/mismatch, -4 user declined, -1 busy/internal)
    await expect(provider.signTransaction("   ")).rejects.toMatchObject({ code: -3 });
    await expect(
      provider.signAuthEntry("AAAA", {
        networkPassphrase: "Public Global Stellar Network ; September 2015",
      }),
    ).rejects.toMatchObject({ code: -3 });
    await expect(provider.signMessage("")).rejects.toMatchObject({ code: -3 });

    const mismatchPromise = provider.signTransaction("AAAA", { address: "CMISMATCH" });
    env.replyToLastPost(() => ({ ok: true, result: { connected: true } }));
    await flushMicrotasks();
    env.replyToLastPost(() => ({ ok: true, result: testAccount }));
    await expect(mismatchPromise).rejects.toMatchObject({ code: -3 });

    const declinedPromise = provider.getAddress();
    env.replyToLastPost(() => ({ ok: false, error: { code: 4001, message: "Declined" } }));
    await expect(declinedPromise).rejects.toMatchObject({ code: -4 });

    const busyPromise = provider.getAddress();
    env.replyToLastPost(() => ({ ok: false, error: { code: -32002, message: "Pending" } }));
    await expect(busyPromise).rejects.toMatchObject({ code: -1 });
  });
});
