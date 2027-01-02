import type { ApprovalStatus, BalanceEntry, RiskFlag } from "./types";

export const STROOPS_PER_UNIT = 10_000_000n;
export const MAX_I128 = (1n << 127n) - 1n;

export const NATIVE_XLM_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const USDC_SAC_TESTNET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_ISSUER_TESTNET = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const STELLAR_TESTNET_CAIP2 = "stellar:testnet";
export const STELLAR_TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_LOCAL_API_URL = "http://127.0.0.1:4000";
export const DEFAULT_PROD_API_URL = "https://api.turqwallet.xyz";
export const DEFAULT_WEB_APP_URL = "https://app.turqwallet.xyz";
export const DEFAULT_FACTORY_CONTRACT_ID =
  "CBSNNEU6E57QEZRPXY5PFIHKNTDGYSYEE2RCHIJIZEH2LP5O2P6WD7M5";
export const DEFAULT_PULSE_CONTRACT_ID = "CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT";
export const DEFAULT_PULSE_APP_URL = "https://pulse.turqwallet.xyz";
export const TURQ_LANDING_URL = "https://turqwallet.xyz";
export const TURQ_EXTENSION_DOWNLOAD_URL = "https://turqwallet.xyz/#extension";
export const TURQ_DOCS_URL = "https://docs.turqwallet.xyz";
export const TURQ_SUPPORT_EMAIL = "support@turqwallet.xyz";

export const SEP41_VALUE_MOVING_METHODS = [
  "transfer",
  "transfer_muxed",
  "transfer_from",
  "approve",
  "burn",
  "burn_from",
] as const;

const SEP41_VALUE_MOVING_METHOD_SET: ReadonlySet<string> = new Set(SEP41_VALUE_MOVING_METHODS);

/** Returns `true` for SEP-41 methods that move, approve, or burn token value. */
export function isSep41ValueMovingMethod(method: string): boolean {
  return SEP41_VALUE_MOVING_METHOD_SET.has(method);
}

/** Returns the argument index carrying the `i128` token amount for known SEP-41 and vault methods. */
export function sep41AmountArgIndex(method: string): number | null {
  switch (method) {
    case "transfer":
    case "transfer_muxed":
    case "approve":
    case "deposit":
    case "burn_from":
      return 2;
    case "transfer_from":
      return 3;
    case "burn":
      return 1;
    default:
      return null;
  }
}

/** Returns the argument index carrying the recipient/spender address for known SEP-41 methods. */
export function sep41RecipientArgIndex(method: string): number | null {
  switch (method) {
    case "transfer":
    case "transfer_muxed":
    case "approve":
      return 1;
    case "transfer_from":
      return 2;
    default:
      return null;
  }
}

export type AmountValidationErrorCode =
  "EMPTY" | "INVALID_FORMAT" | "TOO_MANY_DECIMALS" | "EXCEEDS_MAX" | "NON_POSITIVE";

export class AmountValidationError extends Error {
  readonly code: AmountValidationErrorCode;

  constructor(code: AmountValidationErrorCode, message: string) {
    super(message);
    this.name = "AmountValidationError";
    this.code = code;
  }
}

export function parseUnits7ToStroops(input: string, allowZero = false): bigint {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new AmountValidationError("EMPTY", "Enter an amount.");
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new AmountValidationError(
      "INVALID_FORMAT",
      "Enter a valid number, such as 25 or 1,000.50.",
    );
  }
  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  if (fracPart.length > 7) {
    throw new AmountValidationError(
      "TOO_MANY_DECIMALS",
      "Enter an amount with up to 7 decimal places.",
    );
  }
  const paddedFrac = fracPart.padEnd(7, "0");
  const stroops = BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(paddedFrac);
  if (stroops > MAX_I128) {
    throw new AmountValidationError(
      "EXCEEDS_MAX",
      "That amount is too large. Enter a smaller amount.",
    );
  }
  if (!allowZero && stroops <= 0n) {
    throw new AmountValidationError("NON_POSITIVE", "Enter an amount greater than 0.");
  }
  return stroops;
}

