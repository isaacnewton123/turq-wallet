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

  it("declares color-scheme: light dark, :has() meta overrides, and 20 light-dark() tokens without .dark", () => {
    expect(rootBody).toMatch(/color-scheme\s*:\s*light\s+dark\s*;/);
    expect(indexCss).toContain(':root:has(> head > meta[name="color-scheme"][content="dark"])');
    expect(indexCss).toContain(':root:has(> head > meta[name="color-scheme"][content="light"])');
    expect(indexCss).not.toMatch(/^\.dark\s*\{/m);
    expect(pairCount).toBe(20);
  });

  it("maps --input-border and --border-tab-active to Tailwind theme colors", () => {
    expect(theme["--color-input-border"]).toBe("var(--input-border)");
    expect(theme["--color-tab-active-border"]).toBe("var(--border-tab-active)");
    expect(indexCss).toContain(".turq-segment-active");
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

      it("meets >= 5.1:1 for --border-tab-active and >= 13.0:1 for active segment text", () => {
        const activeBorder = requireToken(tokens, "--border-tab-active");
        const activeFill = requireToken(tokens, "--tab-active");
        const ink = requireToken(tokens, "--ink");

        for (const surface of ["--well", "--card", "--tab-active"] as const) {
          const surfaceHex = requireToken(tokens, surface);
          const ratio = contrastRatio(activeBorder, surfaceHex);
          expect(
            ratio,
            `${mode} --border-tab-active (${activeBorder}) vs ${surface} (${surfaceHex}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(5.1);
        }

        const textRatio = contrastRatio(ink, activeFill);
        expect(
          textRatio,
          `${mode} --ink (${ink}) on --tab-active (${activeFill}) = ${textRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(13.0);
      });
    });
  }
});
