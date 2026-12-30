import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const globalsCssPath = resolve(currentDir, "../assets/globals.css");
const sharedBaseCssPath = resolve(currentDir, "../../../packages/wallet-ui/src/styles/base.css");

function extractBlockBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  const body = match?.[1];
  if (!body) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  return body;
}

function extractBlock(css: string, selector: string): Record<string, string> {
  const body = extractBlockBody(css, selector);
  const tokens: Record<string, string> = {};
  const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let propMatch: RegExpExecArray | null;
  while ((propMatch = propRe.exec(body)) !== null) {
    const key = propMatch[1]?.trim();
    const val = propMatch[2]?.trim();
    if (key && val) {
      tokens[key] = val;
    }
  }
  return tokens;
}

function parseLightDarkPair(value: string): [string, string] | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("light-dark(") || !trimmed.endsWith(")")) {
    return null;
  }
  const inner = trimmed.slice("light-dark(".length, -1);
  let depth = 0;
  let splitIndex = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      splitIndex = i;
      break;
    }
  }
  if (splitIndex === -1) return null;
  return [inner.slice(0, splitIndex).trim(), inner.slice(splitIndex + 1).trim()];
}

function extractLightDarkThemes(rootTokens: Record<string, string>): {
  light: Record<string, string>;
  dark: Record<string, string>;
  pairCount: number;
} {
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  let pairCount = 0;
  for (const [key, value] of Object.entries(rootTokens)) {
    const pair = parseLightDarkPair(value);
    if (pair) {
      light[key] = pair[0];
      dark[key] = pair[1];
      pairCount += 1;
    }
  }
  return { light, dark, pairCount };
}

function requireToken(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (!value) {
    throw new Error(`Missing CSS token "${name}"`);
  }
  return value;
}

function parseHexColor(hex: string): [number, number, number] {
  const match = hex.match(/^#([0-9a-f]{6})$/i);
  const value = match?.[1];
  if (!value) {
    throw new Error(`Expected 6-digit hex color, received "${hex}"`);
  }
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex);
  const toLinear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("apps/extension CSS theme token WCAG 2.2 AA contrast", () => {
  const globalsCss = readFileSync(globalsCssPath, "utf8");
  const css = globalsCss.includes('@import "@turq/wallet-ui/styles/base.css"')
    ? `${readFileSync(sharedBaseCssPath, "utf8")}\n${globalsCss}`
    : globalsCss;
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

  it("declares color-scheme: light dark, :has() meta overrides, and 27 light-dark() tokens without html.dark", () => {
    expect(rootBody).toMatch(/color-scheme\s*:\s*light\s+dark\s*;/);
    expect(css).toContain(':root:has(> head > meta[name="color-scheme"][content="dark"])');
    expect(css).toContain(':root:has(> head > meta[name="color-scheme"][content="light"])');
    expect(css).not.toMatch(/\bhtml\.dark\b/);
    expect(pairCount).toBe(27);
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
    });
  }

  it("does not apply low-contrast alpha or hairline overrides in agents-view inputs or soroban-auth-review labels", () => {
    const agentsViewPath = resolve(
      currentDir,
      "../../../packages/wallet-ui/src/components/views/agents-view.tsx",
    );
    const agentsViewSource = readFileSync(agentsViewPath, "utf8");
    const inputTags = agentsViewSource.match(/<input\b[\s\S]*?\/>/g) ?? [];
    expect(inputTags.length).toBeGreaterThan(0);
    for (const tag of inputTags) {
      expect(tag).not.toMatch(/placeholder:text-muted\//);
      expect(tag).not.toMatch(/\bborder-hairline\b/);
    }

    const reviewFiles = [
      resolve(currentDir, "../../../packages/wallet-ui/src/components/soroban-auth-review.tsx"),
    ];
    for (const filePath of reviewFiles) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `${filePath} must not use alpha-dimmed text-muted/`).not.toMatch(
        /\btext-muted\//,
      );
    }
  });
});
