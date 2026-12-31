import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  extractBlock,
  extractBlockBody,
  extractLightDarkThemes,
  requireToken,
} from "../../../../../packages/wallet-ui/src/test-utils/css-contrast";

async function readCssFile(relativePath: string): Promise<string> {
  const fsModule = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (path: URL, encoding: string) => string;
  };
  return fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const indexCss = await readCssFile("../../index.css");

describe("apps/pulse CSS theme token WCAG 2.2 AA contrast", () => {
  const rootBody = extractBlockBody(indexCss, ":root");
  const rootTokens = extractBlock(indexCss, ":root");
  const { light, dark, pairCount } = extractLightDarkThemes(rootTokens);
  const theme = extractBlock(indexCss, "@theme inline");

  const backgrounds = ["--card", "--surface", "--well"] as const;
  const textTokens = [
    "--ink",
    "--muted",
    "--primary",
    "--success",
    "--caution",
    "--danger",
  ] as const;

  it("declares color-scheme: light dark, :has() meta overrides, and 19 light-dark() tokens without .dark", () => {
    expect(rootBody).toMatch(/color-scheme\s*:\s*light\s+dark\s*;/);
    expect(indexCss).toContain(':root:has(> head > meta[name="color-scheme"][content="dark"])');
    expect(indexCss).toContain(':root:has(> head > meta[name="color-scheme"][content="light"])');
    expect(indexCss).not.toMatch(/^\.dark\s*\{/m);
    expect(pairCount).toBe(19);
  });

  it("maps --input-border to Tailwind --color-input-border", () => {
    expect(theme["--color-input-border"]).toBe("var(--input-border)");
  });

  for (const [mode, tokens] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    describe(`${mode} theme`, () => {
      it("meets >= 4.5:1 for all semantic text tokens on card, surface, and well backgrounds", () => {
        for (const fg of textTokens) {
          const fgHex = requireToken(tokens, fg);
          for (const bg of backgrounds) {
            const bgHex = requireToken(tokens, bg);
            const ratio = contrastRatio(fgHex, bgHex);
            expect(
              ratio,
              `${mode} ${fg} (${fgHex}) on ${bg} (${bgHex}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it("meets >= 4.5:1 for primary button foreground/fill pair", () => {
        const onPrimary = requireToken(tokens, "--on-primary");
        const primary = requireToken(tokens, "--primary");
        const primaryRatio = contrastRatio(onPrimary, primary);
        expect(
          primaryRatio,
          `${mode} --on-primary (${onPrimary}) on --primary (${primary}) = ${primaryRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      it("meets >= 3.0:1 for --input-border against card, surface, and well backgrounds", () => {
        const borderHex = requireToken(tokens, "--input-border");
        for (const bg of backgrounds) {
          const bgHex = requireToken(tokens, bg);
          const ratio = contrastRatio(borderHex, bgHex);
          expect(
            ratio,
            `${mode} --input-border (${borderHex}) on ${bg} (${bgHex}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      });
    });
  }
});
