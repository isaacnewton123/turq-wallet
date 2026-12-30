const DB_NAME = "turq_wallet_vault_v1";
const DB_VERSION = 2;
const STORE_VAULTS = "vaults";
const STORE_ACTIVITY = "activity";
const PRIMARY_KEY = "primary";

export interface StoredVaultRecord {
  id: string;
  vaultJson: string;
  cAddress: string;
  publicKeyHex: string;
  publicKeySha256Hex: string;
  deploySaltHex: string;
  factoryContractId: string;
  createdAt: string;
}

export async function requestVaultPersistence(): Promise<boolean> {
  try {
    const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
    if (!storage || typeof storage.persist !== "function") {
      return false;
    }
    return await storage.persist();
  } catch {
    return false;
  }
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VAULTS)) {
        db.createObjectStore(STORE_VAULTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_ACTIVITY)) {
        db.createObjectStore(STORE_ACTIVITY, { keyPath: "id" });
      }
    };
    req.onblocked = () => {
      reject(
        new Error(
          "IndexedDB vault upgrade is blocked by another open tab. Close other Turq Wallet tabs and retry.",
        ),
      );
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("Failed opening IndexedDB vault"));
  });
}

export async function readStoredVault(): Promise<StoredVaultRecord | null> {
  const db = await openVaultDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VAULTS, "readonly");
      const req = tx.objectStore(STORE_VAULTS).get(PRIMARY_KEY);
      req.onsuccess = () => resolve((req.result as StoredVaultRecord | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error("Failed reading vault from IndexedDB"));
    });
  } finally {
    db.close();
  }
}

export async function writeStoredVault(
  record: Omit<StoredVaultRecord, "id">,
): Promise<StoredVaultRecord> {
  void requestVaultPersistence();
  const db = await openVaultDb();
  const full: StoredVaultRecord = { id: PRIMARY_KEY, ...record };
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_VAULTS, "readwrite");
      tx.objectStore(STORE_VAULTS).put(full);
      tx.oncomplete = () => resolve(full);
      tx.onerror = () => reject(tx.error ?? new Error("Failed writing vault to IndexedDB"));
    });
  } finally {
    db.close();
  }
}

export async function deleteStoredVault(): Promise<void> {
  const db = await openVaultDb();
  try {
    const stores = db.objectStoreNames.contains(STORE_ACTIVITY)
      ? [STORE_VAULTS, STORE_ACTIVITY]
      : [STORE_VAULTS];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite");
      tx.objectStore(STORE_VAULTS).clear();
      if (db.objectStoreNames.contains(STORE_ACTIVITY)) {
        tx.objectStore(STORE_ACTIVITY).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed clearing IndexedDB vault"));
    });
  } finally {
    db.close();
  }
}
