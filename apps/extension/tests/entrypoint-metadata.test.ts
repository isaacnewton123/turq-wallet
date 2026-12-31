import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(__dirname, "..");
const repoRoot = resolve(extensionRoot, "../..");

const ENTRYPOINTS = ["popup", "wallet", "confirm", "sidepanel"] as const;

describe("Extension HTML entrypoint text-scale metadata", () => {
  it('declares <meta name="text-scale" content="scale" /> in every extension HTML entrypoint', () => {
    for (const entrypoint of ENTRYPOINTS) {
      const htmlPath = resolve(extensionRoot, "entrypoints", entrypoint, "index.html");
      const html = readFileSync(htmlPath, "utf8");
      expect(html, `Expected text-scale meta tag in ${entrypoint}/index.html`).toMatch(
        /<head>[\s\S]*?<meta\s+name="text-scale"\s+content="scale"\s*\/>[\s\S]*?<\/head>/,
      );
    }
  });

  it("does not override root font-size or use env(preferred-text-scale) in extension or shared stylesheets", () => {
    const stylesheets = [
      {
        label: "apps/extension/assets/globals.css",
        path: resolve(extensionRoot, "assets/globals.css"),
      },
      {
        label: "packages/wallet-ui/src/styles/base.css",
        path: resolve(repoRoot, "packages/wallet-ui/src/styles/base.css"),
      },
    ];

    for (const { label, path } of stylesheets) {
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(css, `Expected no env(preferred-text-scale) in ${label}`).not.toMatch(
        /env\(\s*preferred-text-scale\b/i,
      );

      for (const match of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        const selectorList = match[1] ?? "";
        const declarations = match[2] ?? "";
        const selectors = selectorList
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const targetsRoot = selectors.some((selector) =>
          /^(?:html|:root)(?:[:[.#][^\s>+~]*|\([^)]*\))*$/i.test(selector),
        );
        if (targetsRoot) {
          expect(
            declarations,
            `Expected no root font-size override on "${selectorList.trim()}" in ${label}`,
          ).not.toMatch(/(?:^|[;\s])font-size\s*:/i);
        }
      }
    }
  });
});
