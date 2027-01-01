import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const SCAN_ROOTS = ["packages", "apps"] as const;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".output",
  ".wxt",
  "build",
  "coverage",
  "target",
]);
const SOURCE_FILE_PATTERN = /\.(?:ts|tsx|mts)$/;
const TEST_FILE_PATTERN = /\.(?:test|spec|e2e)\.(?:ts|tsx|mts)$/;

const LIVE_REGION_COMPONENTS = new Set(["StatusBanner", "ReviewErrorBox", "StatusMessage"]);

/**
 * Intentional always-mounted live-region primitives that legitimately render raw
 * `role="alert"` or `role="status"` DOM nodes.
 */
const ALLOWED_RAW_LIVE_REGION_FILES = new Set([
  "packages/wallet-ui/src/components/status-banner.tsx",
  "packages/wallet-ui/src/components/status-message.tsx",
  "packages/wallet-ui/src/components/review-card.tsx",
  "packages/wallet-ui/src/components/toast-viewport.tsx",
  "packages/wallet-ui/src/components/copy-button.tsx",
  "packages/wallet-ui/src/context/live-announcer.tsx",
]);

/**
 * Static-prop- or context-gated live-region mounts (not tied to dynamic async/validation state):
 * - `copy-button.tsx`: `liveStatus ? <span role="status">` opts into a sibling live region for the
 *   button's lifetime based on a static caller configuration prop.
 * - `toast-viewport.tsx`: `!liveAnnouncer && (<>...</>)` mounts fallback live regions only when
 *   rendered standalone outside `LiveAnnouncerProvider`.
 */
const ALLOWED_STATIC_CONDITIONAL_FILES = new Set([
  "packages/wallet-ui/src/components/copy-button.tsx",
  "packages/wallet-ui/src/components/toast-viewport.tsx",
]);

interface LiveRegionViolation {
  file: string;
  line: number;
  kind: string;
  reason: string;
}

function collectSourceFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        collectSourceFiles(path.join(dir, entry.name), out);
      }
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

