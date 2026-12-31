import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "../../../../..");

const WORKSPACE_STYLESHEETS = [
  "packages/wallet-ui/src/styles/base.css",
  "packages/wallet-ui/src/styles/a11y.css",
  "apps/web/src/app/globals.css",
  "apps/extension/assets/globals.css",
  "apps/pulse/src/index.css",
] as const;

const ALLOWED_TOP_LEVEL_STATEMENT_AT_RULES = new Set([
  "@import",
  "@source",
  "@charset",
  "@namespace",
  "@layer",
]);

const ALLOWED_TOP_LEVEL_BLOCK_AT_RULES = new Set([
  "@font-face",
  "@theme",
  "@keyframes",
  "@utility",
]);

const TRANSPARENT_GROUPING_AT_RULES = new Set([
  "@media",
  "@supports",
  "@container",
  "@starting-style",
]);

const ALLOWED_ROOT_THEME_PROPS = new Set(["color-scheme", "accent-color"]);

interface UnlayeredRuleViolation {
  selector: string;
  line: number;
}

/**
 * Strips CSS block comments while preserving newline counts so reported line
 * numbers match the original stylesheet.
 */
function stripCommentsPreservingLines(css: string): string {
  let out = "";
  let i = 0;
  let inString: '"' | "'" | null = null;

  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];

    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < css.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) {
        out += css[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < css.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === "\n") line += 1;
  }
  return line;
}

function splitTopLevelSelectors(selectorList: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  let inString: '"' | "'" | null = null;

  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i];
    if (inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === "(" || ch === "[") {
      depth += 1;
    } else if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const part = selectorList.slice(start, i).trim();
      if (part) selectors.push(part);
      start = i + 1;
    }
  }
  const tail = selectorList.slice(start).trim();
  if (tail) selectors.push(tail);
  return selectors;
}

function parseDeclarationPropertyNames(blockBody: string): string[] {
  const propNames: string[] = [];
  let depth = 0;
  let start = 0;
  let inString: '"' | "'" | null = null;

  const flush = (end: number) => {
    const decl = blockBody.slice(start, end).trim();
    if (!decl) return;
    const colonIdx = decl.indexOf(":");
    if (colonIdx !== -1) {
      propNames.push(decl.slice(0, colonIdx).trim().toLowerCase());
    }
  };

  for (let i = 0; i < blockBody.length; i += 1) {
    const ch = blockBody[i];
    if (inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === "(" || ch === "[") {
      depth += 1;
    } else if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
    } else if (ch === ";" && depth === 0) {
      flush(i);
      start = i + 1;
    }
  }
  flush(blockBody.length);
  return propNames;
}

