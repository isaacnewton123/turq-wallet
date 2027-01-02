import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  WALLET_ROUTE_TITLES,
  WALLET_TITLE_TEMPLATE,
  type WalletRoutePath,
  formatWalletDocumentTitle,
} from "@turq/wallet-ui/route-titles";
import { describe, expect, it } from "vitest";

const __dirname = import.meta.dirname;
const appDir = resolve(__dirname, "../../app");

const EXPECTED_ROUTE_TITLES: Record<string, string> = {
  "/": "Portfolio | Turq Wallet",
  "/send": "Send | Turq Wallet",
  "/explore": "Explore | Turq Wallet",
  "/agents": "AI Assistants | Turq Wallet",
  "/audit": "Safety Check & Upgrade | Turq Wallet",
  "/settings": "Settings | Turq Wallet",
  "/connect": "Connect App | Turq Wallet",
  "/sign": "Sign Request | Turq Wallet",
  "/approve/[approvalId]": "Approve Request | Turq Wallet",
  "/pair/[pairingId]": "Pair Assistant | Turq Wallet",
  "/agent-setup": "Assistant Setup | Turq Wallet",
};

function findPageFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findPageFiles(fullPath));
    } else if (entry.isFile() && entry.name === "page.tsx") {
      results.push(fullPath);
    }
  }
  return results;
}

function toRoutePath(pageFile: string): string {
  const relDir = relative(appDir, dirname(pageFile)).replace(/\\/g, "/");
  return relDir === "" ? "/" : `/${relDir}`;
}

function extractTitleTemplate(layoutSource: string): {
  defaultTitle: string;
  template: string;
} {
  const titleBlockMatch = layoutSource.match(
    /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?title\s*:\s*\{([\s\S]*?)\}/,
  );
  if (!titleBlockMatch) {
    throw new Error(
      "Root layout.tsx must define metadata.title as an object with default and template",
    );
  }
  const block = titleBlockMatch[1];
  const defaultMatch = block.match(/default\s*:\s*"([^"]+)"/);
  const templateMatch = block.match(/template\s*:\s*(?:"([^"]+)"|(WALLET_TITLE_TEMPLATE))/);
  if (!defaultMatch || !templateMatch) {
    throw new Error(
      "Root layout.tsx metadata.title must include both default and template strings",
    );
  }
  return {
    defaultTitle: defaultMatch[1],
    template: templateMatch[1] ?? WALLET_TITLE_TEMPLATE,
  };
}

function resolveRouteTitle(routePath: string, template: string): string {
  const segmentDir = routePath === "/" ? appDir : join(appDir, routePath.slice(1));
  const pageSource = readFileSync(join(segmentDir, "page.tsx"), "utf8");
  const isClientPage = /^\s*["']use client["'];/m.test(pageSource);

  let metadataSource = pageSource;
  if (isClientPage) {
    const layoutPath = join(segmentDir, "layout.tsx");
    metadataSource = readFileSync(layoutPath, "utf8");
  }

  const absoluteMatch = metadataSource.match(
    /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?title\s*:\s*\{\s*absolute\s*:\s*(?:"([^"]+)"|formatWalletDocumentTitle\("([^"]+)"\))\s*,?\s*\}/,
  );
  if (absoluteMatch) {
    return absoluteMatch[1] ?? formatWalletDocumentTitle(absoluteMatch[2]!);
  }

  const routeConstMatch = metadataSource.match(
    /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?title\s*:\s*WALLET_ROUTE_TITLES\["([^"]+)"\]/,
  );
  if (routeConstMatch) {
    const key = routeConstMatch[1] as WalletRoutePath;
    if (!(key in WALLET_ROUTE_TITLES)) {
      throw new Error(`Route ${routePath} references unknown WALLET_ROUTE_TITLES key "${key}"`);
    }
    const label = WALLET_ROUTE_TITLES[key];
    return routePath === "/" ? label : template.replace("%s", label);
  }

  const stringMatch = metadataSource.match(
    /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?title\s*:\s*"([^"]+)"/,
  );
  if (!stringMatch) {
    throw new Error(`Route ${routePath} does not export static metadata.title`);
  }

  // Next.js title.template applies to child segments, not the root segment itself.
  if (routePath === "/") {
    return stringMatch[1];
  }
  return template.replace("%s", stringMatch[1]);
}

describe("Next.js App Router route metadata titles", () => {
  it("configures root layout.tsx with a default title and %s | Turq Wallet template", () => {
    const layoutSource = readFileSync(join(appDir, "layout.tsx"), "utf8");
    const { defaultTitle, template } = extractTitleTemplate(layoutSource);
    expect(defaultTitle).toBe("Turq Wallet | Post-Quantum Stellar Smart Wallet");
    expect(template).toBe("%s | Turq Wallet");
  });

  it("assigns a unique, descriptive '<Route Name> | Turq Wallet' title to every App Router page", () => {
    const layoutSource = readFileSync(join(appDir, "layout.tsx"), "utf8");
    const { template } = extractTitleTemplate(layoutSource);

    const discoveredRoutes = findPageFiles(appDir).map(toRoutePath).sort();
    expect(discoveredRoutes).toEqual(Object.keys(EXPECTED_ROUTE_TITLES).sort());

    const resolvedTitles = new Map<string, string>();
    for (const routePath of discoveredRoutes) {
      const title = resolveRouteTitle(routePath, template);
      expect(title).toBe(EXPECTED_ROUTE_TITLES[routePath]);
      expect(title).toMatch(/^.+ \| Turq Wallet$/);
      resolvedTitles.set(routePath, title);
    }

    const uniqueTitles = new Set(resolvedTitles.values());
    expect(uniqueTitles.size).toBe(discoveredRoutes.length);
  });

  it('opts into OS text scaling via metadata.other["text-scale"] = "scale" without root font-size overrides', () => {
    const layoutSource = readFileSync(join(appDir, "layout.tsx"), "utf8");
    expect(layoutSource).toMatch(
      /export\s+const\s+metadata\s*:\s*Metadata\s*=\s*\{[\s\S]*?other\s*:\s*\{[\s\S]*?["']text-scale["']\s*:\s*["']scale["']/,
    );

    const stylesheets = [
      { label: "apps/web/src/app/globals.css", path: join(appDir, "globals.css") },
      {
        label: "packages/wallet-ui/src/styles/base.css",
        path: resolve(__dirname, "../../../../../packages/wallet-ui/src/styles/base.css"),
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
