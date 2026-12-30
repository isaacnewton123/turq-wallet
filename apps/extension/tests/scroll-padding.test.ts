import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../assets/globals.css");
const sharedBaseCssPath = resolve(currentDir, "../../../packages/wallet-ui/src/styles/base.css");

describe("apps/extension CSS scroll-padding & surface containment (WCAG 2.2 SC 2.4.11 / C43)", () => {
  const globalsCss = readFileSync(globalsCssPath, "utf8");
  const baseCss = readFileSync(sharedBaseCssPath, "utf8");

  it("imports shared @turq/wallet-ui/styles/base.css with scroll-padding tokens and rules", () => {
    expect(globalsCss).toContain('@import "@turq/wallet-ui/styles/base.css"');
    expect(baseCss).toMatch(/--turq-scroll-pad-top:\s*5rem;/);
    expect(baseCss).toMatch(
      /--turq-scroll-pad-bottom:\s*calc\(4\.5rem \+ env\(safe-area-inset-bottom,\s*0px\)\);/,
    );
    expect(baseCss).toMatch(
      /html\s*\{[^}]*scroll-padding-top:\s*var\(--turq-scroll-pad-top\);[^}]*scroll-padding-bottom:\s*var\(--turq-scroll-pad-bottom\);/s,
    );
    expect(baseCss).toMatch(
      /\.turq-scroll\s*\{[^}]*scroll-padding-top:\s*var\(--turq-scroll-pad-top\);[^}]*scroll-padding-bottom:\s*var\(--turq-scroll-pad-bottom\);/s,
    );
  });

  it("preserves fixed popup containment and document-level scrolling on sidepanel, confirm, and tab", () => {
    expect(globalsCss).toMatch(
      /html\[data-turq-surface="popup"\],\s*html\[data-turq-surface="popup"\]\s+body\s*\{[^}]*max-height:\s*600px;[^}]*overflow:\s*hidden;/s,
    );
    for (const surface of ["sidepanel", "confirm", "tab"] as const) {
      expect(globalsCss).toMatch(
        new RegExp(
          `html\\[data-turq-surface="${surface}"\\],\\s*html\\[data-turq-surface="${surface}"\\]\\s+body\\s*\\{[^}]*min-height:\\s*100vh;[^}]*overflow-x:\\s*hidden;`,
          "s",
        ),
      );
    }
  });

  it("defines sidepanel compact header scroll-padding and popup baseline reset", () => {
    expect(baseCss).toMatch(
      /html\[data-turq-surface="sidepanel"\]\s*\{\s*--turq-scroll-pad-top:\s*4\.5rem;/s,
    );
    expect(baseCss).toMatch(
      /html\[data-turq-surface="popup"\]\s*\{[^}]*--turq-scroll-pad-top:\s*var\(--turq-scroll-pad-baseline\);[^}]*--turq-scroll-pad-bottom:\s*var\(--turq-scroll-pad-baseline\);/s,
    );
  });
});
