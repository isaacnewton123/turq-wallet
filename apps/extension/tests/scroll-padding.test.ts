import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../assets/globals.css");

describe("apps/extension CSS entrypoint & surface containment", () => {
  const globalsCss = readFileSync(globalsCssPath, "utf8");

  it("imports shared @turq/wallet-ui/styles/base.css in assets/globals.css", () => {
    expect(globalsCss).toContain('@import "@turq/wallet-ui/styles/base.css"');
  });

  it("preserves fixed popup containment and document-level scrolling on sidepanel, confirm, and tab", () => {
    expect(globalsCss).toMatch(
      /html\[data-turq-surface="popup"\],\s*html\[data-turq-surface="popup"\]\s+body\s*\{[^}]*max-height:\s*600px;[^}]*overflow:\s*hidden;/s,
    );
    for (const surface of ["sidepanel", "confirm", "tab"] as const) {
      expect(globalsCss).toMatch(
        new RegExp(
          `html\\[data-turq-surface="${surface}"\\],\\s*html\\[data-turq-surface="${surface}"\\]\\s+body\\s*\\{[^}]*min-height:\\s*100dvh;[^}]*overflow-x:\\s*clip;`,
          "s",
        ),
      );
    }
  });
});
