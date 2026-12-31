/**
 * Canonical baseline HTTP security headers shared across Turq web applications
 * (`apps/web` and `apps/pulse`).
 *
 * Kept intentionally free of runtime dependencies so Next.js config (`next.config.ts`),
 * edge middleware (`proxy.ts`), and Vite config (`vite.config.ts`) can import this
 * subpath without bundling wallet cryptography or SDK code.
 */

export interface SecurityHeaderEntry {
  readonly key: string;
  readonly value: string;
}

export const X_FRAME_OPTIONS_VALUE = "DENY";
export const X_CONTENT_TYPE_OPTIONS_VALUE = "nosniff";
export const REFERRER_POLICY_VALUE = "no-referrer";

/**
 * Initial short HSTS max-age (5 minutes) for staged rollout before extending to 1 year.
 */
export const HSTS_HEADER_VALUE = "max-age=300";
export const CORP_HEADER_VALUE = "same-origin";
export const PERMISSIONS_POLICY_VALUE = "camera=(), geolocation=(), microphone=()";

/**
 * Preserves the cross-origin `window.open` handle and `postMessage` channel
 * for the Turq Web Wallet popup flow (`/connect` and `/sign`).
 */
export const COOP_ALLOW_POPUPS_VALUE = "same-origin-allow-popups";

/**
 * The six universal baseline HTTP security headers safe to apply on all routes,
 * including static config rules (`next.config.ts`) and dApp popup routes (`/connect`, `/sign`).
 * Intentionally excludes `Cross-Origin-Opener-Policy`.
 */
export const UNIVERSAL_BASELINE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "X-Frame-Options": X_FRAME_OPTIONS_VALUE,
  "X-Content-Type-Options": X_CONTENT_TYPE_OPTIONS_VALUE,
  "Referrer-Policy": REFERRER_POLICY_VALUE,
  "Strict-Transport-Security": HSTS_HEADER_VALUE,
  "Cross-Origin-Resource-Policy": CORP_HEADER_VALUE,
  "Permissions-Policy": PERMISSIONS_POLICY_VALUE,
});

/**
 * Full seven-header baseline map combining the six universal baseline headers
 * with `Cross-Origin-Opener-Policy: same-origin-allow-popups`.
 */
export const BASELINE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  ...UNIVERSAL_BASELINE_SECURITY_HEADERS,
  "Cross-Origin-Opener-Policy": COOP_ALLOW_POPUPS_VALUE,
});

/**
 * Converts a header map into `{ key, value }` entries compatible with Next.js
 * `headers()` configuration rules.
 */
export function toSecurityHeaderEntries(
  headers: Readonly<Record<string, string>>,
): Array<{ key: string; value: string }> {
  return Object.entries(headers).map(([key, value]) => ({ key, value }));
}

/**
 * The six universal baseline security headers as `{ key, value }` entries for
 * static config rules.
 */
export const UNIVERSAL_BASELINE_SECURITY_HEADER_ENTRIES: ReadonlyArray<SecurityHeaderEntry> =
  Object.freeze(toSecurityHeaderEntries(UNIVERSAL_BASELINE_SECURITY_HEADERS));
