import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  extractBlock,
  extractBlockBody,
  extractLightDarkThemes,
  requireToken,
} from "../../../../../packages/wallet-ui/src/test-utils/css-contrast";

const indexCss = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const baseCss = readFileSync(
  new URL("../../../../../packages/wallet-ui/src/styles/base.css", import.meta.url),
  "utf8",
);

describe("apps/pulse CSS theme token WCAG 2.2 AA contrast", () => {
  const baseRootBody = extractBlockBody(baseCss, ":root");
  const baseRootTokens = extractBlock(baseCss, ":root");
  const pulseOverrideTokens = extractBlock(indexCss, ":root");
  const effectiveRootTokens = { ...baseRootTokens, ...pulseOverrideTokens };
  const { light, dark } = extractLightDarkThemes(effectiveRootTokens);
  const { pairCount: overridePairCount } = extractLightDarkThemes(pulseOverrideTokens);
  const theme = extractBlock(baseCss, "@theme inline");

  const backgrounds = ["--surface-card", "--surface", "--surface-well"] as const;
  const textTokens = [
    "--on-surface",
    "--on-surface-variant",
    "--primary",
    "--success",
    "--warning",
    "--error",
  ] as const;

  it("imports shared base.css, declares only differing light-dark() token overrides, and avoids .dark", () => {
    expect(indexCss).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(indexCss).not.toMatch(/^\.dark\s*\{/m);
    expect(indexCss).not.toContain(':root:has(> head > meta[name="color-scheme"]');
    expect(baseRootBody).toMatch(/color-scheme\s*:\s*light\s+dark\s*;/);
    expect(baseCss).toContain(':root:has(> head > meta[name="color-scheme"][content="dark"])');
    expect(baseCss).toContain(':root:has(> head > meta[name="color-scheme"][content="light"])');
    expect(overridePairCount).toBe(15);
    for (const [token, value] of Object.entries(pulseOverrideTokens)) {
      expect(
        value,
        `apps/pulse/src/index.css override ${token} should differ from base.css default`,
      ).not.toBe(baseRootTokens[token]);
    }
  });

  it("inherits --input-border, --border-tab-active, and .turq-segment-active from base.css", () => {
    expect(theme["--color-input-border"]).toBe("var(--input-border)");
    expect(theme["--color-tab-active-border"]).toBe("var(--border-tab-active)");
    expect(baseCss).toContain(".turq-segment-active");
    expect(indexCss).not.toContain(".turq-segment-active");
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
        const activeFill = requireToken(tokens, "--surface-tab-active");
        const ink = requireToken(tokens, "--on-surface");

        for (const surface of [
          "--surface-well",
          "--surface-card",
          "--surface-tab-active",
        ] as const) {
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
          `${mode} --on-surface (${ink}) on --surface-tab-active (${activeFill}) = ${textRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(13.0);
      });
    });
  }
});
