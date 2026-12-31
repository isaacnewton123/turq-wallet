import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const stylesDir = resolve(currentDir, "../../styles");
const componentsDir = resolve(currentDir, "../../components");

const baseCss = readFileSync(resolve(stylesDir, "base.css"), "utf8");
const a11yCss = readFileSync(resolve(stylesDir, "a11y.css"), "utf8");

describe("packages/wallet-ui reduced-motion and forced-colors styling", () => {
  it("removes the universal 0.01ms reduced-motion reset from base.css", () => {
    expect(baseCss).not.toContain("0.01ms");
    expect(baseCss).not.toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
  });

  it("wraps .turq-toast-enter animation in prefers-reduced-motion: no-preference", () => {
    expect(baseCss).toMatch(
      /@media\s*\(\s*prefers-reduced-motion:\s*no-preference\s*\)\s*\{[^}]*\.turq-toast-enter\s*\{[^}]*animation:\s*turq-toast-in/s,
    );
  });

  it("adds forced-colors surface border fallback for .surface-sheet without forced-color-adjust: none", () => {
    expect(baseCss).toMatch(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[^}]*\.surface-sheet\s*\{[^}]*background-color:\s*Canvas;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(baseCss).not.toContain("forced-color-adjust: none");
  });

  it("defines shared forced-colors system color rules in a11y.css", () => {
    const forcedColorsMatch = a11yCss.match(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*)$/,
    );
    expect(forcedColorsMatch).not.toBeNull();
    const block = forcedColorsMatch?.[1] ?? "";

    expect(block).toContain(".skip-link:focus-visible");
    expect(block).toContain('[role="tab"][aria-selected="true"]');
    expect(block).toContain('[aria-current="page"]');
    expect(block).toContain('[aria-pressed="true"]');
    expect(block).toContain('label:has(> input[type="radio"]:checked)');
    expect(block).toContain(".turq-segment-active");
    expect(block).toContain("Highlight");
    expect(block).toContain("ButtonBorder");
    expect(block).toContain("Canvas");
    expect(block).toContain("CanvasText");
    expect(a11yCss).not.toContain("forced-color-adjust: none");
  });

  it("gates animate-spin and spatial/transform transitions with motion-safe: across wallet-ui components", () => {
    const componentFiles = [
      "views/portfolio-view.tsx",
      "views/agents-view.tsx",
      "views/agent-pair-view.tsx",
      "wallet-tour.tsx",
      "tech-details.tsx",
      "account-menu.tsx",
    ];

    for (const relPath of componentFiles) {
      const source = readFileSync(resolve(componentsDir, relPath), "utf8");
      expect(source, `${relPath} should not use unguarded animate-spin`).not.toMatch(
        /(?<!motion-safe:)animate-spin/,
      );
      expect(source, `${relPath} should not use unguarded transition-transform`).not.toMatch(
        /(?<!motion-safe:)transition-transform/,
      );
      expect(
        source,
        `${relPath} should not animate layout properties with transition-[top,left,width,height]`,
      ).not.toContain("transition-[top,left,width,height]");
    }
  });

  it("uses compositor-only transform transitions and explicit forced-colors Highlight styling on the WalletTour spotlight", () => {
    const walletTour = readFileSync(resolve(componentsDir, "wallet-tour.tsx"), "utf8");
    expect(walletTour).toContain("forced-colors:border-[Highlight]");
    expect(walletTour).toContain("forced-colors:outline-2");
    expect(walletTour).toContain("forced-colors:outline-[Highlight]");
    expect(walletTour).toContain("top-0 left-0");
    expect(walletTour).toContain("translate3d(");
    expect(walletTour).toContain("motion-safe:transition-transform");
    expect(walletTour).toContain("motion-safe:duration-150");
    expect(walletTour).not.toContain("transition-[top,left,width,height]");
  });

  it("guards SettingsView smooth scroll with prefers-reduced-motion and clears the timeout on cleanup", () => {
    const settingsView = readFileSync(resolve(componentsDir, "views/settings-view.tsx"), "utf8");
    expect(settingsView).toContain("(prefers-reduced-motion: reduce)");
    expect(settingsView).toContain('typeof window.matchMedia === "function"');
    expect(settingsView).toContain('"instant"');
    expect(settingsView).toContain('"smooth"');
    expect(settingsView).toContain("clearTimeout(");
  });

  it("defines .turq-deferred-row in base.css and applies it to below-the-fold rows in PortfolioView and AgentsView", () => {
    expect(baseCss).toMatch(
      /\.turq-deferred-row\s*\{[^}]*content-visibility:\s*auto;[^}]*contain-intrinsic-size:\s*auto none auto var\(--turq-row-intrinsic-height,\s*64px\);/s,
    );

    const portfolioView = readFileSync(resolve(componentsDir, "views/portfolio-view.tsx"), "utf8");
    expect(portfolioView).toContain("EAGER_ACTIVITY_ROW_COUNT");
    expect(portfolioView).toContain("turq-deferred-row");

    const agentsView = readFileSync(resolve(componentsDir, "views/agents-view.tsx"), "utf8");
    expect(agentsView).toContain("EAGER_LIST_ROW_COUNT");
    expect(agentsView).toContain("turq-deferred-row");
    expect(agentsView).toContain('"--turq-row-intrinsic-height": "104px"');
  });
});
