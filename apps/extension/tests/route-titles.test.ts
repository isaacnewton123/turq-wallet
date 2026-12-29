import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  getExtensionDocumentTitle,
  ROUTE_TITLES,
} from "@/components/wallet-app";
import type { RoutePath } from "@/context/router-context";

const __dirname = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(__dirname, "..");

const EXPECTED_EXTENSION_TITLES: Record<RoutePath, string> = {
  "/": "Portfolio | Turq Wallet",
  "/send": "Send | Turq Wallet",
  "/explore": "Explore | Turq Wallet",
  "/agents": "AI Assistants | Turq Wallet",
  "/audit": "Upgrade Audit | Turq Wallet",
  "/settings": "Settings | Turq Wallet",
  "/pair": "Pair Assistant | Turq Wallet",
  "/approve": "Approve Request | Turq Wallet",
};

describe("Extension route document titles", () => {
  it("maps every extension route to a unique '<View> | Turq Wallet' title", () => {
    const routes = Object.keys(EXPECTED_EXTENSION_TITLES) as RoutePath[];
    expect(Object.keys(ROUTE_TITLES).sort()).toEqual([...routes].sort());

    const resolvedTitles = new Set<string>();
    for (const route of routes) {
      const title = getExtensionDocumentTitle(route);
      expect(title).toBe(EXPECTED_EXTENSION_TITLES[route]);
      expect(title).toMatch(/^.+ \| Turq Wallet$/);
      resolvedTitles.add(title);
    }

    expect(resolvedTitles.size).toBe(routes.length);
  });

  it("keeps the static fallback '<title>Turq Wallet</title>' in wallet, popup, and sidepanel HTML entrypoints", () => {
    for (const entrypoint of ["wallet", "popup", "sidepanel"]) {
      const htmlPath = resolve(extensionRoot, "entrypoints", entrypoint, "index.html");
      const html = readFileSync(htmlPath, "utf8");
      expect(html).toContain("<title>Turq Wallet</title>");
    }
  });
});
