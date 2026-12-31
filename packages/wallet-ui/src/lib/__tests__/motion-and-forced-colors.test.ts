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
        `${relPath} should not use unguarded transition-[top,left,width,height]`,
      ).not.toMatch(/(?<!motion-safe:)transition-\[top,left,width,height\]/);
    }
  });

  it("adds explicit forced-colors Highlight styling to the WalletTour spotlight", () => {
    const walletTour = readFileSync(resolve(componentsDir, "wallet-tour.tsx"), "utf8");
    expect(walletTour).toContain("forced-colors:border-[Highlight]");
    expect(walletTour).toContain("forced-colors:outline-2");
    expect(walletTour).toContain("forced-colors:outline-[Highlight]");
    expect(walletTour).toContain("motion-safe:transition-[top,left,width,height]");
  });
});
