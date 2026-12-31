import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  FLUID_BUTTON_BASE_CLASS,
  FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES,
  FLUID_BUTTON_SIZE_CLASSES,
  FluidButton,
  fluidButtonClassName,
  fluidButtonSizeClassName,
} from "../../primitives";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

const BUTTON_OR_LINK_TAGS = new Set([
  "button",
  "a",
  "Link",
  "LinkComponent",
  "CopyButton",
  "FluidButton",
  "CompactTextButton",
  "CompactTextLink",
  "CompactActionLink",
]);

interface FixedHeightViolation {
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

function findUnpairedFixedHeights(classExpr: string): string[] {
  const tokenRegex = /(?:^|[\s"'`])((?:[a-z0-9@/_[\]-]+:)*)([hw])-(8|9|10|11)(?=$|[\s"'`])/g;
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
 * Scans TSX source text for `<button>`, `<a>`, `<Link>`, `<CopyButton>`, and
 * related interactive control opening tags that set fixed `h-8`..`h-11` classes
 * without a matching square `w-8`..`w-11` class at the same variant prefix.
 */
function findFixedHeightControlViolations(source: string, file: string): FixedHeightViolation[] {
  const violations: FixedHeightViolation[] = [];
  const tagStartRegex = /<([A-Za-z][A-Za-z0-9]*)(?=[\s/>])/g;

  for (const match of source.matchAll(tagStartRegex)) {
    const tagName = match[1];
    if (!tagName || !BUTTON_OR_LINK_TAGS.has(tagName)) continue;

    const tagStart = match.index;
    let i = tagStart + 1 + tagName.length;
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
        const tagText = source.slice(tagStart, i + 1);
        const classExpr = extractClassNameExpr(tagText);
        if (classExpr) {
          const tokens = findUnpairedFixedHeights(classExpr);
          if (tokens.length > 0) {
            violations.push({
              file,
              line: lineNumberAt(source, tagStart),
              tag: tagName,
              tokens,
            });
          }
        }
        break;
      }
      i += 1;
    }
  }

  return violations;
}

describe("Fluid button helpers and static fixed-height guard", () => {
  it("maps every fluid size tier to min-h-*, balanced vertical padding, and leading-snug", () => {
    expect(FLUID_BUTTON_BASE_CLASS).toBe(
      "turq-action-control inline-flex items-center justify-center",
    );
    expect(FLUID_BUTTON_SIZE_CLASSES).toEqual({
      sm: "min-h-8 py-1.5 leading-snug",
      md: "min-h-9 py-1.5 leading-snug",
      lg: "min-h-10 py-2 leading-snug",
      xl: "min-h-11 py-2 leading-snug",
    });
    expect(fluidButtonSizeClassName("sm-to-md")).toBe("min-h-8 py-1.5 leading-snug sm:min-h-9");
    expect(fluidButtonSizeClassName("md-to-lg-wallet")).toBe(
      "min-h-9 py-1.5 leading-snug @sm/wallet:min-h-10 @sm/wallet:py-2",
    );
    expect(fluidButtonSizeClassName("lg-to-xl")).toBe("min-h-10 py-2 leading-snug sm:min-h-11");
    expect(fluidButtonSizeClassName("lg-to-xl-wallet")).toBe(
      "min-h-10 py-2 leading-snug @sm/wallet:min-h-11",
    );
    expect(fluidButtonSizeClassName("lg-to-xl-dialog")).toBe(
      "min-h-10 py-2 leading-snug @sm/dialog:min-h-11",
    );
    expect(Object.keys(FLUID_BUTTON_RESPONSIVE_SIZE_CLASSES)).toHaveLength(9);
  });

  it("composes centered flex alignment and fluid height classes via fluidButtonClassName and FluidButton", () => {
    expect(fluidButtonClassName("xl", "w-full rounded-full bg-primary")).toBe(
      "turq-action-control inline-flex items-center justify-center min-h-11 py-2 leading-snug w-full rounded-full bg-primary",
    );

    const html = renderToStaticMarkup(
      createElement(
        FluidButton,
        {
          size: "md",
          id: "fluid-cta",
          className: "rounded-full bg-primary px-4 text-xs font-semibold text-on-primary",
        },
        "Continue",
      ),
    );
    expect(html).toContain('type="button"');
    expect(html).toContain('id="fluid-cta"');
    expect(html).toContain("turq-action-control inline-flex items-center justify-center");
    expect(html).toContain("min-h-9 py-1.5 leading-snug");
    expect(html).toContain(">Continue</button>");
  });

  it("includes fluid-button.tsx in apps/pulse Tailwind @source directives", () => {
    const pulseCss = readFileSync(resolve(REPO_ROOT, "apps/pulse/src/index.css"), "utf8");
    expect(pulseCss).toContain(
      '@source "../../../packages/wallet-ui/src/components/fluid-button.tsx";',
    );
  });

  it("flags reintroduced fixed h-8..h-11 classes on text controls while allowing square icon buttons", () => {
    const sample = `
      export function Sample() {
        return (
          <div>
            <div className="h-10">Non-button container</div>
            <button type="button" className="inline-flex h-8 w-8 items-center justify-center sm:h-9 sm:w-9" aria-label="Theme" />
            <button type="button" className="inline-flex h-7 w-7 @sm/wallet:h-8 @sm/wallet:w-8" aria-label="Refresh" />
            <button type="button" className="inline-flex min-h-10 py-2 leading-snug">Fluid button</button>
            <button type="button" className="h-11 w-full rounded-full">Fixed height button</button>
            <a href="/" className="inline-flex h-9 items-center @sm/wallet:h-10">Fixed height link</a>
            <CopyButton className={\`inline-flex \${compact ? "h-8" : "h-10"} items-center\`} />
          </div>
        );
      }
    `;

    const violations = findFixedHeightControlViolations(sample, "sample.tsx");
    expect(violations).toEqual([
      { file: "sample.tsx", line: 9, tag: "button", tokens: ["h-11"] },
      { file: "sample.tsx", line: 10, tag: "a", tokens: ["h-9", "@sm/wallet:h-10"] },
      { file: "sample.tsx", line: 11, tag: "CopyButton", tokens: ["h-8", "h-10"] },
    ]);
  });

  it("keeps packages/wallet-ui, apps/web, apps/pulse, and apps/extension free of fixed h-8..h-11 text-bearing buttons and links", () => {
    const files = [
      ...collectTsxFiles(resolve(REPO_ROOT, "packages/wallet-ui/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/web/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/pulse/src")),
      ...collectTsxFiles(resolve(REPO_ROOT, "apps/extension")),
    ];

    const violations: FixedHeightViolation[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      violations.push(...findFixedHeightControlViolations(content, relative(REPO_ROOT, file)));
    }

    expect(violations).toEqual([]);
  });
});
