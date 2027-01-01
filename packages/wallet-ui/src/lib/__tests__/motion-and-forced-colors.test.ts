import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function collectComponentTsxFiles(dir: string, rootDir: string = dir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      results.push(...collectComponentTsxFiles(resolve(dir, entry.name), rootDir));
    } else if (entry.isFile() && entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) {
      results.push(relative(rootDir, resolve(dir, entry.name)));
    }
  }
  return results.sort();
}

const currentDir = import.meta.dirname;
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

  it("defines shared forced-colors button, hover/active, and disabled boundary rules in a11y.css", () => {
    const componentsForcedColorsMatch = a11yCss.match(
      /@layer\s+components\s*\{\s*@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*)\}\s*\}\s*$/,
    );
    expect(componentsForcedColorsMatch).not.toBeNull();
    const block = componentsForcedColorsMatch?.[1] ?? "";

    expect(block).toMatch(
      /:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*\[role="tab"\][^)]*\[role="menuitem"\][^)]*\[role="option"\][^)]*\)\s*\{[^}]*background-color:\s*ButtonFace;[^}]*color:\s*ButtonText;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(block).toMatch(
      /:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*:disabled[^)]*\[aria-disabled="true"\][^)]*\):is\(:hover,\s*:active\)\s*\{[^}]*border-color:\s*Highlight;/s,
    );
    expect(block).toMatch(
      /:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*\[role="tab"\][^)]*\[role="menuitem"\][^)]*\[role="option"\][^)]*\):is\(:disabled,\s*\[aria-disabled="true"\]\)\s*\{[^}]*border-color:\s*GrayText;[^}]*color:\s*GrayText;/s,
    );
    expect(a11yCss).toMatch(
      /@layer\s+base\s*\{\s*@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[^}]*:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight;[^}]*outline-offset:\s*2px;/s,
    );
    expect(a11yCss).not.toContain("forced-color-adjust: none");
  });

  it("gates animate-spin and spatial/transform transitions with motion-safe: across all wallet-ui components", () => {
    const componentFiles = collectComponentTsxFiles(componentsDir);
    expect(componentFiles.length).toBeGreaterThan(0);
    expect(componentFiles).toContain("views/settings-view.tsx");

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

  it("styles root html scrollbars while keeping scrollbar-gutter: auto on popup surfaces", () => {
    expect(baseCss).toMatch(
      /html\s*\{[^}]*--scrollbar-thumb:\s*var\(--input-border\);[^}]*--scrollbar-track:\s*transparent;[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--scrollbar-track\);[^}]*scrollbar-gutter:\s*stable;/s,
    );
    expect(baseCss).toMatch(
      /html\[data-turq-surface="popup"\]\s*\{[^}]*scrollbar-gutter:\s*auto;/s,
    );
  });

  it("contains nested scrolling with overscroll-behavior: contain on scrollable regions and disclosure popovers", () => {
    expect(a11yCss).toMatch(/\.turq-scrollable-region\s*\{[^}]*overscroll-behavior:\s*contain;/s);
    expect(a11yCss).toMatch(
      /\[popover\]\.turq-disclosure-popover\s*\{[^}]*overscroll-behavior:\s*contain;/s,
    );
  });

  it("restores Forced Colors Mode boundaries and fill for .turq-progress without forced-color-adjust: none", () => {
    expect(baseCss).toMatch(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[^}]*\.turq-progress\s*\{[^}]*background-color:\s*Canvas;[^}]*border:\s*1px solid ButtonBorder;[^}]*\}[^}]*\.turq-progress::-webkit-progress-bar\s*\{[^}]*background-color:\s*Canvas;[^}]*\}[^}]*\.turq-progress::-webkit-progress-value\s*\{[^}]*background-color:\s*Highlight;[^}]*\}[^}]*\.turq-progress::-moz-progress-bar\s*\{[^}]*background-color:\s*Highlight;/s,
    );
    expect(baseCss).not.toContain("forced-color-adjust: none");
  });

  it("strengthens --on-surface-variant, --outline-variant, and root scrollbar tokens under prefers-contrast: more", () => {
    expect(baseCss).toMatch(
      /@media\s*\(\s*prefers-contrast:\s*more\s*\)\s*\{[\s\S]*:root\s*\{[^}]*--on-surface-variant:\s*light-dark\([^;]+\);[^}]*--outline-variant:\s*light-dark\([^;]+\);[^}]*--scrollbar-thumb:\s*var\(--on-surface\);[^}]*--scrollbar-track:\s*var\(--surface\);/s,
    );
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

  it("defines .turq-deferred-row in base.css and applies it to below-the-fold rows across scrollable wallet views", () => {
    expect(baseCss).toMatch(
      /\.turq-deferred-row\s*\{[^}]*content-visibility:\s*auto;[^}]*contain-intrinsic-size:\s*auto none auto var\(--turq-row-intrinsic-height,\s*64px\);/s,
    );

    const portfolioView = readFileSync(resolve(componentsDir, "views/portfolio-view.tsx"), "utf8");
    expect(portfolioView).toContain("EAGER_BALANCE_ROW_COUNT");
    expect(portfolioView).toContain("EAGER_ACTIVITY_ROW_COUNT");
    expect(portfolioView.match(/\bturq-deferred-row\b/g) ?? []).toHaveLength(2);

    const agentsView = readFileSync(resolve(componentsDir, "views/agents-view.tsx"), "utf8");
    expect(agentsView).toContain("EAGER_LIST_ROW_COUNT");
    expect(agentsView).toContain("turq-deferred-row");
    expect(agentsView).toContain('"--turq-row-intrinsic-height": "104px"');

    const auditView = readFileSync(resolve(componentsDir, "views/audit-view.tsx"), "utf8");
    expect(auditView).toContain("EAGER_ASSET_ROW_COUNT");
    expect(auditView).toContain("turq-deferred-row");
    expect(auditView).toContain('"--turq-row-intrinsic-height": "112px"');

    const sendSignView = readFileSync(resolve(componentsDir, "views/send-sign-view.tsx"), "utf8");
    expect(sendSignView).toContain("EAGER_TOKEN_ROW_COUNT");
    expect(sendSignView).toContain("turq-deferred-row");

    const exploreView = readFileSync(resolve(componentsDir, "views/explore-view.tsx"), "utf8");
    expect(exploreView).toContain("EAGER_DAPP_ROW_COUNT");
    expect(exploreView).toContain("turq-deferred-row");
    expect(exploreView).toContain('"--turq-row-intrinsic-height": "72px"');
  });

  it("defines shared forced-colors status dot, tour step, and pill badge classes in a11y.css and applies them across wallet-ui components", () => {
    const componentsForcedColorsMatch = a11yCss.match(
      /@layer\s+components\s*\{\s*@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{([\s\S]*)\}\s*\}\s*$/,
    );
    expect(componentsForcedColorsMatch).not.toBeNull();
    const block = componentsForcedColorsMatch?.[1] ?? "";

    expect(block).toMatch(
      /\.turq-status-dot\s*\{[^}]*background-color:\s*CanvasText[^;]*;[^}]*border:\s*1px solid CanvasText;/s,
    );
    expect(block).toMatch(
      /\.turq-status-dot-accent\s*\{[^}]*background-color:\s*Highlight[^;]*;[^}]*border:\s*1px solid Highlight;/s,
    );
    expect(block).toMatch(
      /\.turq-status-dot-overlay,\s*\.turq-pill-badge-overlay\s*\{[^}]*outline:\s*1px solid Canvas;/s,
    );
    expect(block).toMatch(
      /\.turq-step-indicator\s*\{[^}]*background-color:\s*Canvas[^;]*;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(block).toMatch(
      /\.turq-step-indicator-active\s*\{[^}]*background-color:\s*Highlight[^;]*;[^}]*border:\s*1px solid Highlight;/s,
    );
    expect(block).toMatch(
      /\.turq-pill-badge\s*\{[^}]*background-color:\s*Canvas[^;]*;[^}]*color:\s*CanvasText[^;]*;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(block).toMatch(
      /\.turq-pill-badge-accent\s*\{[^}]*background-color:\s*Highlight[^;]*;[^}]*color:\s*HighlightText[^;]*;[^}]*border:\s*1px solid Highlight;/s,
    );
    expect(a11yCss).not.toContain("forced-color-adjust: none");

    const accountMenu = readFileSync(resolve(componentsDir, "account-menu.tsx"), "utf8");
    expect(accountMenu).toContain("turq-status-dot-overlay");
    expect(accountMenu).toContain("turq-status-dot-accent");
    expect(accountMenu).toContain("turq-status-dot ");
    expect(accountMenu).toContain("turq-pill-badge");

    const walletTour = readFileSync(resolve(componentsDir, "wallet-tour.tsx"), "utf8");
    expect(walletTour).toContain("turq-step-indicator-active");
    expect(walletTour).toContain("turq-step-indicator ");

    const fullApprovalScreen = readFileSync(
      resolve(componentsDir, "full-approval-screen.tsx"),
      "utf8",
    );
    expect(fullApprovalScreen).toContain("turq-status-dot-accent");

    const testnetBadge = readFileSync(resolve(componentsDir, "testnet-badge.tsx"), "utf8");
    expect(testnetBadge).toContain("turq-status-dot ");
    expect(testnetBadge).toContain("turq-status-dot-accent");

    const walletShell = readFileSync(resolve(componentsDir, "wallet-shell.tsx"), "utf8");
    expect(walletShell.match(/\bturq-pill-badge-accent\b/g) ?? []).toHaveLength(2);
    expect(walletShell).toContain("turq-pill-badge-overlay");

    const brandLogo = readFileSync(resolve(componentsDir, "brand-logo.tsx"), "utf8");
    expect(brandLogo).toContain("turq-pill-badge");

    const portfolioView = readFileSync(resolve(componentsDir, "views/portfolio-view.tsx"), "utf8");
    expect(portfolioView).toContain("turq-pill-badge");

    const auditView = readFileSync(resolve(componentsDir, "views/audit-view.tsx"), "utf8");
    expect(auditView).toContain("turq-pill-badge");

    const settingsView = readFileSync(resolve(componentsDir, "views/settings-view.tsx"), "utf8");
    expect(settingsView).toContain("turq-pill-badge");

    const agentsView = readFileSync(resolve(componentsDir, "views/agents-view.tsx"), "utf8");
    expect(agentsView).toContain("turq-status-dot-accent");
    expect(agentsView.match(/\bturq-pill-badge-accent\b/g) ?? []).toHaveLength(1);
    expect(agentsView.match(/\bturq-pill-badge(?!-)/g) ?? []).toHaveLength(7);
  });
});
