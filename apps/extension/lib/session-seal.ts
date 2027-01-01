export const ML_DSA_65_SEED_LEN = 32;
export const SEALED_SESSION_ENVELOPE_VERSION = 3 as const;

export function parseSigningSeed(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    try {
      if (raw.byteLength !== ML_DSA_65_SEED_LEN) return null;
      const copy = new Uint8Array(ML_DSA_65_SEED_LEN);
      copy.set(raw);
      return copy;
    } finally {
      raw.fill(0);
    }
  }
  if (Array.isArray(raw)) {
    try {
      if (raw.length !== ML_DSA_65_SEED_LEN) return null;
      const copy = new Uint8Array(ML_DSA_65_SEED_LEN);
      for (let i = 0; i < ML_DSA_65_SEED_LEN; i++) {
        const v = raw[i];
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) {
          copy.fill(0);
          return null;
        }
        copy[i] = v;
      }
      return copy;
    } finally {
      raw.fill(0);
    }
  }
  return null;
}

const SESSION_KEY_DB_NAME = "turq_session_seal_v1";
const SESSION_KEY_DB_VERSION = 1;
const SESSION_KEY_STORE_NAME = "session_keys";
const SESSION_KEY_RECORD_ID = "active";

export interface SessionSeedMetadata {
  signingSeed: Uint8Array;
  publicKeyHex: string;
}

export interface SessionKeyStore {
  get(): Promise<CryptoKey | null>;
  set(key: CryptoKey): Promise<void>;
  clear(): Promise<void>;
}

export interface SealedSessionEnvelope {
  version: typeof SEALED_SESSION_ENVELOPE_VERSION;
  ivB64: string;
  ciphertextB64: string;
  expiresAt: number;
  autoLockMinutes: number;
  publicKeyHex?: string;
}

export interface UnsealedSession {
  passphrase: string;
  signingSeed: Uint8Array | null;
  publicKeyHex: string | null;
  autoLockMinutes: number;
  expiresAt: number;
}

interface SessionPayloadV2 {
  passphrase: string;
  seedB64?: string;
  publicKeyHex?: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function isCryptoKey(value: unknown): value is CryptoKey {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (typeof CryptoKey !== "undefined") {
    return value instanceof CryptoKey;
  }
  const candidate = value as Partial<CryptoKey>;
  return (
    candidate.type === "secret" &&
    typeof candidate.extractable === "boolean" &&
    Array.isArray(candidate.usages)
  );
}

type CachedSessionKeyState =
  { status: "unknown" } | { status: "empty" } | { status: "present"; key: CryptoKey };

function isClosedHandleError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  return (err as { name?: unknown }).name === "InvalidStateError";
}

function openSessionKeyDb(onInvalidate?: () => void): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable for session key storage"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = indexedDB.open(SESSION_KEY_DB_NAME, SESSION_KEY_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSION_KEY_STORE_NAME)) {
        db.createObjectStore(SESSION_KEY_STORE_NAME);
      }
    };
    req.onblocked = () => {
      if (settled) return;
      settled = true;
      onInvalidate?.();
      reject(new Error("IndexedDB session key store upgrade is blocked."));
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        try {
          db.close();
        } catch {
          // Ignore close errors on already-closed handles
        }
        return;
      }
      settled = true;
      db.onversionchange = () => {
        onInvalidate?.();
        db.close();
      };
      db.onclose = () => {
        onInvalidate?.();
      };
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      onInvalidate?.();
      reject(req.error ?? new Error("Failed opening IndexedDB session key store"));
    };
  });
}

