import type { LocalActivityItem, PublicWalletIdentity } from "@/lib/types";

const DB_NAME = "turq_wallet_vault_v1";
const DB_VERSION = 2;
const STORE_VAULTS = "vaults";
const STORE_ACTIVITY = "activity";
const PRIMARY_KEY = "primary";

export const PUBLIC_IDENTITY_STORAGE_KEY = "turq_public_identity_v1";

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
    req.onsuccess = () => resolve(req.result);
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
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_VAULTS, STORE_ACTIVITY], "readwrite");
      tx.objectStore(STORE_VAULTS).clear();
      tx.objectStore(STORE_ACTIVITY).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed clearing IndexedDB vault"));
    });
  } finally {
    db.close();
  }
}

export async function appendLocalActivity(
  cAddress: string,
  item: LocalActivityItem,
): Promise<void> {
  const db = await openVaultDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ACTIVITY, "readwrite");
      tx.objectStore(STORE_ACTIVITY).put({ ...item, cAddress });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed writing local activity"));
    });
  } finally {
    db.close();
  }
}

export async function readLocalActivity(cAddress: string): Promise<LocalActivityItem[]> {
  const db = await openVaultDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ACTIVITY, "readonly");
      const req = tx.objectStore(STORE_ACTIVITY).getAll();
      req.onsuccess = () => {
        const rows = (req.result as Array<LocalActivityItem & { cAddress?: string }>) ?? [];
        const filtered = rows
          .filter((r) => r.cAddress === cAddress)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .slice(0, 50);
        resolve(filtered);
      };
      req.onerror = () => reject(req.error ?? new Error("Failed reading local activity"));
    });
  } finally {
    db.close();
  }
}

export async function mirrorPublicIdentity(identity: PublicWalletIdentity | null): Promise<void> {
  if (typeof browser === "undefined" || !browser.storage?.local) return;
  if (!identity) {
    await browser.storage.local.remove(PUBLIC_IDENTITY_STORAGE_KEY);
    return;
  }
  await browser.storage.local.set({ [PUBLIC_IDENTITY_STORAGE_KEY]: identity });
}

export async function readMirroredPublicIdentity(): Promise<PublicWalletIdentity | null> {
  if (typeof browser === "undefined" || !browser.storage?.local) return null;
  const res = await browser.storage.local.get(PUBLIC_IDENTITY_STORAGE_KEY);
  const val = res[PUBLIC_IDENTITY_STORAGE_KEY] as PublicWalletIdentity | undefined;
  if (!val || typeof val.c_address !== "string") return null;
  return val;
}
