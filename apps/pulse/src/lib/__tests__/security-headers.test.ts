/// <reference types="vite/client" />
import {
  DARK_MEDIA_QUERY,
  DARK_THEME_COLOR,
  LIGHT_MEDIA_QUERY,
  LIGHT_THEME_COLOR,
  THEME_COLOR_SCHEME_DEFAULT,
  buildThemeInitScript,
} from "@turq/wallet-ui/theme-bootstrap";
import { applyColorScheme } from "@turq/wallet-ui/theme-toggle";
import type { Plugin } from "vite";
import { describe, expect, it, vi } from "vitest";
import indexHtml from "../../../index.html?raw";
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

function getTurqWalletUiAssetsPlugin(): Plugin {
  const resolvedConfig = typeof viteConfig === "function" ? null : viteConfig;
  const plugins = (resolvedConfig?.plugins ?? []).flat();
  const plugin = plugins.find(
    (entry): entry is Plugin =>
      entry !== null &&
      typeof entry === "object" &&
      "name" in entry &&
      entry.name === "turq-wallet-ui-assets",
  );
  if (!plugin) {
    throw new Error("Expected turq-wallet-ui-assets plugin in apps/pulse/vite.config.ts");
  }
  return plugin;
}

function getEmittedPulseThemeInitSource(): string {
  const plugin = getTurqWalletUiAssetsPlugin();
  const emitted: Array<{ fileName?: string; source?: string | Uint8Array }> = [];
  const hook =
    typeof plugin.generateBundle === "function"
      ? plugin.generateBundle
      : plugin.generateBundle?.handler;
  expect(typeof hook).toBe("function");
  (
    hook as unknown as (this: {
      emitFile: (file: { fileName?: string; source?: string | Uint8Array }) => void;
    }) => void
  ).call({
    emitFile: (file) => {
      emitted.push(file);
    },
  });
  const themeAsset = emitted.find((file) => file.fileName === "theme-init.js");
  expect(themeAsset).toBeDefined();
  expect(typeof themeAsset?.source).toBe("string");
  return String(themeAsset?.source ?? "");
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

  it("serves and emits generated /theme-init.js from turqWalletUiAssetsPlugin", () => {
    const expectedSource = buildThemeInitScript({ storageKey: "turq_pulse_theme" });
    expect(getEmittedPulseThemeInitSource()).toBe(expectedSource);

    const plugin = getTurqWalletUiAssetsPlugin();
    const configureServer =
      typeof plugin.configureServer === "function"
        ? plugin.configureServer
        : plugin.configureServer?.handler;
    expect(typeof configureServer).toBe("function");

    let middleware:
      | ((
          req: { url?: string },
          res: { setHeader: (name: string, value: string) => void; end: (body: string) => void },
          next: () => void,
        ) => void)
      | undefined;
    (
      configureServer as (server: { middlewares: { use: (fn: typeof middleware) => void } }) => void
    )({
      middlewares: {
        use: (fn) => {
          middleware = fn;
        },
      },
    });
    expect(middleware).toBeDefined();

    const headers = new Map<string, string>();
    let responseBody: string | undefined;
    const next = vi.fn();
    middleware?.(
      { url: "/theme-init.js?v=1" },
      {
        setHeader: (name, value) => headers.set(name, value),
        end: (body) => {
          responseBody = body;
        },
      },
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(headers.get("Content-Type")).toBe("application/javascript; charset=utf-8");
    expect(responseBody).toBe(expectedSource);
  });

  it("applies saved light/dark theme preferences to meta[name=color-scheme] and meta[name=theme-color] via generated /theme-init.js with applyColorScheme parity", () => {
    const themeInitSource = getEmittedPulseThemeInitSource();

    const createFakeDom = (initialContent: string = THEME_COLOR_SCHEME_DEFAULT) => {
      let currentContent = initialContent;
      const colorSchemeMeta = {
        setAttribute: (name: string, value: string) => {
          if (name === "content") {
            currentContent = value;
          }
        },
        remove: () => {},
      };
      const makeThemeMeta = (media: string, content: string) => {
        const attrs = new Map<string, string>([
          ["name", "theme-color"],
          ["media", media],
          ["content", content],
        ]);
        const el = {
          attrs,
          setAttribute: (name: string, value: string) => attrs.set(name, value),
          removeAttribute: (name: string) => attrs.delete(name),
          remove: () => {
            const idx = themeMetas.indexOf(el);
            if (idx >= 0) themeMetas.splice(idx, 1);
          },
        };
        return el;
      };
      const themeMetas = [
        makeThemeMeta(LIGHT_MEDIA_QUERY, LIGHT_THEME_COLOR),
        makeThemeMeta(DARK_MEDIA_QUERY, DARK_THEME_COLOR),
      ];
      const fakeDocument = {
        querySelector: (selector: string) =>
          selector === 'meta[name="color-scheme"]' ? colorSchemeMeta : null,
        querySelectorAll: (selector: string) => {
          if (selector === 'meta[name="color-scheme"]') return [colorSchemeMeta];
          if (selector === 'meta[name="theme-color"]') return [...themeMetas];
          return [];
        },
      };
      return {
        fakeDocument,
        snapshot: () => ({
          colorScheme: currentContent,
          themeColors: themeMetas.map((el) => ({
            media: el.attrs.get("media") ?? null,
            content: el.attrs.get("content") ?? null,
          })),
        }),
      };
    };

    const runThemeInit = (
      getItem: (key: string) => string | null,
      initialContent = THEME_COLOR_SCHEME_DEFAULT,
    ) => {
      const dom = createFakeDom(initialContent);
      const fakeStorage = { getItem };
      const executor = new Function("localStorage", "document", themeInitSource);
      executor(fakeStorage, dom.fakeDocument);
      return dom.snapshot();
    };

    const runApplyColorScheme = (pref: "dark" | "light" | "system") => {
      const dom = createFakeDom();
      vi.stubGlobal("document", dom.fakeDocument);
      try {
        applyColorScheme(pref);
      } finally {
        vi.unstubAllGlobals();
      }
      return dom.snapshot();
    };

    expect(runThemeInit((key) => (key === "turq_pulse_theme" ? "dark" : null))).toEqual(
      runApplyColorScheme("dark"),
    );
    expect(runThemeInit((key) => (key === "turq_pulse_theme" ? "light" : null))).toEqual(
      runApplyColorScheme("light"),
    );

    const defaultResult = runApplyColorScheme("system");
    expect(runThemeInit(() => null)).toEqual(defaultResult);
    expect(runThemeInit(() => "system")).toEqual(defaultResult);
    expect(runThemeInit(() => "invalid")).toEqual(defaultResult);
    expect(
      runThemeInit(() => {
        throw new Error("SecurityError: storage blocked");
      }),
    ).toEqual(defaultResult);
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
