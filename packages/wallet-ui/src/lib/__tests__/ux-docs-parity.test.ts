import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const currentDir = import.meta.dirname;
const repoRoot = resolve(currentDir, "../../../../..");

const UX_DOC_PATH = "docs/ux-and-design-system.md";
const BASE_CSS_PATH = "packages/wallet-ui/src/styles/base.css";
const PACKAGE_JSON_PATH = "packages/wallet-ui/package.json";
const PACKAGE_PREFIX = "@turq/wallet-ui";
const PACKAGE_DIR_PREFIX = "packages/wallet-ui/";

interface LightDarkValues {
  light: string;
  dark: string;
}

interface DocTokenRow {
  token: string;
  dark: string;
  light: string;
}

interface DocExportRow {
  subpath: string;
  sourceFile: string;
}

type ExportTarget = string | { default?: string; types?: string };

interface PackageJsonExports {
  exports?: Record<string, ExportTarget>;
}

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function splitTopLevelComma(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function parseBaseCssLightDarkTokens(css: string): Map<string, LightDarkValues> {
  const tokens = new Map<string, LightDarkValues>();
  const rootMatch = /:root\s*\{([\s\S]*?)\}/.exec(css);
  if (!rootMatch) return tokens;

  const rootBody = rootMatch[1] ?? "";
  const declRegex = /(--[a-z0-9-]+)\s*:\s*light-dark\(([^;]+)\)\s*;/gi;

  for (const match of rootBody.matchAll(declRegex)) {
    const token = match[1]?.trim();
    const argsRaw = match[2]?.trim();
    if (!token || !argsRaw) continue;

    const parts = splitTopLevelComma(argsRaw);
    if (parts.length !== 2) continue;
    const [light, dark] = parts;
    if (light && dark) {
      tokens.set(token, { light, dark });
    }
  }

  return tokens;
}

function parseMarkdownTableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  const cells = trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
  if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
    return null;
  }
  return cells;
}

function parseDocTokenRows(markdown: string): DocTokenRow[] {
  const rows: DocTokenRow[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = parseMarkdownTableCells(line);
    if (!cells || cells.length < 3) continue;
    const token = stripBackticks(cells[0] ?? "");
    if (!token.startsWith("--")) continue;
    rows.push({
      token,
      dark: stripBackticks(cells[1] ?? ""),
      light: stripBackticks(cells[2] ?? ""),
    });
  }
  return rows;
}

function parseDocExportRows(markdown: string): DocExportRow[] {
  const rows: DocExportRow[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = parseMarkdownTableCells(line);
    if (!cells || cells.length < 2) continue;
    const pkgSpecifier = stripBackticks(cells[0] ?? "");
    if (pkgSpecifier !== PACKAGE_PREFIX && !pkgSpecifier.startsWith(`${PACKAGE_PREFIX}/`)) {
      continue;
    }
    const subpath =
      pkgSpecifier === PACKAGE_PREFIX ? "." : `.${pkgSpecifier.slice(PACKAGE_PREFIX.length)}`;
    rows.push({
      subpath,
      sourceFile: stripBackticks(cells[1] ?? ""),
    });
  }
  return rows;
}

function resolveExportTarget(target: ExportTarget): string | null {
  if (typeof target === "string") return target;
  if (typeof target.default === "string") return target.default;
  return null;
}

function normalizeSourcePath(exportTarget: string): string {
  const stripped = exportTarget.startsWith("./") ? exportTarget.slice(2) : exportTarget;
  return `${PACKAGE_DIR_PREFIX}${stripped}`;
}

function isSharedUiExport(subpath: string, target: string): boolean {
  if (subpath === "." || subpath === "./primitives") return true;
  if (subpath.startsWith("./testing/") || subpath.startsWith("./views/")) return false;
  if (subpath.startsWith("./styles/")) return true;
  return target.startsWith("./src/components/") && !target.startsWith("./src/components/views/");
}

function findTokenParityViolations(
  docRows: DocTokenRow[],
  cssTokens: Map<string, LightDarkValues>,
): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();

  for (const row of docRows) {
    if (seen.has(row.token)) {
      violations.push(`Duplicate token row for ${row.token} in ${UX_DOC_PATH}`);
      continue;
    }
    seen.add(row.token);

    const cssVal = cssTokens.get(row.token);
    if (!cssVal) {
      violations.push(
        `Documented token ${row.token} in ${UX_DOC_PATH} is missing a light-dark() definition in ${BASE_CSS_PATH}`,
      );
      continue;
    }

    if (row.dark !== cssVal.dark) {
      violations.push(
        `Token ${row.token} dark value mismatch: ${UX_DOC_PATH} has "${row.dark}", ${BASE_CSS_PATH} has "${cssVal.dark}"`,
      );
    }
    if (row.light !== cssVal.light) {
      violations.push(
        `Token ${row.token} light value mismatch: ${UX_DOC_PATH} has "${row.light}", ${BASE_CSS_PATH} has "${cssVal.light}"`,
      );
    }
  }

  return violations;
}