function isAllowedTopLevelRootRule(selectorText: string, blockBody: string): boolean {
  const selectors = splitTopLevelSelectors(selectorText);
  if (selectors.length === 0) return false;

  const propNames = parseDeclarationPropertyNames(blockBody);
  if (propNames.length === 0) return false;

  const allCustomProps = propNames.every((name) => name.startsWith("--"));
  const allRootTokenOrThemeProps = propNames.every(
    (name) => name.startsWith("--") || ALLOWED_ROOT_THEME_PROPS.has(name),
  );

  const isRootSelector = (sel: string) => /^:root(?:$|:(?:has|not)\()/.test(sel);
  const isRootSurfaceSelector = (sel: string) => /^html\[data-turq-surface="[^"]+"\]$/.test(sel);

  if (selectors.every(isRootSelector)) {
    return allRootTokenOrThemeProps;
  }
  if (selectors.every(isRootSurfaceSelector)) {
    return allCustomProps;
  }
  return false;
}

function findMatchingBrace(css: string, openBraceIdx: number): number {
  let depth = 0;
  let inString: '"' | "'" | null = null;

  for (let i = openBraceIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findUnlayeredStyleRules(css: string): UnlayeredRuleViolation[] {
  const cleaned = stripCommentsPreservingLines(css);
  const violations: UnlayeredRuleViolation[] = [];

  const scanBlock = (start: number, end: number, inLayer: boolean) => {
    let i = start;
    while (i < end) {
      while (i < end && /\s/.test(cleaned[i] ?? "")) {
        i += 1;
      }
      if (i >= end) break;

      const preludeStart = i;
      let inString: '"' | "'" | null = null;
      let parenDepth = 0;
      let delimiter: "{" | ";" | null = null;

      while (i < end) {
        const ch = cleaned[i];
        if (inString) {
          if (ch === "\\") {
            i += 2;
            continue;
          }
          if (ch === inString) {
            inString = null;
          }
          i += 1;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inString = ch;
        } else if (ch === "(") {
          parenDepth += 1;
        } else if (ch === ")") {
          parenDepth = Math.max(0, parenDepth - 1);
        } else if (parenDepth === 0 && (ch === "{" || ch === ";")) {
          delimiter = ch;
          break;
        }
        i += 1;
      }

      if (!delimiter) break;

      const prelude = cleaned.slice(preludeStart, i).trim();

      if (delimiter === ";") {
        if (!inLayer && prelude.startsWith("@")) {
          const atRuleName = prelude.split(/[\s(]/, 1)[0]?.toLowerCase() ?? "";
          if (!ALLOWED_TOP_LEVEL_STATEMENT_AT_RULES.has(atRuleName)) {
            violations.push({
              selector: prelude,
              line: lineNumberAt(cleaned, preludeStart),
            });
          }
        }
        i += 1;
        continue;
      }

      const closeBrace = findMatchingBrace(cleaned, i);
      if (closeBrace === -1 || closeBrace >= end) {
        throw new Error(
          `Unbalanced CSS braces starting at line ${lineNumberAt(cleaned, preludeStart)}`,
        );
      }

      const bodyStart = i + 1;
      const bodyEnd = closeBrace;

      if (prelude.startsWith("@")) {
        const atRuleName = prelude.split(/[\s(]/, 1)[0]?.toLowerCase() ?? "";
        if (atRuleName === "@layer") {
          scanBlock(bodyStart, bodyEnd, true);
        } else if (ALLOWED_TOP_LEVEL_BLOCK_AT_RULES.has(atRuleName)) {
          // Allowed top-level at-rule block (e.g. @theme, @font-face, @keyframes, @utility).
        } else if (TRANSPARENT_GROUPING_AT_RULES.has(atRuleName)) {
          scanBlock(bodyStart, bodyEnd, inLayer);
        } else if (!inLayer) {
          violations.push({
            selector: prelude,
            line: lineNumberAt(cleaned, preludeStart),
          });
        }
      } else if (!inLayer) {
        const body = cleaned.slice(bodyStart, bodyEnd);
        if (!isAllowedTopLevelRootRule(prelude, body)) {
          violations.push({
            selector: prelude.replace(/\s+/g, " "),
            line: lineNumberAt(cleaned, preludeStart),
          });
        }
      }

      i = closeBrace + 1;
    }
  };

  scanBlock(0, cleaned.length, false);
  return violations;
}

describe("CSS cascade-layer regression guard", () => {
  for (const relPath of WORKSPACE_STYLESHEETS) {
    it(`contains zero unlayered style rules in ${relPath}`, () => {
      const css = readFileSync(resolve(repoRoot, relPath), "utf8");
      const violations = findUnlayeredStyleRules(css);
      expect(
        violations,
        `Found unlayered style rules in ${relPath} that would override Tailwind v4 @layer utilities`,
      ).toEqual([]);
    });
  }

  it("detects simulated unlayered element, component, media, and non-token root rules", () => {
    const simulatedBadCss = `
      @import "tailwindcss";
      @theme inline {
        --color-primary: #0369a1;
      }
      :root {
        --surface: #fff;
        color-scheme: light dark;
      }
      .surface-sheet {
        border: 1px solid var(--outline-variant);
      }
      h1, h2, h3 {
        letter-spacing: -0.02em;
      }
      @media (forced-colors: active) {
        .surface-sheet {
          border: 1px solid ButtonBorder;
        }
      }
      html[data-turq-surface="popup"] {
        width: 380px;
      }
      :root {
        background-color: red;
      }
      @layer base {
        h1 { letter-spacing: -0.02em; }
      }
      @layer components {
        .surface-sheet { border: 1px solid var(--outline-variant); }
      }
    `;

    const violations = findUnlayeredStyleRules(simulatedBadCss);
    expect(violations.map((v) => v.selector)).toEqual([
      ".surface-sheet",
      "h1, h2, h3",
      ".surface-sheet",
      'html[data-turq-surface="popup"]',
      ":root",
    ]);
  });
});
