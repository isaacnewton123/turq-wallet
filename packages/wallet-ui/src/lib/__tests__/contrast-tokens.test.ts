import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  extractBlock,
  extractBlockBody,
  extractLightDarkThemes,
  requireToken,
} from "../../test-utils/css-contrast";

const currentDir = dirname(fileURLToPath(import.meta.url));
const sharedBaseCssPath = resolve(currentDir, "../../styles/base.css");

describe("shared wallet-ui CSS theme token WCAG 2.2 AA contrast", () => {
  const css = readFileSync(sharedBaseCssPath, "utf8");
  const rootBody = extractBlockBody(css, ":root");
  const rootTokens = extractBlock(css, ":root");
  const { light, dark, pairCount } = extractLightDarkThemes(rootTokens);
  const theme = extractBlock(css, "@theme inline");

  const backgrounds = ["--surface-card", "--surface", "--surface-well"] as const;
  const textTokens = [
    "--on-surface",
    "--on-surface-variant",
    "--primary",
    "--success",
    "--warning",
    "--error",
  ] as const;

  it("declares color-scheme: light dark, :has() meta overrides, and 23 light-dark() tokens without html.dark", () => {
    expect(rootBody).toMatch(/color-scheme\s*:\s*light\s+dark\s*;/);
    expect(css).toContain(':root:has(> head > meta[name="color-scheme"][content="dark"])');
    expect(css).toContain(':root:has(> head > meta[name="color-scheme"][content="light"])');
    expect(css).not.toMatch(/\bhtml\.dark\b/);
    expect(pairCount).toBe(23);
  });

  it("uses deep black neutral dark surfaces and unified sky blue --accent", () => {
    expect(dark["--surface"]).toBe("#000000");
    expect(dark["--surface-card"]).toBe("#0a0a0a");
    expect(dark["--surface-well"]).toBe("#121212");
    expect(dark["--surface-container"]).toBe("#171717");
    expect(dark["--surface-high"]).toBe("#1f1f1f");
    expect(dark["--surface-tab-active"]).toBe("#171717");
    expect(dark["--select-bg"]).toBe("#121212");
    expect(light["--accent"]).toBe("#0369a1");
    expect(dark["--accent"]).toBe("#38bdf8");
    expect(light["--accent"]).toBe(light["--primary"]);
    expect(dark["--accent"]).toBe(dark["--primary"]);
  });

  it("maps --input-border and --border-tab-active to Tailwind theme colors", () => {
    expect(theme["--color-input-border"]).toBe("var(--input-border)");
    expect(theme["--color-tab-active-border"]).toBe("var(--border-tab-active)");
    expect(css).toContain(".turq-segment-active");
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

      it("meets >= 4.5:1 for button foreground/fill pairs", () => {
        const onPrimary = requireToken(tokens, "--on-primary");
        const primary = requireToken(tokens, "--primary");
        const primaryRatio = contrastRatio(onPrimary, primary);
        expect(
          primaryRatio,
          `${mode} --on-primary (${onPrimary}) on --primary (${primary}) = ${primaryRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);

        const onError = requireToken(tokens, "--on-error");
        const error = requireToken(tokens, "--error");
        const errorRatio = contrastRatio(onError, error);
        expect(
          errorRatio,
          `${mode} --on-error (${onError}) on --error (${error}) = ${errorRatio.toFixed(2)}:1`,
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

  it("does not apply low-contrast alpha or hairline overrides in agents-view inputs or soroban-auth-review labels", () => {
    const agentsViewPath = resolve(currentDir, "../../components/views/agents-view.tsx");
    const agentsViewSource = readFileSync(agentsViewPath, "utf8");
    const inputTags = agentsViewSource.match(/<input\b[\s\S]*?\/>/g) ?? [];
    expect(inputTags.length).toBeGreaterThan(0);
    for (const tag of inputTags) {
      expect(tag).not.toMatch(/placeholder:text-muted\//);
      expect(tag).not.toMatch(/\bborder-hairline\b/);
    }

    const reviewPath = resolve(currentDir, "../../components/soroban-auth-review.tsx");
    const reviewSource = readFileSync(reviewPath, "utf8");
    expect(reviewSource, `${reviewPath} must not use alpha-dimmed text-muted/`).not.toMatch(
      /\btext-muted\//,
    );
  });
});