export function createIndexedDbSessionKeyStore(): SessionKeyStore {
  let cacheState: CachedSessionKeyState = { status: "unknown" };
  let mutationEpoch = 0;
  let dbPromise: Promise<IDBDatabase> | null = null;

  const clearDbPromise = (expected?: Promise<IDBDatabase>) => {
    if (!expected || dbPromise === expected) {
      dbPromise = null;
    }
  };

  const getDb = (): Promise<IDBDatabase> => {
    if (typeof indexedDB === "undefined") {
      clearDbPromise();
      return Promise.reject(new Error("IndexedDB is unavailable for session key storage"));
    }
    if (!dbPromise) {
      const pending = openSessionKeyDb(() => clearDbPromise(pending));
      dbPromise = pending;
      void pending.catch(() => {
        clearDbPromise(pending);
      });
    }
    return dbPromise;
  };

  const runWithDb = async <T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> => {
    let attempt = 0;
    while (true) {
      const currentPromise = getDb();
      const db = await currentPromise;
      try {
        return await operation(db);
      } catch (err) {
        if (isClosedHandleError(err)) {
          clearDbPromise(currentPromise);
          try {
            db.close();
          } catch {
            // Ignore close errors on already-closed handles
          }
          if (attempt === 0) {
            attempt += 1;
            continue;
          }
        }
        throw err;
      }
    }
  };

  return {
    async get(): Promise<CryptoKey | null> {
      if (typeof indexedDB === "undefined") {
        return null;
      }
      if (cacheState.status === "present") {
        return cacheState.key;
      }
      if (cacheState.status === "empty") {
        return null;
      }
      const readEpoch = mutationEpoch;
      const result = await runWithDb(
        (db) =>
          new Promise<CryptoKey | null>((resolve, reject) => {
            const tx = db.transaction(SESSION_KEY_STORE_NAME, "readonly");
            const req = tx.objectStore(SESSION_KEY_STORE_NAME).get(SESSION_KEY_RECORD_ID);
            req.onsuccess = () => {
              resolve(isCryptoKey(req.result) ? req.result : null);
            };
            req.onerror = () =>
              reject(req.error ?? new Error("Failed reading session key from IndexedDB"));
            tx.onerror = () =>
              reject(tx.error ?? new Error("Failed reading session key from IndexedDB"));
            tx.onabort = () =>
              reject(tx.error ?? new Error("Aborted reading session key from IndexedDB"));
          }),
      );
      if (readEpoch === mutationEpoch) {
        cacheState = result ? { status: "present", key: result } : { status: "empty" };
      }
      return result;
    },

    async set(key: CryptoKey): Promise<void> {
      const writeEpoch = ++mutationEpoch;
      try {
        await runWithDb(
          (db) =>
            new Promise<void>((resolve, reject) => {
              const tx = db.transaction(SESSION_KEY_STORE_NAME, "readwrite");
              tx.objectStore(SESSION_KEY_STORE_NAME).put(key, SESSION_KEY_RECORD_ID);
              tx.oncomplete = () => resolve();
              tx.onerror = () =>
                reject(tx.error ?? new Error("Failed writing session key to IndexedDB"));
              tx.onabort = () =>
                reject(tx.error ?? new Error("Aborted writing session key to IndexedDB"));
            }),
        );
        if (writeEpoch === mutationEpoch) {
          cacheState = { status: "present", key };
        }
      } catch (err) {
        if (writeEpoch === mutationEpoch) {
          cacheState = { status: "unknown" };
        }
        throw err;
      }
    },

    async clear(): Promise<void> {
      if (typeof indexedDB === "undefined") {
        return;
      }
      if (cacheState.status === "empty") {
        return;
      }
      const clearEpoch = ++mutationEpoch;
      try {
        await runWithDb(
          (db) =>
            new Promise<void>((resolve, reject) => {
              const tx = db.transaction(SESSION_KEY_STORE_NAME, "readwrite");
              tx.objectStore(SESSION_KEY_STORE_NAME).delete(SESSION_KEY_RECORD_ID);
              tx.oncomplete = () => resolve();
              tx.onerror = () =>
                reject(tx.error ?? new Error("Failed clearing session key from IndexedDB"));
              tx.onabort = () =>
                reject(tx.error ?? new Error("Aborted clearing session key from IndexedDB"));
            }),
        );
        if (clearEpoch === mutationEpoch) {
          cacheState = { status: "empty" };
        }
      } catch (err) {
        if (clearEpoch === mutationEpoch) {
          cacheState = { status: "unknown" };
        }
        throw err;
      }
    },
  };
}

const defaultSessionKeyStore: SessionKeyStore = createIndexedDbSessionKeyStore();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function buildSessionAad(
  publicKeyHex: string | undefined,
  expiresAt: number,
  autoLockMinutes: number,
): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(
    `turq-session:v3|${publicKeyHex ?? ""}|${expiresAt}|${autoLockMinutes}`,
  );
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

