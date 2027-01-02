import { parseValidHttpOrigin } from "@turq/wallet-core/url-origin";

export interface DappMessageSender {
  frameId?: number;
  origin?: string;
  tab?: {
    url?: string;
  };
}

export function isAllowedDappOrigin(rawOriginOrUrl: string | null | undefined): string | null {
  return parseValidHttpOrigin(rawOriginOrUrl);
}

export function resolveValidatedDappSenderOrigin(sender: DappMessageSender): string | null {
  if (sender.frameId !== 0) {
    return null;
  }
  const senderOrigin = isAllowedDappOrigin(sender.origin);
  if (!senderOrigin || senderOrigin !== sender.origin) {
    return null;
  }
  const tabOrigin = isAllowedDappOrigin(sender.tab?.url);
  if (!tabOrigin || tabOrigin !== senderOrigin) {
    return null;
  }
  return senderOrigin;
}
