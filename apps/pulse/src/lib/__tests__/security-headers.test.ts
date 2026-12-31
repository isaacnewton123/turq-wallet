/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import indexHtml from "../../../index.html?raw";
import themeInitSource from "../../../public/theme-init.js?raw";
import vercelConfigRaw from "../../../vercel.json?raw";
import viteConfig from "../../../vite.config";
import { DEFAULT_API_URL, DEFAULT_RPC_URL } from "../constants";
import {
  PULSE_COOP_HEADER_VALUE,
  PULSE_CORP_HEADER_VALUE,
  PULSE_CSP_HEADER_VALUE,
  PULSE_HSTS_HEADER_VALUE,
  PULSE_PERMISSIONS_POLICY_VALUE,
  PULSE_SECURITY_HEADERS,
} from "../security-headers";

function parseCspDirectives(csp: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [directive, ...sources] = trimmed.split(/\s+/);
    if (directive) {
      map.set(directive, sources);
    }
  }
  return map;
}

describe("TurqPulse CSP, security headers, and theme bootstrap", () => {
  it("removes all inline <script> blocks from index.html and loads /theme-init.js in <head>", () => {
    const scriptTags = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptTags.length).toBeGreaterThanOrEqual(2);

    for (const [, attrs, body] of scriptTags) {
      expect(attrs).toMatch(/\bsrc="\/[^"]+"/);
      expect(body.trim()).toBe("");
    }

    const headMatch = indexHtml.match(/<head>([\s\S]*?)<\/head>/i);
    expect(headMatch).not.toBeNull();
    const headHtml = headMatch?.[1] ?? "";

    const metaIndex = headHtml.indexOf('<meta name="color-scheme" content="light dark" />');
    const themeScriptTag = '<script src="/theme-init.js"></script>';
    const themeScriptIndex = headHtml.indexOf(themeScriptTag);

    expect(metaIndex).toBeGreaterThan(-1);
    expect(themeScriptIndex).toBeGreaterThan(metaIndex);
  });

  it("applies saved light/dark theme preferences to meta[name=color-scheme] via /theme-init.js", () => {
    const runThemeInit = (
      getItem: (key: string) => string | null,
      initialContent = "light dark",
    ) => {
      let currentContent = initialContent;
      const meta = {
        setAttribute: (name: string, value: string) => {
          if (name === "content") {
            currentContent = value;
          }
        },
      };
      const fakeStorage = { getItem };
      const fakeDocument = {
        querySelector: (selector: string) =>
          selector === 'meta[name="color-scheme"]' ? meta : null,
      };

      const executor = new Function("localStorage", "document", themeInitSource);
      executor(fakeStorage, fakeDocument);
      return currentContent;
    };

    expect(runThemeInit((key) => (key === "turq_pulse_theme" ? "dark" : null))).toBe("dark");
    expect(runThemeInit((key) => (key === "turq_pulse_theme" ? "light" : null))).toBe("light");
    expect(runThemeInit(() => null)).toBe("light dark");
    expect(runThemeInit(() => "system")).toBe("light dark");
    expect(runThemeInit(() => "invalid")).toBe("light dark");
    expect(
      runThemeInit(() => {
        throw new Error("SecurityError: storage blocked");
      }),
    ).toBe("light dark");
  });

  it("enforces a strict static Content-Security-Policy without unsafe-inline or unsafe-eval", () => {
    expect(PULSE_CSP_HEADER_VALUE).not.toContain("unsafe-inline");
    expect(PULSE_CSP_HEADER_VALUE).not.toContain("unsafe-eval");

    const directives = parseCspDirectives(PULSE_CSP_HEADER_VALUE);

    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("style-src")).toEqual(["'self'"]);
    expect(directives.get("font-src")).toEqual(["'self'"]);
    expect(directives.get("img-src")).toEqual(["'self'"]);
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      new URL(DEFAULT_API_URL).origin,
      new URL(DEFAULT_RPC_URL).origin,
    ]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'none'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
    expect(directives.get("worker-src")).toEqual(["'self'"]);
    expect(directives.get("require-trusted-types-for")).toEqual(["'script'"]);
  });

  it("defines all seven core HTTP security headers matching apps/web baseline and preserving popup opener", () => {
    expect(PULSE_SECURITY_HEADERS["Content-Security-Policy"]).toBe(PULSE_CSP_HEADER_VALUE);
    expect(PULSE_SECURITY_HEADERS["X-Frame-Options"]).toBe("DENY");
    expect(PULSE_SECURITY_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(PULSE_SECURITY_HEADERS["Referrer-Policy"]).toBe("no-referrer");
    expect(PULSE_SECURITY_HEADERS["Permissions-Policy"]).toBe(PULSE_PERMISSIONS_POLICY_VALUE);
    expect(PULSE_SECURITY_HEADERS["Permissions-Policy"]).toBe(
      "camera=(), geolocation=(), microphone=()",
    );
    expect(PULSE_SECURITY_HEADERS["Cross-Origin-Resource-Policy"]).toBe(PULSE_CORP_HEADER_VALUE);
    expect(PULSE_SECURITY_HEADERS["Cross-Origin-Resource-Policy"]).toBe("same-origin");
    expect(PULSE_SECURITY_HEADERS["Strict-Transport-Security"]).toBe(PULSE_HSTS_HEADER_VALUE);
    expect(PULSE_SECURITY_HEADERS["Strict-Transport-Security"]).toBe("max-age=300");
    expect(PULSE_SECURITY_HEADERS["Cross-Origin-Opener-Policy"]).toBe(PULSE_COOP_HEADER_VALUE);
    expect(PULSE_SECURITY_HEADERS["Cross-Origin-Opener-Policy"]).toBe("same-origin-allow-popups");
    expect(PULSE_SECURITY_HEADERS["Cross-Origin-Opener-Policy"]).not.toBe("same-origin");
  });

  it("configures vercel.json to serve every required security header on all routes", () => {
    const parsed = JSON.parse(vercelConfigRaw) as {
      headers?: Array<{
        source?: string;
        headers?: Array<{ key: string; value: string }>;
      }>;
    };

    const catchAllRule = parsed.headers?.find((rule) => rule.source === "/(.*)");
    expect(catchAllRule).toBeDefined();

    const headerMap = new Map(
      (catchAllRule?.headers ?? []).map((entry) => [entry.key, entry.value]),
    );

    for (const [key, expectedValue] of Object.entries(PULSE_SECURITY_HEADERS)) {
      expect(headerMap.get(key)).toBe(expectedValue);
    }
    expect(headerMap.size).toBe(Object.keys(PULSE_SECURITY_HEADERS).length);
    expect(
      parseCspDirectives(headerMap.get("Content-Security-Policy") ?? "").get(
        "require-trusted-types-for",
      ),
    ).toEqual(["'script'"]);
  });

  it("mirrors all production security headers in Vite preview configuration", () => {
    const resolvedConfig = typeof viteConfig === "function" ? null : viteConfig;
    expect(resolvedConfig).not.toBeNull();
    const previewHeaders = resolvedConfig?.preview?.headers ?? {};

    for (const [key, expectedValue] of Object.entries(PULSE_SECURITY_HEADERS)) {
      expect(previewHeaders[key]).toBe(expectedValue);
    }
    const previewCsp = previewHeaders["Content-Security-Policy"];
    expect(typeof previewCsp).toBe("string");
    expect(
      parseCspDirectives(typeof previewCsp === "string" ? previewCsp : "").get(
        "require-trusted-types-for",
      ),
    ).toEqual(["'script'"]);
  });
});
