import { StrKey } from "@stellar/stellar-sdk";

export * from "@/lib/stroops-format";

export function isValidCAddress(address: string): boolean {
  try {
    return StrKey.isValidContract(address.trim());
  } catch {
    return false;
  }
}

export function isValidGAddress(address: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(address.trim());
  } catch {
    return false;
  }
}

export function isValidRecipientAddress(address: string): boolean {
  const trimmed = address.trim();
  return isValidGAddress(trimmed) || isValidCAddress(trimmed);
}
