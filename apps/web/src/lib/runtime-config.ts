import { DEFAULT_TESTNET_RPC_URL } from "@turq/wallet-core/stroops-format";

export interface TurqRuntimeEndpoints {
  apiUrl?: string;
  rpcUrl?: string;
}

declare global {
  interface Window {
    __TURQ_ENDPOINTS__?: TurqRuntimeEndpoints;
  }
}

export function getTurqApiBaseUrl(): string {
  if (typeof window !== "undefined" && window.__TURQ_ENDPOINTS__?.apiUrl) {
    return window.__TURQ_ENDPOINTS__.apiUrl.replace(/\/$/, "");
  }
  return (process.env.NEXT_PUBLIC_TURQ_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
}

export function getStellarRpcUrl(): string {
  if (typeof window !== "undefined" && window.__TURQ_ENDPOINTS__?.rpcUrl) {
    return window.__TURQ_ENDPOINTS__.rpcUrl;
  }
  return process.env.NEXT_PUBLIC_STELLAR_RPC_URL ?? DEFAULT_TESTNET_RPC_URL;
}

function parseHttpOrigin(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.origin === "null") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

/**
 * Resolves the current request origin from forwarded/host headers, falling back
 * to a configured origin (such as `metadata.metadataBase.origin`) when unavailable.
 */
export function resolveRequestOrigin(
  requestHeaders: Pick<Headers, "get">,
  fallbackOrigin?: string | URL | null,
): string | undefined {
  const rawHost =
    requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    requestHeaders.get("host")?.split(",")[0]?.trim();
  if (rawHost) {
    const rawProto = requestHeaders.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const proto = rawProto === "http" || rawProto === "https" ? rawProto : "https";
    const parsed = parseHttpOrigin(`${proto}://${rawHost}`);
    if (parsed) {
      return parsed.origin;
    }
  }
  if (!fallbackOrigin) {
    return undefined;
  }
  const fallbackString = fallbackOrigin instanceof URL ? fallbackOrigin.toString() : fallbackOrigin;
  return parseHttpOrigin(fallbackString)?.origin;
}

/**
 * Returns deduplicated, cross-origin HTTP(S) origins for the configured Turq API
 * and Soroban RPC endpoints suitable for `<link rel="preconnect">` hints.
 *
 * Malformed URLs, non-HTTP(S) schemes, loopback hosts, and origins matching
 * `currentOrigin` are excluded.
 */
export function getPreconnectOrigins(currentOrigin?: string | null): string[] {
  const normalizedCurrentOrigin = currentOrigin
    ? (parseHttpOrigin(currentOrigin)?.origin ?? null)
    : null;
  const origins = new Set<string>();

  for (const rawUrl of [getTurqApiBaseUrl(), getStellarRpcUrl()]) {
    const parsed = parseHttpOrigin(rawUrl);
    if (!parsed) {
      continue;
    }
    if (isLoopbackHost(parsed.hostname)) {
      continue;
    }
    if (normalizedCurrentOrigin && parsed.origin === normalizedCurrentOrigin) {
      continue;
    }
    origins.add(parsed.origin);
  }

  return Array.from(origins);
}
