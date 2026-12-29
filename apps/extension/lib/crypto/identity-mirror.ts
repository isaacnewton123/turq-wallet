import type { PublicWalletIdentity } from "@turq/wallet-core";

export const PUBLIC_IDENTITY_STORAGE_KEY = "turq_public_identity_v1";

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