export async function sealSessionPassphrase(
  passphrase: string,
  autoLockMinutes: number,
  now = Date.now(),
  seedMeta?: SessionSeedMetadata,
  keyStore: SessionKeyStore = defaultSessionKeyStore,
): Promise<SealedSessionEnvelope> {
  if (seedMeta) {
    if (seedMeta.signingSeed.byteLength !== ML_DSA_65_SEED_LEN) {
      throw new Error("Expected 32-byte ML-DSA-65 signing seed");
    }
    if (!seedMeta.publicKeyHex) {
      throw new Error("Missing public key metadata for sealed session seed");
    }
  }

  const safeMinutes = Math.max(0, Math.min(240, Math.trunc(autoLockMinutes)));
  const expiresAt = safeMinutes === 0 ? 0 : now + safeMinutes * 60_000;

  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const payload: SessionPayloadV2 = seedMeta
    ? {
        passphrase,
        seedB64: bytesToBase64(seedMeta.signingSeed),
        publicKeyHex: seedMeta.publicKeyHex,
      }
    : { passphrase };
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const aad = buildSessionAad(seedMeta?.publicKeyHex, expiresAt, safeMinutes);

  try {
    const cryptoKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: ivBytes, additionalData: aad },
      cryptoKey,
      plaintext,
    );
    await keyStore.set(cryptoKey);

    const envelope: SealedSessionEnvelope = {
      version: SEALED_SESSION_ENVELOPE_VERSION,
      ivB64: bytesToBase64(ivBytes),
      ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
      expiresAt,
      autoLockMinutes: safeMinutes,
      ...(seedMeta ? { publicKeyHex: seedMeta.publicKeyHex } : {}),
    };
    return envelope;
  } finally {
    plaintext.fill(0);
  }
}

export async function unsealSessionPassphrase(
  envelope: SealedSessionEnvelope | null | undefined,
  now = Date.now(),
  keyStore: SessionKeyStore = defaultSessionKeyStore,
): Promise<UnsealedSession | null> {
  if (
    !envelope ||
    typeof envelope !== "object" ||
    envelope.version !== SEALED_SESSION_ENVELOPE_VERSION ||
    "keyB64" in envelope ||
    typeof envelope.ivB64 !== "string" ||
    typeof envelope.ciphertextB64 !== "string" ||
    !Number.isFinite(envelope.expiresAt) ||
    !Number.isFinite(envelope.autoLockMinutes)
  ) {
    return null;
  }
  if (envelope.expiresAt > 0 && now >= envelope.expiresAt) {
    return null;
  }
  try {
    const cryptoKey = await keyStore.get();
    if (!isCryptoKey(cryptoKey)) {
      return null;
    }
    const ivBytes = base64ToBytes(envelope.ivB64);
    const ciphertext = base64ToBytes(envelope.ciphertextB64);
    const algorithm: AesGcmParams = {
      name: "AES-GCM",
      iv: ivBytes,
      additionalData: buildSessionAad(
        envelope.publicKeyHex,
        envelope.expiresAt,
        envelope.autoLockMinutes,
      ),
    };
    const plainBuf = await crypto.subtle.decrypt(algorithm, cryptoKey, ciphertext);
    const plainView = new Uint8Array(plainBuf);
    let decoded: string;
    try {
      decoded = textDecoder.decode(plainView);
    } finally {
      plainView.fill(0);
    }

    const parsed = JSON.parse(decoded) as Partial<SessionPayloadV2>;
    if (typeof parsed.passphrase !== "string" || parsed.passphrase.length === 0) {
      return null;
    }
    let signingSeed: Uint8Array | null = null;
    let publicKeyHex: string | null = null;
    if (parsed.seedB64 !== undefined) {
      if (typeof parsed.seedB64 !== "string" || typeof parsed.publicKeyHex !== "string") {
        return null;
      }
      signingSeed = base64ToBytes(parsed.seedB64);
      if (
        signingSeed.byteLength !== ML_DSA_65_SEED_LEN ||
        parsed.publicKeyHex.length === 0 ||
        (envelope.publicKeyHex !== undefined && envelope.publicKeyHex !== parsed.publicKeyHex)
      ) {
        signingSeed.fill(0);
        return null;
      }
      publicKeyHex = parsed.publicKeyHex;
    }
    return {
      passphrase: parsed.passphrase,
      signingSeed,
      publicKeyHex,
      autoLockMinutes: envelope.autoLockMinutes,
      expiresAt: envelope.expiresAt,
    };
  } catch {
    return null;
  }
}

export { isAllowedDappOrigin } from "@/lib/dapp-origin";
