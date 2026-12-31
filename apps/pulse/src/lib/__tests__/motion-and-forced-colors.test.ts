import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const appTsx = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");

describe("apps/pulse reduced-motion and forced-colors styling", () => {
  it("imports shared a11y.css and adds forced-colors surface rules for .pulse-sheet", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/a11y.css"');
    expect(indexCss).toMatch(
      /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{[^}]*\.pulse-sheet\s*\{[^}]*background-color:\s*Canvas;[^}]*border:\s*1px solid ButtonBorder;/s,
    );
    expect(indexCss).not.toContain("forced-color-adjust: none");
    expect(indexCss).not.toContain("0.01ms");
  });

  it("gates all animate-spin icons in App.tsx with motion-safe:animate-spin", () => {
    const motionSafeSpinMatches = appTsx.match(/motion-safe:animate-spin/g) ?? [];
    expect(motionSafeSpinMatches).toHaveLength(2);
    expect(appTsx).not.toMatch(/(?<!motion-safe:)animate-spin/);
  });

  it("strengthens --hairline and --muted tokens on :root under prefers-contrast: more", () => {
    expect(indexCss).toMatch(
      /@media\s*\(\s*prefers-contrast:\s*more\s*\)\s*\{[\s\S]*:root\s*\{[^}]*--hairline:\s*light-dark\([^)]+\);[^}]*--muted:\s*light-dark\([^)]+\);/s,
    );
  });
});
