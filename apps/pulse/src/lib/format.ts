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
