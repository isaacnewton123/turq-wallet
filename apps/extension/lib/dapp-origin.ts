export interface DappMessageSender {
  frameId?: number;
  origin?: string;
  tab?: {
    url?: string;
  };
}

export function isAllowedDappOrigin(rawOriginOrUrl: string | null | undefined): string | null {
  if (!rawOriginOrUrl || rawOriginOrUrl === "null") {
    return null;
  }
  try {
    const parsed = new URL(rawOriginOrUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (!parsed.origin || parsed.origin === "null") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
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
