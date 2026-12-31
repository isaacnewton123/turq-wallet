import {
  BASELINE_SECURITY_HEADERS,
  COOP_ALLOW_POPUPS_VALUE,
  CORP_HEADER_VALUE,
  HSTS_HEADER_VALUE,
  PERMISSIONS_POLICY_VALUE,
} from "@turq/wallet-core/security-headers";

/**
 * Canonical HTTP security headers and strict static Content Security Policy
 * for TurqPulse (`https://pulse.turqwallet.xyz`).
 *
 * Mirrored across `apps/pulse/vercel.json` (production hosting) and
 * `apps/pulse/vite.config.ts` (`vite preview`), and derived from the shared
 * baseline security headers in `@turq/wallet-core/security-headers`.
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

export const PULSE_HSTS_HEADER_VALUE = HSTS_HEADER_VALUE;
export const PULSE_CORP_HEADER_VALUE = CORP_HEADER_VALUE;
export const PULSE_PERMISSIONS_POLICY_VALUE = PERMISSIONS_POLICY_VALUE;
export const PULSE_COOP_HEADER_VALUE = COOP_ALLOW_POPUPS_VALUE;

export const PULSE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": PULSE_CSP_HEADER_VALUE,
  ...BASELINE_SECURITY_HEADERS,
};
