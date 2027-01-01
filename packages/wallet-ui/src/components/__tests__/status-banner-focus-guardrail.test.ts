import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const WALLET_UI_SRC_ROOT = path.resolve(import.meta.dirname, "../..");
const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const SOURCE_FILE_PATTERN = /\.(?:ts|tsx|mts)$/;
const TEST_FILE_PATTERN = /\.(?:test|spec|e2e)\.(?:ts|tsx|mts)$/;
const INTERACTIVE_BUTTON_TAGS = new Set(["button", "CompactTextButton", "CompactIconButton"]);
const OPT_OUT_MARKER = "focus-guardrail-allow:";

export interface StatusBannerFocusViolation {
  file: string;
  line: number;
  reason: string;
}

function collectProductionSourceFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "testing" || entry.name === "test-utils") {
        continue;
      }
      collectProductionSourceFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (
      entry.isFile() &&
      SOURCE_FILE_PATTERN.test(entry.name) &&
      !TEST_FILE_PATTERN.test(entry.name)
    ) {
      out.push(path.join(dir, entry.name));
    }
  }
}

function hasInteractiveButtonDescendant(node: ts.JsxElement): boolean {
  let found = false;

  const visit = (child: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      const opening = ts.isJsxElement(child) ? child.openingElement : child;
      if (ts.isIdentifier(opening.tagName) && INTERACTIVE_BUTTON_TAGS.has(opening.tagName.text)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(child, visit);
  };

  for (const child of node.children) {
    visit(child);
    if (found) return true;
  }

  return false;
}

function hasRestoreFocusToAttribute(opening: ts.JsxOpeningElement): boolean {
  for (const prop of opening.attributes.properties) {
    if (
      ts.isJsxAttribute(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "restoreFocusTo"
    ) {
      return true;
    }
  }
  return false;
}

function getConditionalUnmountReason(node: ts.JsxElement): string | null {
  let current: ts.Node = node;
  let immediate = true;

  while (current.parent) {
    const parent = current.parent;

    if (ts.isParenthesizedExpression(parent) || ts.isJsxFragment(parent)) {
      current = parent;
      continue;
    }

    if (
      immediate &&
      ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
      parent.right === current
    ) {
      return `wrapped in conditional \`${parent.operatorToken.getText()}\` unmount expression`;
    }

    if (
      immediate &&
      ts.isConditionalExpression(parent) &&
      (parent.whenTrue === current || parent.whenFalse === current)
    ) {
      return "wrapped in conditional ternary `? :` unmount expression";
    }

    if (
      ts.isIfStatement(parent) &&
      (parent.thenStatement === current || parent.elseStatement === current)
    ) {
      return "conditionally rendered inside `if`/`else` branch";
    }

    if (ts.isSwitchStatement(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      return "conditionally rendered inside `switch` branch";
    }

    if (ts.isFunctionLike(parent)) {
      return null;
    }

    if (
      ts.isJsxElement(parent) ||
      ts.isJsxExpression(parent) ||
      ts.isJsxAttribute(parent) ||
      ts.isJsxAttributes(parent) ||
      ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isReturnStatement(parent) ||
      ts.isBlock(parent)
    ) {
      immediate = false;
      current = parent;
      continue;
    }

    return null;
  }

  return null;
}

function hasOptOutComment(source: string, sourceFile: ts.SourceFile, node: ts.JsxElement): boolean {
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const lines = source.split(/\r?\n/);
  const startLine = Math.max(0, line - 3);
  for (let i = startLine; i <= line; i += 1) {
    if (lines[i]?.includes(OPT_OUT_MARKER)) {
      return true;
    }
  }
  return false;
}

export function findStatusBannerFocusViolations(
  source: string,
  relPath: string,
): StatusBannerFocusViolation[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const violations: StatusBannerFocusViolation[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isJsxElement(node) &&
      ts.isIdentifier(node.openingElement.tagName) &&
      node.openingElement.tagName.text === "StatusBanner"
    ) {
      if (hasInteractiveButtonDescendant(node) && !hasOptOutComment(source, sourceFile, node)) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        const conditionalReason = getConditionalUnmountReason(node);
        const hasRestoreFocus = hasRestoreFocusToAttribute(node.openingElement);

        if (conditionalReason) {
          violations.push({
            file: relPath,
            line,
            reason: `<StatusBanner> with interactive button is ${conditionalReason}; use <ActionRetryBanner restoreFocusTo={...} /> or <StatusMessage restoreFocusTo={...}> instead`,
          });
        } else if (!hasRestoreFocus) {
          violations.push({
            file: relPath,
            line,
            reason:
              "<StatusBanner> with interactive button lacks `restoreFocusTo`; use <ActionRetryBanner restoreFocusTo={...} /> or <StatusMessage restoreFocusTo={...}> (or add a verified `focus-guardrail-allow:` comment)",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return violations;
}

describe("StatusBanner interactive focus-recovery guardrail", () => {
  it("flags conditional and unguarded StatusBanner elements containing button children", () => {
    const conditionalRetryFixture = `
      export function Demo({ error }: { error: string | null }) {
        return <div>{error && <StatusBanner><button>Retry</button></StatusBanner>}</div>;
      }
    `;
    const conditionalViolations = findStatusBannerFocusViolations(
      conditionalRetryFixture,
      "packages/wallet-ui/src/components/views/demo.tsx",
    );
    expect(conditionalViolations).toHaveLength(1);
    expect(conditionalViolations[0]?.reason).toContain("&&");

    const liveFalseConditionalFixture = `
      export function Demo({ error, onRetry }: { error: string | null; onRetry: () => void }) {
        return (
          <div>
            {error && (
              <StatusBanner tone="alert" live={false}>
                <p>{error}</p>
                <button type="button" onClick={onRetry}>Retry</button>
              </StatusBanner>
            )}
          </div>
        );
      }
    `;
    expect(
      findStatusBannerFocusViolations(
        liveFalseConditionalFixture,
        "packages/wallet-ui/src/components/views/demo.tsx",
      ),
    ).toHaveLength(1);

    const unconditionalMissingRestoreFocusFixture = `
      export function Demo({ error, onRetry }: { error: string | null; onRetry: () => void }) {
        return (
          <StatusBanner tone="alert">
            {error ? <button type="button" onClick={onRetry}>Retry</button> : null}
          </StatusBanner>
        );
      }
    `;
    const missingPropViolations = findStatusBannerFocusViolations(
      unconditionalMissingRestoreFocusFixture,
      "packages/wallet-ui/src/components/views/demo.tsx",
    );
    expect(missingPropViolations).toHaveLength(1);
    expect(missingPropViolations[0]?.reason).toContain("restoreFocusTo");

    const ternaryCompactButtonFixture = `
      export function Demo({ error, onRetry }: { error: string | null; onRetry: () => void }) {
        return (
          <div>
            {error ? (
              <StatusBanner tone="alert">
                <CompactTextButton onClick={onRetry}>Try again</CompactTextButton>
              </StatusBanner>
            ) : null}
          </div>
        );
      }
    `;
    expect(
      findStatusBannerFocusViolations(
        ternaryCompactButtonFixture,
        "packages/wallet-ui/src/components/views/demo.tsx",
      ),
    ).toHaveLength(1);
  });

  it("allows text-only StatusBanners, ActionRetryBanner, and explicit focus-guardrail-allow exceptions", () => {
    const passingFixtures = `
      export function Demo({
        error,
        onRetry,
        targetRef,
      }: {
        error: string | null;
        onRetry: () => void;
        targetRef: React.RefObject<HTMLHeadingElement | null>;
      }) {
        return (
          <div>
            <StatusBanner tone="alert">{error}</StatusBanner>
            {error && <StatusBanner tone="alert" live={false}>{error}</StatusBanner>}
            <ActionRetryBanner message={error} onRetry={onRetry} restoreFocusTo={targetRef} />
            {/* focus-guardrail-allow: opens modal dialog which restores focus on close */}
            <StatusBanner tone="alert">
              {error ? <button type="button" onClick={onRetry}>Open dialog</button> : null}
            </StatusBanner>
          </div>
        );
      }
    `;
    expect(
      findStatusBannerFocusViolations(
        passingFixtures,
        "packages/wallet-ui/src/components/views/demo.tsx",
      ),
    ).toEqual([]);
  });

  it("passes on all production files in packages/wallet-ui/src/", () => {
    const sourceFiles: string[] = [];
    collectProductionSourceFiles(WALLET_UI_SRC_ROOT, sourceFiles);
    expect(sourceFiles.length).toBeGreaterThan(0);

    const violations: StatusBannerFocusViolation[] = [];
    for (const absPath of sourceFiles) {
      const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
      const source = readFileSync(absPath, "utf8");
      violations.push(...findStatusBannerFocusViolations(source, relPath));
    }

    expect(
      violations,
      `Found StatusBanner elements with interactive buttons lacking focus recovery:\n${violations
        .map((v) => `  - ${v.file}:${v.line}: ${v.reason}`)
        .join("\n")}`,
    ).toEqual([]);
  });
});
