import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { extractBlock } from "../../test-utils/css-contrast";

const currentDir = import.meta.dirname;
const walletUiSrcDir = resolve(currentDir, "../..");
const sharedBaseCssPath = resolve(walletUiSrcDir, "styles/base.css");

function collectNonTestSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "test-utils") continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectNonTestSourceFiles(fullPath));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.includes(".test.") &&
      !entry.name.includes(".spec.")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("shared wallet-ui rem typography tokens and font stability", () => {
  const css = readFileSync(sharedBaseCssPath, "utf8");
  const theme = extractBlock(css, "@theme inline");

  it("defines shared rem typography tokens in @theme inline", () => {
    expect(theme["--text-3xs"]).toBe("0.5625rem");
    expect(theme["--text-2xs"]).toBe("0.625rem");
    expect(theme["--text-caption"]).toBe("0.6875rem");
    expect(theme["--text-display-sm"]).toBe("1.75rem");
    expect(theme["--text-display-md"]).toBe("2rem");
    expect(theme["--text-display-lg"]).toBe("2.75rem");
  });

  it("applies font-size-adjust: from-font to html, body and .font-mono", () => {
    expect(css).toMatch(/html,\s*body\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(css).toMatch(/\.font-mono\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
  });

  it("applies text-wrap: balance to h1-h6, letter-spacing to h1-h3, and text-wrap: pretty to paragraphs", () => {
    expect(css).toMatch(/h1,\s*h2,\s*h3\s*\{[^}]*letter-spacing:\s*-0\.02em\s*;/s);
    expect(css).toMatch(/h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\s*\{[^}]*text-wrap:\s*balance\s*;/s);
    expect(css).toMatch(/(?:^|\n)\s*p\s*\{[^}]*text-wrap:\s*pretty\s*;/s);
  });

  it("contains zero hardcoded text-[...px] utilities in non-test wallet-ui source files", () => {
    const pixelFontRegex = /\btext-\[\d+(?:\.\d+)?px\]/g;
    const offenders: string[] = [];

    for (const filePath of collectNonTestSourceFiles(walletUiSrcDir)) {
      const content = readFileSync(filePath, "utf8");
      const matches = content.match(pixelFontRegex);
      if (matches) {
        offenders.push(`${filePath}: ${matches.join(", ")}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
