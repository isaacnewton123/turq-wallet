import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { UNIVERSAL_BASELINE_SECURITY_HEADERS } from "@turq/wallet-core/security-headers";
import nextConfig from "../../../next.config";
import {
  COOP_GENERAL_VALUE,
  CORP_HEADER_VALUE,
  CSP_NONCE_HEADER,
  HSTS_HEADER_VALUE,
  PERMISSIONS_POLICY_VALUE,
  buildCspHeader,
  buildReportOnlyCspHeader,
  generateCspNonce,
  isPopupOpenerRoute,
  proxy,
} from "../../proxy";

describe("apps/web security proxy", () => {
  it("generates unique base64 cryptographic nonces per call", () => {
    const first = generateCspNonce();
    const second = generateCspNonce();

    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(second).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });

  it("builds a strict production CSP without unsafe-eval", () => {
    const csp = buildCspHeader("abc123==", { isDev: false });

    expect(csp).toContain(
      "script-src 'nonce-abc123==' 'strict-dynamic' 'wasm-unsafe-eval' 'report-sample'",
    );
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("report-to csp-endpoint");
  });

  it("builds report-only Trusted Types CSP", () => {
    expect(buildReportOnlyCspHeader()).toBe(
      "require-trusted-types-for 'script'; report-to csp-endpoint",
    );
  });

  it("identifies popup opener routes accurately", () => {
    expect(isPopupOpenerRoute("/connect")).toBe(true);
    expect(isPopupOpenerRoute("/connect/callback")).toBe(true);
    expect(isPopupOpenerRoute("/sign")).toBe(true);
    expect(isPopupOpenerRoute("/sign/request")).toBe(true);
    expect(isPopupOpenerRoute("/")).toBe(false);
    expect(isPopupOpenerRoute("/settings")).toBe(false);
    expect(isPopupOpenerRoute("/connection")).toBe(false);
  });

  it("sets enforced nonce CSP, report-only Trusted Types, HSTS, CORP, Permissions-Policy, and COOP on general routes", () => {
    const req1 = new NextRequest("https://app.turqwallet.xyz/");
    const req2 = new NextRequest("https://app.turqwallet.xyz/settings");

    const res1 = proxy(req1);
    const res2 = proxy(req2);

    const csp1 = res1.headers.get("Content-Security-Policy") ?? "";
    const csp2 = res2.headers.get("Content-Security-Policy") ?? "";
    const nonce1 = /'nonce-([^']+)'/.exec(csp1)?.[1];
    const nonce2 = /'nonce-([^']+)'/.exec(csp2)?.[1];

    expect(nonce1).toBeTruthy();
    expect(nonce2).toBeTruthy();
    expect(nonce1).not.toBe(nonce2);

    expect(res1.headers.get(`x-middleware-request-${CSP_NONCE_HEADER}`)).toBe(nonce1);
    expect(res1.headers.get("x-middleware-request-content-security-policy")).toBe(csp1);

    expect(res1.headers.get("Content-Security-Policy-Report-Only")).toBe(
      "require-trusted-types-for 'script'; report-to csp-endpoint",
    );
    expect(res1.headers.get("Reporting-Endpoints")).toBe(
      'csp-endpoint="https://app.turqwallet.xyz/api/csp-report"',
    );
    expect(res1.headers.get("Strict-Transport-Security")).toBe(HSTS_HEADER_VALUE);
    expect(res1.headers.get("Cross-Origin-Resource-Policy")).toBe(CORP_HEADER_VALUE);
    expect(res1.headers.get("Permissions-Policy")).toBe(PERMISSIONS_POLICY_VALUE);
    expect(res1.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res1.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res1.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res1.headers.get("Cross-Origin-Opener-Policy")).toBe(COOP_GENERAL_VALUE);
  });

  it("omits Cross-Origin-Opener-Policy on /connect and /sign to preserve window.opener", () => {
    for (const path of ["/connect", "/sign", "/sign?request=abc"]) {
      const res = proxy(new NextRequest(`https://app.turqwallet.xyz${path}`));

      expect(res.headers.get("Cross-Origin-Opener-Policy")).toBeNull();
      expect(res.headers.get("Content-Security-Policy")).toContain("'strict-dynamic'");
      expect(res.headers.get("Content-Security-Policy")).toContain("'wasm-unsafe-eval'");
      expect(res.headers.get("Content-Security-Policy-Report-Only")).toContain(
        "require-trusted-types-for 'script'",
      );
    }
  });
});

describe("apps/web next.config.ts static security headers", () => {
  it("matches the six shared universal baseline headers and omits Cross-Origin-Opener-Policy", async () => {
    expect(nextConfig.headers).toBeTypeOf("function");

    const rules = await nextConfig.headers?.();
    const catchAllRule = rules?.find((rule) => rule.source === "/:path*");
    expect(catchAllRule).toBeDefined();

    const headerMap = new Map(
      (catchAllRule?.headers ?? []).map((entry) => [entry.key, entry.value]),
    );
    const expectedEntries = Object.entries(UNIVERSAL_BASELINE_SECURITY_HEADERS);

    expect(headerMap.size).toBe(expectedEntries.length);
    for (const [key, expectedValue] of expectedEntries) {
      expect(headerMap.get(key)).toBe(expectedValue);
    }
    expect(headerMap.has("Cross-Origin-Opener-Policy")).toBe(false);

    // Verify runtime parity with proxy() for all six universal baseline headers.
    for (const path of ["/", "/connect", "/sign"]) {
      const res = proxy(new NextRequest(`https://app.turqwallet.xyz${path}`));
      for (const [key, expectedValue] of expectedEntries) {
        expect(res.headers.get(key)).toBe(expectedValue);
      }
    }
  });
});
