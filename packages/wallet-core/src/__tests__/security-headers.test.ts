import { describe, expect, it } from "vitest";
import {
  BASELINE_SECURITY_HEADERS,
  COOP_ALLOW_POPUPS_VALUE,
  CORP_HEADER_VALUE,
  HSTS_HEADER_VALUE,
  PERMISSIONS_POLICY_VALUE,
  REFERRER_POLICY_VALUE,
  UNIVERSAL_BASELINE_SECURITY_HEADER_ENTRIES,
  UNIVERSAL_BASELINE_SECURITY_HEADERS,
  X_CONTENT_TYPE_OPTIONS_VALUE,
  X_FRAME_OPTIONS_VALUE,
  toSecurityHeaderEntries,
} from "../security-headers";

describe("@turq/wallet-core/security-headers", () => {
  it("defines the six universal baseline security headers without Cross-Origin-Opener-Policy", () => {
    expect(UNIVERSAL_BASELINE_SECURITY_HEADERS).toEqual({
      "X-Frame-Options": X_FRAME_OPTIONS_VALUE,
      "X-Content-Type-Options": X_CONTENT_TYPE_OPTIONS_VALUE,
      "Referrer-Policy": REFERRER_POLICY_VALUE,
      "Strict-Transport-Security": HSTS_HEADER_VALUE,
      "Cross-Origin-Resource-Policy": CORP_HEADER_VALUE,
      "Permissions-Policy": PERMISSIONS_POLICY_VALUE,
    });
    expect(Object.keys(UNIVERSAL_BASELINE_SECURITY_HEADERS)).toHaveLength(6);
    expect("Cross-Origin-Opener-Policy" in UNIVERSAL_BASELINE_SECURITY_HEADERS).toBe(false);
  });

  it("defines the full seven-header baseline map including Cross-Origin-Opener-Policy", () => {
    expect(BASELINE_SECURITY_HEADERS).toEqual({
      ...UNIVERSAL_BASELINE_SECURITY_HEADERS,
      "Cross-Origin-Opener-Policy": COOP_ALLOW_POPUPS_VALUE,
    });
    expect(Object.keys(BASELINE_SECURITY_HEADERS)).toHaveLength(7);
    expect(BASELINE_SECURITY_HEADERS["Cross-Origin-Opener-Policy"]).toBe(
      "same-origin-allow-popups",
    );
  });

  it("formats header maps into Next.js-compatible { key, value } entry arrays", () => {
    const entries = toSecurityHeaderEntries(UNIVERSAL_BASELINE_SECURITY_HEADERS);
    expect(entries).toEqual(UNIVERSAL_BASELINE_SECURITY_HEADER_ENTRIES);
    expect(entries).toEqual([
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Strict-Transport-Security", value: "max-age=300" },
      { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
      { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=()" },
    ]);
  });
});
