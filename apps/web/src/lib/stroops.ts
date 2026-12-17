import { StrKey } from "@stellar/stellar-sdk";

export const STROOPS_PER_UNIT = 10_000_000n;
export const MAX_I128 = (1n << 127n) - 1n;

export const NATIVE_XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const USDC_SAC_TESTNET =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_ISSUER_TESTNET =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";

export function parseUnits7ToStroops(input: string, allowZero = false): bigint {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Enter a numeric amount");
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error("Amount must be a plain base-10 decimal number (up to 7 decimal places)");
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > 7) {
    throw new Error("Stellar supports at most 7 decimal places (1 stroop = 0.0000001)");
  }
  const paddedFrac = fracPart.padEnd(7, "0");
  const stroops = BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(paddedFrac);
  if (stroops > MAX_I128) {
    throw new Error("Amount exceeds Stellar i128 ceiling");
  }
  if (!allowZero && stroops <= 0n) {
    throw new Error("Amount must be greater than zero");
  }
  return stroops;
}

export function formatStroopsToUnits7(stroops: string | bigint): string {
  const raw = typeof stroops === "bigint" ? stroops : BigInt(stroops.trim() || "0");
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

export function formatIntegerCompact(num: number): string {
  return new Intl.NumberFormat("en-US").format(num);
}

export function truncateStrKey(address: string, head = 6, tail = 6): string {
  const trimmed = address.trim();
  if (trimmed.length <= head + tail + 1) {
    return trimmed;
  }
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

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

export function stellarLabTxUrl(txHash: string): string {
  return `https://lab.stellar.org/transactions-dashboard?txHash=${encodeURIComponent(txHash)}&network=testnet`;
}

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(txHash)}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(contractId)}`;
}
