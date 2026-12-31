import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pulseSrcDir = resolve(currentDir, "../..");
const pulseIndexCssPath = resolve(pulseSrcDir, "index.css");

function collectNonTestSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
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

describe("Pulse rem typography tokens and font stability", () => {
  const css = readFileSync(pulseIndexCssPath, "utf8");

  it("defines shared rem typography tokens in @theme inline", () => {
    expect(css).toContain("--text-3xs: 0.5625rem;");
    expect(css).toContain("--text-2xs: 0.625rem;");
    expect(css).toContain("--text-caption: 0.6875rem;");
    expect(css).toContain("--text-display-sm: 1.75rem;");
    expect(css).toContain("--text-display-md: 2rem;");
    expect(css).toContain("--text-display-lg: 2.75rem;");
  });

  it("declares font-weight ranges 500 700 for Plus Jakarta Sans 600 and 400 600 for JetBrains Mono 400", () => {
    expect(css).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*font-weight:\s*500\s+700;[^}]*plus-jakarta-sans-600-normal\.woff2/,
    );
    expect(css).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"JetBrains Mono";[^}]*font-weight:\s*400\s+600;[^}]*jetbrains-mono-400-normal\.woff2/,
    );
  });

  it("applies font-size-adjust: from-font to html, body and .font-mono", () => {
    expect(css).toMatch(/html,\s*body\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(css).toMatch(/\.font-mono\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
  });

  it("contains zero hardcoded text-[...px] utilities in non-test Pulse source files", () => {
    const pixelFontRegex = /\btext-\[\d+(?:\.\d+)?px\]/g;
    const offenders: string[] = [];

    for (const filePath of collectNonTestSourceFiles(pulseSrcDir)) {
      const content = readFileSync(filePath, "utf8");
      const matches = content.match(pixelFontRegex);
      if (matches) {
        offenders.push(`${filePath}: ${matches.join(", ")}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
