import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../../app/globals.css");
const sharedBaseCssPath = resolve(currentDir, "../../../../../packages/wallet-ui/src/styles/base.css");

function extractBlock(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  if (!match) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  const tokens: Record<string, string> = {};
  const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let propMatch: RegExpExecArray | null;
  while ((propMatch = propRe.exec(match[1])) !== null) {
    tokens[propMatch[1].trim()] = propMatch[2].trim();
  }
  return tokens;
}

function parseHexColor(hex: string): [number, number, number] {
  const match = hex.match(/^#([0-9a-f]{6})$/i);
  if (!match) {
    throw new Error(`Expected 6-digit hex color, received "${hex}"`);
  }
  const value = match[1];
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("apps/web CSS theme token WCAG 2.2 AA contrast", () => {
  const globalsCss = readFileSync(globalsCssPath, "utf8");
  const css = globalsCss.includes('@import "@turq/wallet-ui/styles/base.css"')
    ? `${readFileSync(sharedBaseCssPath, "utf8")}\n${globalsCss}`
    : globalsCss;
  const light = extractBlock(css, ":root");
  const dark = extractBlock(css, "html.dark");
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
          for (const bg of backgrounds) {
            const ratio = contrastRatio(tokens[fg], tokens[bg]);
            expect(
              ratio,
              `${mode} ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      it("meets >= 4.5:1 for button foreground/fill pairs", () => {
        const primaryRatio = contrastRatio(tokens["--on-primary"], tokens["--primary"]);
        expect(
          primaryRatio,
          `${mode} --on-primary (${tokens["--on-primary"]}) on --primary (${tokens["--primary"]}) = ${primaryRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);

        const errorRatio = contrastRatio(tokens["--on-error"], tokens["--error"]);
        expect(
          errorRatio,
          `${mode} --on-error (${tokens["--on-error"]}) on --error (${tokens["--error"]}) = ${errorRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      it("meets >= 3.0:1 for --input-border against card, surface, and well backgrounds", () => {
        for (const bg of backgrounds) {
          const ratio = contrastRatio(tokens["--input-border"], tokens[bg]);
          expect(
            ratio,
            `${mode} --input-border (${tokens["--input-border"]}) on ${bg} (${tokens[bg]}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      });
    });
  }

  it("does not apply low-contrast alpha or hairline overrides in agents-view inputs or soroban-auth-review labels", () => {
    const agentsViewPath = resolve(
      currentDir,
      "../../../../../packages/wallet-ui/src/components/views/agents-view.tsx",
    );
    const agentsViewSource = readFileSync(agentsViewPath, "utf8");
    const inputTags = agentsViewSource.match(/<input\b[\s\S]*?\/>/g) ?? [];
    expect(inputTags.length).toBeGreaterThan(0);
    for (const tag of inputTags) {
      expect(tag).not.toMatch(/placeholder:text-muted\//);
      expect(tag).not.toMatch(/\bborder-hairline\b/);
    }

    const reviewFiles = [
      resolve(currentDir, "../../components/soroban-auth-review.tsx"),
      resolve(currentDir, "../../../../extension/components/soroban-auth-review.tsx"),
    ];
    for (const filePath of reviewFiles) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `${filePath} must not use alpha-dimmed text-muted/`).not.toMatch(
        /\btext-muted\//,
      );
    }
  });
});
