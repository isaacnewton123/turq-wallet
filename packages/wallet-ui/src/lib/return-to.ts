const RETURN_TO_BASE_ORIGIN = "https://turq.invalid";
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function isAllowedReviewPathname(pathname: string): boolean {
  if (pathname === "/connect" || pathname.startsWith("/connect/")) {
    return true;
  }
  if (pathname === "/sign" || pathname.startsWith("/sign/")) {
    return true;
  }
  if (pathname.startsWith("/pair/") && pathname.length > "/pair/".length) {
    return true;
  }
  if (pathname.startsWith("/approve/") && pathname.length > "/approve/".length) {
    return true;
  }
  return false;
}

/**
 * Validates that a `returnTo` value is a safe same-origin relative path
 * targeting one of the wallet's review routes (`/connect`, `/sign`,
 * `/pair/[pairingId]`, or `/approve/[approvalId]`).
 *
 * Rejects external schemes, protocol-relative URLs (`//`), backslashes,
 * control characters, and non-review paths to prevent open redirects.
 */
export function validateSafeReturnTo(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0) {
    return null;
  }
  if (raw !== raw.trim() || CONTROL_CHAR_PATTERN.test(raw)) {
    return null;
  }
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, RETURN_TO_BASE_ORIGIN);
  } catch {
    return null;
  }

  if (parsed.origin !== RETURN_TO_BASE_ORIGIN) {
    return null;
  }
  if (!isAllowedReviewPathname(parsed.pathname)) {
    return null;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Builds the onboarding setup link href for Web Wallet review gates.
 * Preserves validated review routes in `/?returnTo=...`, falling back to `/`.
 */
export function buildOnboardingSetupHref(fullPath: string | null | undefined): string {
  const safePath = validateSafeReturnTo(fullPath);
  return safePath ? `/?returnTo=${encodeURIComponent(safePath)}` : "/";
}
