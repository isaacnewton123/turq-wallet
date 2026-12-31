/**
 * Canonical HTTP security headers and strict static Content Security Policy
 * for TurqPulse (`https://pulse.turqwallet.xyz`).
 *
 * Mirrored across `apps/pulse/vercel.json` (production hosting) and
 * `apps/pulse/vite.config.ts` (`vite preview`), and aligned with the baseline
 * security headers enforced by `apps/web/src/proxy.ts`.
 */

export const PULSE_CONNECT_SRC_ORIGINS = [
  "https://api.turqwallet.xyz",
  "https://soroban-testnet.stellar.org",
] as const;

export const PULSE_CSP_DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  `connect-src 'self' ${PULSE_CONNECT_SRC_ORIGINS.join(" ")}`,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "worker-src 'self'",
  "require-trusted-types-for 'script'",
] as const;

export const PULSE_CSP_HEADER_VALUE = PULSE_CSP_DIRECTIVES.join("; ");

/**
 * Initial short HSTS max-age (5 minutes) for staged rollout, matching `apps/web/src/proxy.ts`.
 */
export const PULSE_HSTS_HEADER_VALUE = "max-age=300";
export const PULSE_CORP_HEADER_VALUE = "same-origin";
export const PULSE_PERMISSIONS_POLICY_VALUE = "camera=(), geolocation=(), microphone=()";
/**
 * Preserves the cross-origin `window.open` handle and `postMessage` channel
 * for the Turq Web Wallet popup flow (`https://app.turqwallet.xyz/connect` and `/sign`).
 */
export const PULSE_COOP_HEADER_VALUE = "same-origin-allow-popups";

export const PULSE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": PULSE_CSP_HEADER_VALUE,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": PULSE_PERMISSIONS_POLICY_VALUE,
  "Cross-Origin-Resource-Policy": PULSE_CORP_HEADER_VALUE,
  "Strict-Transport-Security": PULSE_HSTS_HEADER_VALUE,
  "Cross-Origin-Opener-Policy": PULSE_COOP_HEADER_VALUE,
};
