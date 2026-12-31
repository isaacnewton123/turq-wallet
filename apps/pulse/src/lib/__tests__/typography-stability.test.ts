import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pulseSrcDir = resolve(currentDir, "../..");
const pulseIndexCssPath = resolve(pulseSrcDir, "index.css");
const walletUiBaseCssPath = resolve(pulseSrcDir, "../../../packages/wallet-ui/src/styles/base.css");
const walletUiFontsCssPath = resolve(
  pulseSrcDir,
  "../../../packages/wallet-ui/src/styles/fonts.css",
);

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
  const sharedBaseCss = readFileSync(walletUiBaseCssPath, "utf8");
  const sharedFontsCss = readFileSync(walletUiFontsCssPath, "utf8");

  it("imports shared base.css for rem typography tokens instead of duplicating them", () => {
    expect(css).toContain('@import "@turq/wallet-ui/styles/base.css";');
    expect(css).not.toContain("--text-3xs:");
    expect(sharedBaseCss).toContain("--text-3xs: 0.5625rem;");
    expect(sharedBaseCss).toContain("--text-2xs: 0.625rem;");
    expect(sharedBaseCss).toContain("--text-caption: 0.6875rem;");
    expect(sharedBaseCss).toContain("--text-display-sm: 1.75rem;");
    expect(sharedBaseCss).toContain("--text-display-md: 2rem;");
    expect(sharedBaseCss).toContain("--text-display-lg: 2.75rem;");
  });

  it("imports shared @turq/wallet-ui/styles/fonts.css with a single Plus Jakarta Sans 400 700 and JetBrains Mono 400 600 declaration", () => {
    expect(css).toContain('@import "@turq/wallet-ui/styles/fonts.css";');
    expect(css).not.toContain("@font-face");

    const plusJakartaRules = sharedFontsCss.match(
      /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*\}/g,
    );
    expect(plusJakartaRules).toHaveLength(1);
    expect(sharedFontsCss).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*font-weight:\s*400\s+700;[^}]*plus-jakarta-sans-400-normal\.woff2/,
    );
    expect(sharedFontsCss).not.toContain("plus-jakarta-sans-600-normal.woff2");
    expect(sharedFontsCss).toMatch(
      /@font-face\s*\{[^}]*font-family:\s*"JetBrains Mono";[^}]*font-weight:\s*400\s+600;[^}]*jetbrains-mono-400-normal\.woff2/,
    );
  });

  it("inherits font-size-adjust: from-font on html, body and .font-mono from shared base.css", () => {
    expect(sharedBaseCss).toMatch(/html,\s*body\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(sharedBaseCss).toMatch(/\.font-mono\s*\{[^}]*font-size-adjust:\s*from-font\s*;/);
    expect(css).not.toContain("font-size-adjust");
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
