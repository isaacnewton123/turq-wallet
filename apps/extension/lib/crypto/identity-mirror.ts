import type { PublicWalletIdentity } from "@turq/wallet-core/types";

export const PUBLIC_IDENTITY_STORAGE_KEY = "turq_public_identity_v1";

function isSamePublicIdentity(a: PublicWalletIdentity, b: PublicWalletIdentity): boolean {
  return (
    a.c_address === b.c_address &&
    a.public_key_hex === b.public_key_hex &&
    a.public_key_sha256_hex === b.public_key_sha256_hex &&
    a.deploy_salt_hex === b.deploy_salt_hex &&
    a.factory_contract_id === b.factory_contract_id
  );
}

export async function mirrorPublicIdentity(identity: PublicWalletIdentity | null): Promise<void> {
  if (typeof browser === "undefined" || !browser.storage?.local) return;
  const existing = await readMirroredPublicIdentity();
  if (!identity) {
    if (!existing) return;
    await browser.storage.local.remove(PUBLIC_IDENTITY_STORAGE_KEY);
    return;
  }
  if (existing && isSamePublicIdentity(existing, identity)) {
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
