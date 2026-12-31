import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const baseCss = readFileSync(
  new URL("../../../../../packages/wallet-ui/src/styles/base.css", import.meta.url),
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
    expect(appTsx.match(/\bsurface-sheet\b/g) ?? []).toHaveLength(5);
  });

  it("gates all animate-spin icons in App.tsx with motion-safe:animate-spin", () => {
    const motionSafeSpinMatches = appTsx.match(/motion-safe:animate-spin/g) ?? [];
    expect(motionSafeSpinMatches).toHaveLength(2);
    expect(appTsx).not.toMatch(/(?<!motion-safe:)animate-spin/);
  });

  it("inherits prefers-contrast: more neutral-gray reinforcements from base.css", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toContain("prefers-contrast");
    expect(baseCss).toMatch(
      /@media\s*\(\s*prefers-contrast:\s*more\s*\)\s*\{[\s\S]*:root\s*\{[^}]*--on-surface-variant:\s*light-dark\([^;]+\);[^}]*--outline-variant:\s*light-dark\([^;]+\);/s,
    );
  });
});