/**
 * User-facing decimal parser that accepts valid thousands commas (e.g. `1,000.50`)
 * and leading decimals (e.g. `.5`) while rejecting malformed grouping or non-decimal syntax.
 */
export function parseUserAmountToStroops(input: string, allowZero = false): bigint {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new AmountValidationError("EMPTY", "Enter an amount.");
  }
  if (/^\.\d+$/.test(trimmed)) {
    return parseUnits7ToStroops(`0${trimmed}`, allowZero);
  }
  if (/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(trimmed)) {
    return parseUnits7ToStroops(trimmed.replace(/,/g, ""), allowZero);
  }
  throw new AmountValidationError(
    "INVALID_FORMAT",
    "Enter a valid number, such as 25 or 1,000.50.",
  );
}

export function formatStroopsToUnits7(stroops: string | bigint): string {
  const raw = typeof stroops === "bigint" ? stroops : BigInt(stroops.trim() || "0");
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

/** Formats integer stroops trimming trailing fractional zeros (and decimal point if whole). */
export function formatStroopsExact(stroops: string | bigint): string {
  const raw = typeof stroops === "bigint" ? stroops : BigInt(stroops.trim() || "0");
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = abs % STROOPS_PER_UNIT;
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return fracStr ? `${sign}${whole.toString()}.${fracStr}` : `${sign}${whole.toString()}`;
}

/** Formats integer stroops for consumer display with commas and trimmable decimals (minimum 2 digits). */
export function formatFriendlyAmount(stroops: string | bigint): string {
  const raw = typeof stroops === "bigint" ? stroops : BigInt(stroops.trim() || "0");
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const wholeStr = (abs / STROOPS_PER_UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fracFull = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0");
  const trimmedTail = fracFull.slice(2).replace(/0+$/, "");
  const frac = fracFull.slice(0, 2) + trimmedTail;
  return `${negative ? "-" : ""}${wholeStr}.${frac}`;
}

/** Maps a token contract address or raw server label to clean consumer-facing symbol and name. */
export function friendlyAssetMeta(
  sacAddress: string,
  fallbackLabel?: string,
): { symbol: string; name: string } {
  if (sacAddress === NATIVE_XLM_SAC_TESTNET) {
    return { symbol: "XLM", name: "Stellar Lumens" };
  }
  if (sacAddress === USDC_SAC_TESTNET) {
    return { symbol: "USDC", name: "USD Coin" };
  }
  const clean = (fallbackLabel ?? "Token")
    .replace(/\s*\([^)]*SAC[^)]*\)/gi, "")
    .replace(/\s+SAC\b/gi, "")
    .trim();
  const token = clean || "Token";
  const symbol = token.split(/\s+/)[0]?.toUpperCase().slice(0, 8) || "TOKEN";
  return { symbol, name: token };
}

const KNOWN_CONTRACT_ADDRESSES = new Set<string>([NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET]);

/**
 * Returns a consumer-friendly label for known token/app contracts (e.g. "Stellar Lumens (XLM)")
 * backed by `friendlyAssetMeta`, or `null` for unrecognized addresses.
 */
export function friendlyKnownContractLabel(contractAddress: string): string | null {
  const trimmed = contractAddress.trim();
  if (!KNOWN_CONTRACT_ADDRESSES.has(trimmed)) {
    return null;
  }
  const meta = friendlyAssetMeta(trimmed);
  return `${meta.name} (${meta.symbol})`;
}

/** Translates protocol approval states into plain consumer labels. */
export function friendlyApprovalStatus(status: ApprovalStatus): string {
  switch (status) {
    case "APPROVED_SETTLED":
      return "Completed";
    case "PENDING_APPROVAL":
      return "Waiting for approval";
    case "SUBMITTING":
      return "Submitting";
    case "REJECTED":
      return "Declined";
    case "CANCELLED_BY_FREEZE":
      return "Cancelled (Wallet paused)";
    case "FAILED_ONCHAIN":
      return "Failed";
    case "EXPIRED":
      return "Expired";
  }
}

