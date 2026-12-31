import { describe, expect, it } from "vitest";

async function readTextFile(relativePath: string): Promise<string> {
  const fsModule = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (path: URL, encoding: string) => string;
  };
  return fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const indexCss = await readTextFile("../../index.css");
const appTsx = await readTextFile("../../App.tsx");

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
