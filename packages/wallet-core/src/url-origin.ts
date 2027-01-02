/**
 * Shared HTTP(S) URL, origin, and loopback validation helpers with zero external dependencies.
 */

/** Parses an `http:` or `https:` URL with a non-opaque origin, returning `null` otherwise. */
export function parseHttpUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl || rawUrl === "null") {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.origin || parsed.origin === "null") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Validates an `http://` or `https://` URL/origin string and returns its canonical origin. */
export function parseValidHttpOrigin(rawOriginOrUrl: string | null | undefined): string | null {
  return parseHttpUrl(rawOriginOrUrl)?.origin ?? null;
}

/** Returns `true` when `rawUrl` trims to a valid `http://` or `https://` URL with a non-opaque origin. */
export function isValidHttpEndpointUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  return parseHttpUrl(rawUrl.trim()) !== null;
}

/** Returns `true` for loopback hostnames (`localhost`, `*.localhost`, `127.0.0.1`, `::1`, `[::1]`). */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

/** Returns `true` when `rawUrl` is a valid HTTP(S) URL pointing to a loopback hostname. */
export function isLoopbackHttpUrl(rawUrl: string | null | undefined): boolean {
  const parsed = parseHttpUrl(rawUrl);
  return parsed !== null && isLoopbackHostname(parsed.hostname);
}
