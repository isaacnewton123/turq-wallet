import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

const CHROME_LANDMARK_TAGS = new Set(["header", "nav"]);

interface FixedChromeHeightViolation {
  file: string;
  line: number;
  tag: string;
  tokens: string[];
}

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === ".next" ||
      entry === ".output" ||
      entry === ".wxt" ||
      entry === "dist" ||
      entry === "coverage" ||
      entry === "__tests__" ||
      entry === "tests"
    ) {
      continue;
    }
    const full = resolve(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function skipQuotedString(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return source.length;
}

function skipBalancedBraces(source: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedString(source, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
    i += 1;
  }
  return source.length;
}

function extractClassNameExpr(tagText: string): string | null {
  const match = /\bclassName\s*=\s*/.exec(tagText);
  if (!match) return null;
  const valueStart = match.index + match[0].length;
  const firstChar = tagText[valueStart];
  if (firstChar === '"' || firstChar === "'") {
    const end = skipQuotedString(tagText, valueStart);
    return tagText.slice(valueStart, end);
  }
  if (firstChar === "{") {
    const end = skipBalancedBraces(tagText, valueStart);
    return tagText.slice(valueStart, end);
  }
  return null;
}

function findUnpairedFixedChromeHeights(classExpr: string): string[] {
  const tokenRegex = /(?:^|[\s"'`])((?:[a-z0-9@/_[\]-]+:)*)([hw])-(11|14|16)(?=$|[\s"'`])/g;
  const heights: Array<{ full: string; prefix: string; size: string }> = [];
  const widths = new Set<string>();

  for (const match of classExpr.matchAll(tokenRegex)) {
    const prefix = match[1] ?? "";
    const axis = match[2];
    const size = match[3] ?? "";
    if (axis === "h") {
      heights.push({ full: `${prefix}h-${size}`, prefix, size });
    } else if (axis === "w") {
      widths.add(`${prefix}w-${size}`);
    }
  }

  return heights
    .filter(({ prefix, size }) => !widths.has(`${prefix}w-${size}`))
    .map(({ full }) => full);
}

/**
 * Scans TSX source text for `<header>` and `<nav>` landmarks (and any nested
 * layout containers inside them) that set fixed `h-11`, `h-14`, or `h-16`
 * classes without a matching square `w-11`/`w-14`/`w-16` class at the same
 * variant prefix.
 */
function findFixedChromeHeightViolations(
  source: string,
  file: string,
): FixedChromeHeightViolation[] {
  const violations: FixedChromeHeightViolation[] = [];
  const tagRegex = /<(\/?)([A-Za-z][A-Za-z0-9]*)(?=[\s/>])/g;

  let chromeDepth = 0;

  for (const match of source.matchAll(tagRegex)) {
    const isClosing = match[1] === "/";
    const tagName = match[2];
    if (!tagName) continue;

    if (isClosing) {
      if (CHROME_LANDMARK_TAGS.has(tagName) && chromeDepth > 0) {
        chromeDepth -= 1;
      }
      continue;
    }

    const isLandmark = CHROME_LANDMARK_TAGS.has(tagName);
    const shouldCheck = isLandmark || chromeDepth > 0;

    const tagStart = match.index;
    let i = tagStart + 1 + tagName.length;
    let tagEnd = -1;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '"' || ch === "'" || ch === "`") {
        i = skipQuotedString(source, i);
        continue;
      }
      if (ch === "{") {
        i = skipBalancedBraces(source, i);
        continue;
      }
      if (ch === ">") {
        tagEnd = i;
        break;
      }
      i += 1;
    }

    if (tagEnd === -1) continue;

    const tagText = source.slice(tagStart, tagEnd + 1);
    const isSelfClosing = tagText.endsWith("/>");

    if (shouldCheck) {
      const classExpr = extractClassNameExpr(tagText);
      if (classExpr) {
        const tokens = findUnpairedFixedChromeHeights(classExpr);
        if (tokens.length > 0) {
          violations.push({
            file,
            line: lineNumberAt(source, tagStart),
            tag: tagName,
            tokens,
          });
        }
      }
    }

    if (isLandmark && !isSelfClosing) {
      chromeDepth += 1;
    }
  }

  return violations;
}

describe("Shell header and navigation fluid height guard", () => {
  it("flags reintroduced fixed h-11, h-14, and h-16 classes on <header> and <nav> containers while allowing min-h-* and square boxes", () => {
    const sample = `
      export function Sample() {
        return (
          <div>
            <div className="h-16">Non-chrome container</div>
            <header className="mx-auto flex min-h-14 py-1.5 sm:min-h-16 sm:py-2">
              <div className="h-11 w-11 rounded-full" />
              <span>Fluid header</span>
            </header>
            <header className="mx-auto flex h-14 sm:h-16">Direct fixed header</header>
            <header className="sticky top-0">
              <div className={\`flex \${compact ? "h-11 px-3" : "h-14 px-4"}\`}>Nested fixed header</div>
            </header>
            <nav aria-label="Bottom nav">
              <div className="grid h-14 sm:h-16">Nested fixed nav</div>
            </nav>
          </div>
        );
      }
    `;

    const violations = findFixedChromeHeightViolations(sample, "sample.tsx");
    expect(violations).toEqual([
      { file: "sample.tsx", line: 10, tag: "header", tokens: ["h-14", "sm:h-16"] },
      { file: "sample.tsx", line: 12, tag: "div", tokens: ["h-11", "h-14"] },
      { file: "sample.tsx", line: 15, tag: "div", tokens: ["h-14", "sm:h-16"] },
    ]);
  });

  it("keeps packages/wallet-ui, apps/web, apps/pulse, and apps/extension shell headers and navs free of fixed h-11, h-14, and h-16 classes", () => {
    const files = [
      ...collectTsxFiles(resolve(REPO_ROOT, "packages/wallet-ui/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/web/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/pulse/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/extension")),
    ];

    const violations: FixedChromeHeightViolation[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      violations.push(...findFixedChromeHeightViolations(content, relative(REPO_ROOT, file)));
    }

    expect(violations).toEqual([]);
  });
});
