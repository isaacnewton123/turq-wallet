import {
  formatFriendlyAmount,
  formatStroopsExact,
  parseUnits7ToStroops as parseCoreUnits7ToStroops,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";

export function parseUnits7ToStroops(raw: string): bigint {
  return parseCoreUnits7ToStroops(raw.trim().replace(/,/g, ""));
}

export {
  formatStroopsExact,
  formatFriendlyAmount as formatBalanceDisplay,
};

export function truncateAddress(addr: string, head = 6, tail = 5): string {
  return truncateStrKey(addr, head, tail);
}