function extractRoleLiveKind(attr: ts.JsxAttribute): "alert" | "status" | null {
  const init = attr.initializer;
  if (!init) return null;
  if (ts.isStringLiteral(init)) {
    return init.text === "alert" || init.text === "status" ? init.text : null;
  }
  if (ts.isJsxExpression(init) && init.expression) {
    const expr = init.expression;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      return expr.text === "alert" || expr.text === "status" ? expr.text : null;
    }
    let found: "alert" | "status" | null = null;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (
        (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
        (n.text === "alert" || n.text === "status")
      ) {
        found = n.text;
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(expr);
    return found;
  }
  return null;
}

function hasExplicitLiveFalse(opening: ts.JsxOpeningLikeElement): boolean {
  for (const prop of opening.attributes.properties) {
    if (
      ts.isJsxAttribute(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "live" &&
      prop.initializer &&
      ts.isJsxExpression(prop.initializer) &&
      prop.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword
    ) {
      return true;
    }
  }
  return false;
}

function classifyLiveRegionElement(
  opening: ts.JsxOpeningLikeElement,
): { label: string; isRaw: boolean } | null {
  if (ts.isIdentifier(opening.tagName) && LIVE_REGION_COMPONENTS.has(opening.tagName.text)) {
    if (
      (opening.tagName.text === "StatusBanner" || opening.tagName.text === "ReviewErrorBox") &&
      hasExplicitLiveFalse(opening)
    ) {
      return null;
    }
    return { label: `<${opening.tagName.text}>`, isRaw: false };
  }

  for (const prop of opening.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === "role") {
      const roleKind = extractRoleLiveKind(prop);
      if (roleKind) {
        return { label: `raw role="${roleKind}"`, isRaw: true };
      }
    }
  }

  return null;
}

function getConditionalMountReason(
  jsxNode: ts.JsxElement | ts.JsxSelfClosingElement,
): string | null {
  let current: ts.Node = jsxNode;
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
      return `conditionally mounted via \`${parent.operatorToken.getText()}\``;
    }

    if (
      immediate &&
      ts.isConditionalExpression(parent) &&
      (parent.whenTrue === current || parent.whenFalse === current)
    ) {
      return "conditionally mounted via ternary `? :`";
    }

    if (
      ts.isIfStatement(parent) &&
      (parent.thenStatement === current || parent.elseStatement === current)
    ) {
      return "conditionally mounted inside `if`/`else` branch";
    }

    if (ts.isSwitchStatement(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      return "conditionally mounted inside `switch` branch";
    }

    if (ts.isFunctionLike(parent)) {
      if (
        immediate &&
        parent.parent &&
        ts.isCallExpression(parent.parent) &&
        ts.isPropertyAccessExpression(parent.parent.expression) &&
        (parent.parent.expression.name.text === "map" ||
          parent.parent.expression.name.text === "flatMap")
      ) {
        return `dynamically mounted inside \`.${parent.parent.expression.name.text}()\``;
      }
      return null;
    }

    if (ts.isReturnStatement(parent)) {
      if (immediate) {
        let blockParent: ts.Node | undefined = parent.parent;
        while (blockParent && !ts.isFunctionLike(blockParent)) {
          blockParent = blockParent.parent;
        }
        if (
          blockParent?.parent &&
          ts.isCallExpression(blockParent.parent) &&
          ts.isPropertyAccessExpression(blockParent.parent.expression) &&
          (blockParent.parent.expression.name.text === "map" ||
            blockParent.parent.expression.name.text === "flatMap")
        ) {
          return `dynamically mounted inside \`.${blockParent.parent.expression.name.text}()\``;
        }
      }
      immediate = false;
      current = parent;
      continue;
    }

    if (
      ts.isJsxElement(parent) ||
      ts.isJsxExpression(parent) ||
      ts.isJsxAttribute(parent) ||
      ts.isJsxAttributes(parent) ||
      ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isBlock(parent) ||
      ts.isExpressionStatement(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isVariableDeclarationList(parent) ||
      ts.isVariableStatement(parent) ||
      (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    ) {
      immediate = false;
      current = parent;
      continue;
    }

    return null;
  }

  return null;
}

export function findLiveRegionViolations(source: string, relPath: string): LiveRegionViolation[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const violations: LiveRegionViolation[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const classification = classifyLiveRegionElement(opening);
      if (classification) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

        if (classification.isRaw && !ALLOWED_RAW_LIVE_REGION_FILES.has(relPath)) {
          violations.push({
            file: relPath,
            line,
            kind: classification.label,
            reason:
              "raw role='alert'|'status' outside always-mounted primitives (use StatusBanner, StatusMessage, or ReviewErrorBox)",
          });
        }

        const conditionalReason = getConditionalMountReason(node);
        if (conditionalReason && !ALLOWED_STATIC_CONDITIONAL_FILES.has(relPath)) {
          violations.push({
            file: relPath,
            line,
            kind: classification.label,
            reason: conditionalReason,
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return violations;
}

describe("always-mounted live regions guardrail", () => {
  it("rejects conditionally mounted StatusBanner, ReviewErrorBox, StatusMessage, and raw alert/status elements", () => {
    const conditionalStatusBanner = `
      export function Demo({ ok }: { ok: boolean }) {
        return <div>{ok && <StatusBanner tone="status">Saved</StatusBanner>}</div>;
      }
    `;
    expect(findLiveRegionViolations(conditionalStatusBanner, "apps/web/src/demo.tsx")).toHaveLength(
      1,
    );

    const conditionalReviewErrorBox = `
      export function Demo({ err }: { err: string | null }) {
        return <div>{err ? <ReviewErrorBox>{err}</ReviewErrorBox> : null}</div>;
      }
    `;
    expect(
      findLiveRegionViolations(conditionalReviewErrorBox, "apps/web/src/demo.tsx"),
    ).toHaveLength(1);

    const conditionalStatusMessage = `
      export function Demo({ loading }: { loading: boolean }) {
        return <div>{loading && <StatusMessage>Loading…</StatusMessage>}</div>;
      }
    `;
    expect(
      findLiveRegionViolations(conditionalStatusMessage, "apps/web/src/demo.tsx"),
    ).toHaveLength(1);

    const rawAlert = `
      export function Demo({ err }: { err: string | null }) {
        return <div>{err && <p role="alert">{err}</p>}</div>;
      }
    `;
    expect(
      findLiveRegionViolations(rawAlert, "packages/wallet-ui/src/components/demo.tsx").length,
    ).toBeGreaterThanOrEqual(1);

    const mappedReviewErrorBox = `
      export function Demo({ errors }: { errors: string[] }) {
        return <div>{errors.map((e) => <ReviewErrorBox key={e}>{e}</ReviewErrorBox>)}</div>;
      }
    `;
    expect(
      findLiveRegionViolations(mappedReviewErrorBox, "packages/wallet-ui/src/components/demo.tsx"),
    ).toHaveLength(1);

    const alwaysMounted = `
      export function Demo({ err, loading }: { err: string | null; loading: boolean }) {
        return (
          <div>
            <StatusBanner tone="alert">{err}</StatusBanner>
            <ReviewErrorBox>{err}</ReviewErrorBox>
            <StatusMessage>{loading ? "Loading…" : null}</StatusMessage>
            {err && <StatusBanner tone="alert" live={false}>{err}</StatusBanner>}
            {err && <ReviewErrorBox live={false}>{err}</ReviewErrorBox>}
          </div>
        );
      }
    `;
    expect(findLiveRegionViolations(alwaysMounted, "apps/web/src/demo.tsx")).toEqual([]);
  });

  it("rejects live regions wrapped in JSX elements inside if/else and switch branches", () => {
    const elseIfAssignedReviewErrorBox = `
      export function Demo({ loading, err }: { loading: boolean; err: string | null }) {
        let view;
        if (loading) {
          view = <FullReviewScaffold>Loading…</FullReviewScaffold>;
        } else if (err) {
          view = (
            <FullReviewScaffold>
              <ReviewErrorBox compact>{err}</ReviewErrorBox>
            </FullReviewScaffold>
          );
        }
        return <>{view}</>;
      }
    `;
    const elseIfViolations = findLiveRegionViolations(
      elseIfAssignedReviewErrorBox,
      "apps/extension/components/views/demo.tsx",
    );
    expect(elseIfViolations).toHaveLength(1);
    expect(elseIfViolations[0]?.reason).toContain("if");

    const ifVarDeclReviewErrorBox = `
      export function Demo({ err }: { err: string | null }) {
        if (err) {
          const panel = (
            <FullReviewScaffold>
              <ReviewErrorBox>{err}</ReviewErrorBox>
            </FullReviewScaffold>
          );
          return panel;
        }
        return null;
      }
    `;
    expect(
      findLiveRegionViolations(ifVarDeclReviewErrorBox, "apps/extension/components/views/demo.tsx"),
    ).toHaveLength(1);

    const switchReviewErrorBox = `
      export function Demo({ state, err }: { state: string; err: string }) {
        switch (state) {
          case "error":
            return (
              <FullReviewScaffold>
                <ReviewErrorBox>{err}</ReviewErrorBox>
              </FullReviewScaffold>
            );
          default:
            return null;
        }
      }
    `;
    const switchViolations = findLiveRegionViolations(
      switchReviewErrorBox,
      "apps/extension/components/views/demo.tsx",
    );
    expect(switchViolations).toHaveLength(1);
    expect(switchViolations[0]?.reason).toContain("switch");

    const optOutLiveFalseInElseIf = `
      export function Demo({ loading, err }: { loading: boolean; err: string | null }) {
        let view;
        if (loading) {
          view = <FullReviewScaffold>Loading…</FullReviewScaffold>;
        } else if (err) {
          view = (
            <FullReviewScaffold>
              <ReviewErrorBox compact live={false}>{err}</ReviewErrorBox>
            </FullReviewScaffold>
          );
        }
        return <>{view}</>;
      }
    `;
    expect(
      findLiveRegionViolations(optOutLiveFalseInElseIf, "apps/extension/components/views/demo.tsx"),
    ).toEqual([]);
  });

  it("forbids conditionally mounted live regions and stray raw alert/status roles across packages/ and apps/", () => {
    const sourceFiles: string[] = [];
    for (const root of SCAN_ROOTS) {
      collectSourceFiles(path.join(REPO_ROOT, root), sourceFiles);
    }

    const violations: LiveRegionViolation[] = [];
    for (const absPath of sourceFiles) {
      const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
      if (relPath.includes("/testing/")) continue;
      const source = readFileSync(absPath, "utf8");
      violations.push(...findLiveRegionViolations(source, relPath));
    }

    expect(
      violations,
      `Found conditionally mounted or raw live regions:\n${violations
        .map((v) => `  - ${v.file}:${v.line} (${v.kind}): ${v.reason}`)
        .join("\n")}`,
    ).toEqual([]);
  });
});
