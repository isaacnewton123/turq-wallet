import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const baseCss = readFileSync(
  new URL("../../../../../packages/wallet-ui/src/styles/base.css", import.meta.url),
  "utf8",
);
const a11yCss = readFileSync(
  new URL("../../../../../packages/wallet-ui/src/styles/a11y.css", import.meta.url),
  "utf8",
);
const appTsx = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");

describe("apps/pulse reduced-motion and forced-colors styling", () => {
  it("imports shared base.css (including a11y.css and forced-colors .surface-sheet) without duplicating .pulse-sheet", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain('@import "@turq/wallet-ui/styles/a11y.css"');
    expect(indexCss).not.toContain(".pulse-sheet");
    expect(indexCss).not.toContain("forced-color-adjust: none");
    expect(indexCss).not.toContain("0.01ms");
    expect(baseCss).toContain('@import "./a11y.css";');
    expect(baseCss).toMatch(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[^}]*\.surface-sheet\s*\{[^}]*background-color:\s*Canvas;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(appTsx).not.toContain("pulse-sheet");
    expect(appTsx.match(/\bsurface-sheet\b/g) ?? []).toHaveLength(6);
  });

  it("inherits shared forced-colors button boundary, hover/active, and disabled rules from a11y.css", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain("forced-colors");
    expect(indexCss).not.toContain("forced-color-adjust: none");
    expect(a11yCss).not.toContain("forced-color-adjust: none");
    expect(a11yCss).toMatch(
      /@layer\s+components\s*\{\s*@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[\s\S]*:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*\[role="tab"\][^)]*\[role="menuitem"\][^)]*\[role="option"\][^)]*\)\s*\{[^}]*background-color:\s*ButtonFace;[^}]*color:\s*ButtonText;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(a11yCss).toMatch(
      /:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*:disabled[^)]*\[aria-disabled="true"\][^)]*\):is\(:hover,\s*:active\)\s*\{[^}]*border-color:\s*Highlight;/s,
    );
    expect(a11yCss).toMatch(
      /:where\(button,\s*\[role="button"\],\s*\.turq-action-control\):not\([^)]*\[role="tab"\][^)]*\[role="menuitem"\][^)]*\[role="option"\][^)]*\):is\(:disabled,\s*\[aria-disabled="true"\]\)\s*\{[^}]*border-color:\s*GrayText;[^}]*color:\s*GrayText;/s,
    );
  });

  it("gates all animate-spin icons in App.tsx with motion-safe:animate-spin", () => {
    const motionSafeSpinMatches = appTsx.match(/motion-safe:animate-spin/g) ?? [];
    expect(motionSafeSpinMatches).toHaveLength(5);
    expect(appTsx).not.toMatch(/(?<!motion-safe:)animate-spin/);
  });

  it("inherits prefers-contrast: more neutral-gray reinforcements from base.css", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain("prefers-contrast");
    expect(baseCss).toMatch(
      /@media\s*\(\s*prefers-contrast:\s*more\s*\)\s*\{[\s\S]*:root\s*\{[^}]*--on-surface-variant:\s*light-dark\([^;]+\);[^}]*--outline-variant:\s*light-dark\([^;]+\);/s,
    );
  });

  it("applies shared .turq-deferred-row to below-the-fold confirmed receipt rows in App.tsx", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(baseCss).toMatch(
      /\.turq-deferred-row\s*\{[^}]*content-visibility:\s*auto;[^}]*contain-intrinsic-size:\s*auto none auto var\(--turq-row-intrinsic-height,\s*64px\);/s,
    );
    expect(appTsx).toContain("EAGER_RECEIPT_ROW_COUNT");
    expect(appTsx).toContain("turq-deferred-row");
    expect(appTsx).toContain('"--turq-row-intrinsic-height": "44px"');
  });

  it("applies shared .turq-status-dot-accent to the connected wallet dot in App.tsx and inherits forced-colors rules from a11y.css", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain("forced-colors");
    expect(indexCss).not.toContain("forced-color-adjust: none");
    expect(a11yCss).not.toContain("forced-color-adjust: none");
    expect(a11yCss).toMatch(
      /\.turq-status-dot-accent\s*\{[^}]*background-color:\s*Highlight[^;]*;[^}]*border:\s*1px solid Highlight;/s,
    );
    expect(appTsx).toContain("turq-status-dot-accent");
  });
});
