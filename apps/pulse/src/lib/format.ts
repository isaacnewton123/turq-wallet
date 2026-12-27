const STROOPS_PER_UNIT = 10_000_000n;

export function parseUnits7ToStroops(raw: string): bigint {
  const cleaned = raw.trim().replace(/,/g, "");
  if (!cleaned) {
    throw new Error("Enter an amount greater than 0.");
  }
  const match = /^(\d+)(?:\.(\d{0,7}))?$/.exec(cleaned);
  if (!match) {
    throw new Error("Enter a valid positive number with up to 7 decimal places.");
  }
  const whole = BigInt(match[1]);
  const fracPadded = (match[2] ?? "").padEnd(7, "0");
  const frac = BigInt(fracPadded);
  const total = whole * STROOPS_PER_UNIT + frac;
  if (total <= 0n) {
    throw new Error("Amount must be greater than 0.");
  }
  return total;
}

export function formatStroopsExact(raw: bigint | string): string {
  const value = typeof raw === "bigint" ? raw : BigInt(raw || "0");
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = abs % STROOPS_PER_UNIT;
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return fracStr ? `${sign}${whole.toString()}.${fracStr}` : `${sign}${whole.toString()}`;
}

export function formatBalanceDisplay(raw: bigint | string): string {
  const value = typeof raw === "bigint" ? raw : BigInt(raw || "0");
  const abs = value < 0n ? -value : value;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = abs % STROOPS_PER_UNIT;
  const wholeFmt = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = frac.toString().padStart(7, "0").replace(/0+$/, "");
  const decimals = trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed;
  return `${value < 0n ? "-" : ""}${wholeFmt}.${decimals}`;
}

export function truncateAddress(addr: string, head = 6, tail = 5): string {
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function isValidContractAddress(addr: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(addr.trim());
}

export function isValidStellarAddress(addr: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(addr.trim());
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function normalizeDigestHex(input: string): string | null {
  const clean = input.trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return clean.toLowerCase();
  }
  return null;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = normalizeDigestHex(hex);
  if (!clean) {
    throw new Error("Expected a 64-character hexadecimal SHA-256 digest.");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256HexBytes(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256HexUtf8(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

export function formatUtcTimestamp(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "Unknown time";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(unixSeconds * 1000));
}