function findExportParityViolations(
  docRows: DocExportRow[],
  exportsMap: Record<string, ExportTarget>,
): string[] {
  const violations: string[] = [];
  const documentedSubpaths = new Set<string>();

  for (const row of docRows) {
    if (documentedSubpaths.has(row.subpath)) {
      violations.push(`Duplicate export row for "${row.subpath}" in ${UX_DOC_PATH}`);
      continue;
    }
    documentedSubpaths.add(row.subpath);

    const rawTarget = exportsMap[row.subpath];
    if (!rawTarget) {
      violations.push(
        `Documented subpath "${row.subpath}" in ${UX_DOC_PATH} does not exist in ${PACKAGE_JSON_PATH}`,
      );
      continue;
    }

    const resolvedTarget = resolveExportTarget(rawTarget);
    const expectedSource = resolvedTarget ? normalizeSourcePath(resolvedTarget) : null;
    if (!expectedSource || row.sourceFile !== expectedSource) {
      violations.push(
        `Subpath "${row.subpath}" source mismatch: ${UX_DOC_PATH} has "${row.sourceFile}", ${PACKAGE_JSON_PATH} maps to "${expectedSource ?? String(rawTarget)}"`,
      );
    }
  }

  for (const [subpath, rawTarget] of Object.entries(exportsMap)) {
    const resolvedTarget = resolveExportTarget(rawTarget);
    if (!resolvedTarget || !isSharedUiExport(subpath, resolvedTarget)) continue;
    if (!documentedSubpaths.has(subpath)) {
      violations.push(
        `Shared UI subpath "${subpath}" (${normalizeSourcePath(resolvedTarget)}) in ${PACKAGE_JSON_PATH} is missing from the export table in ${UX_DOC_PATH}`,
      );
    }
  }

  return violations;
}

describe("UX docs parity guard", () => {
  const uxDoc = readFileSync(resolve(repoRoot, UX_DOC_PATH), "utf8");
  const baseCss = readFileSync(resolve(repoRoot, BASE_CSS_PATH), "utf8");
  const pkgJson = JSON.parse(
    readFileSync(resolve(repoRoot, PACKAGE_JSON_PATH), "utf8"),
  ) as PackageJsonExports;
  const exportsMap = pkgJson.exports ?? {};

  it("matches every documented color token against light-dark() definitions in base.css", () => {
    const cssTokens = parseBaseCssLightDarkTokens(baseCss);
    const docRows = parseDocTokenRows(uxDoc);

    expect(docRows.length).toBeGreaterThan(0);
    expect(
      findTokenParityViolations(docRows, cssTokens),
      `Color token table in ${UX_DOC_PATH} diverged from ${BASE_CSS_PATH}`,
    ).toEqual([]);
  });

  it("matches every documented @turq/wallet-ui subpath export and covers all shared UI exports", () => {
    const docRows = parseDocExportRows(uxDoc);

    expect(docRows.length).toBeGreaterThan(0);
    expect(docRows.some((row) => row.subpath === "./agent-setup-card")).toBe(true);
    expect(docRows.some((row) => row.subpath === "./testnet-badge")).toBe(true);
    expect(
      findExportParityViolations(docRows, exportsMap),
      `Export index table in ${UX_DOC_PATH} diverged from ${PACKAGE_JSON_PATH}`,
    ).toEqual([]);
  });

  it("declares base.css and package.json as canonical sources", () => {
    expect(uxDoc).toContain("**Canonical source:** `packages/wallet-ui/src/styles/base.css`");
    expect(uxDoc).toContain("**Canonical source:** `packages/wallet-ui/package.json`");
  });

  it("detects mutated hex tokens and missing or mismatched export rows with clear messages", () => {
    const cssTokens = parseBaseCssLightDarkTokens(baseCss);
    const mutatedTokenDoc = uxDoc.replace(
      "| `--surface`            | `#000000`",
      "| `--surface`            | `#0b0f14`",
    );
    const tokenViolations = findTokenParityViolations(
      parseDocTokenRows(mutatedTokenDoc),
      cssTokens,
    );
    expect(tokenViolations).toHaveLength(1);
    expect(tokenViolations[0]).toContain("--surface");
    expect(tokenViolations[0]).toContain("#0b0f14");
    expect(tokenViolations[0]).toContain("#000000");

    const missingExportDoc = uxDoc
      .split(/\r?\n/)
      .filter((line) => !line.includes("`@turq/wallet-ui/testnet-badge`"))
      .join("\n");
    const exportViolations = findExportParityViolations(
      parseDocExportRows(missingExportDoc),
      exportsMap,
    );
    expect(exportViolations).toHaveLength(1);
    expect(exportViolations[0]).toContain("./testnet-badge");
    expect(exportViolations[0]).toContain("missing from the export table");
  });
});