/** Translates automated safety flags into calm, actionable consumer guidance. */
export function friendlyRiskMeta(flag: RiskFlag): { title: string; description: string } {
  switch (flag) {
    case "NEW_RECIPIENT":
      return {
        title: "First-time recipient",
        description:
          "You have not sent tokens to this address before. Double-check who you are paying.",
      };
    case "UNVERIFIED_CONTRACT":
      return {
        title: "Unverified app contract",
        description:
          "This app is outside Turq's verified directory. Confirm you trust it before signing.",
      };
    case "LARGE_AMOUNT":
      return {
        title: "Large transfer amount",
        description: "This amount is unusually large compared to typical wallet activity.",
      };
    case "HIGH_DAILY_UTILIZATION":
      return {
        title: "Close to your daily budget",
        description: "Approving this will use most of your assistant's 24-hour spending limit.",
      };
    case "REGULATED_ASSET_FLAG":
      return {
        title: "Issuer compliance rules",
        description: "This token's issuer retains freeze or clawback controls on Stellar.",
      };
    case "SIGNER_ROTATION":
      return {
        title: "Signing key rotation",
        description:
          "This permanently replaces the signing key controlling your wallet. Your previous signing key will immediately stop working.",
      };
  }
}

export function orderedWalletBalances(balances: BalanceEntry[]): BalanceEntry[] {
  const bySac = new Map(balances.map((b) => [b.sac_address, b]));
  return [
    bySac.get(NATIVE_XLM_SAC_TESTNET) ?? {
      asset: "XLM",
      sac_address: NATIVE_XLM_SAC_TESTNET,
      amount_stroops: "0",
      display: "0.0000000",
    },
    bySac.get(USDC_SAC_TESTNET) ?? {
      asset: "USDC",
      sac_address: USDC_SAC_TESTNET,
      amount_stroops: "0",
      display: "0.0000000",
    },
    ...balances.filter(
      (b) => b.sac_address !== NATIVE_XLM_SAC_TESTNET && b.sac_address !== USDC_SAC_TESTNET,
    ),
  ];
}

export function truncateStrKey(address: string, head = 6, tail = 6): string {
  const trimmed = address.trim();
  if (trimmed.length <= head + tail + 1) {
    return trimmed;
  }
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

export const ACCOUNT_MENU_SR_LABEL = "Account menu";

export function formatAddressPillLabel(address: string): string {
  return truncateStrKey(address);
}

export function formatAddressPillActionText(labelPrefix = "Address"): string {
  return `Copy ${labelPrefix}`;
}

export const STELLAR_LAB_TESTNET_IMPORT_URL =
  "https://lab.stellar.org/transaction/import?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;;";

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(txHash)}`;
}

export function stellarLabTxUrl(txHash: string): string {
  return stellarExpertTxUrl(txHash);
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(contractId)}`;
}

export function stellarExpertAccountUrl(gAddress: string): string {
  return `https://stellar.expert/explorer/testnet/account/${encodeURIComponent(gAddress)}`;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= (bytes[i] ?? 0) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function isValidStellarStrKey(address: string, expectedVersionByte: number): boolean {
  const clean = address.trim();
  if (clean.length !== 56) return false;
  const decoded = new Uint8Array(35);
  let bits = 0;
  let value = 0;
  let outIdx = 0;
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean.charAt(i));
    if (idx === -1) return false;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      decoded[outIdx++] = (value >>> bits) & 0xff;
    }
  }
  if (outIdx !== 35 || decoded[0] !== expectedVersionByte) return false;
  const expectedCrc = crc16Xmodem(decoded.subarray(0, 33));
  const actualCrc = (decoded[33] ?? 0) | ((decoded[34] ?? 0) << 8);
  return expectedCrc === actualCrc;
}

export function isValidCAddress(address: string): boolean {
  return isValidStellarStrKey(address, 2 << 3);
}

export function isValidGAddress(address: string): boolean {
  return isValidStellarStrKey(address, 6 << 3);
}

export function isValidRecipientAddress(address: string): boolean {
  const trimmed = address.trim();
  return isValidGAddress(trimmed) || isValidCAddress(trimmed);
}
