import {
  formatFriendlyAmount,
  formatStroopsExact,
  parseUserAmountToStroops,
  truncateStrKey,
} from "@turq/wallet-core/stroops-format";

export {
  formatStroopsExact,
  formatFriendlyAmount as formatBalanceDisplay,
  parseUserAmountToStroops,
};

export function truncateAddress(addr: string, head = 6, tail = 5): string {
  return truncateStrKey(addr, head, tail);
}
