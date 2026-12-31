import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const ALLOWED_SHIM_PATH = "packages/wallet-ui/src/testing/dom-shim.ts";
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
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts)$/;
const INLINE_DOM_SHIM_CLASS_PATTERN = /^\s*(?:export\s+)?class\s+Fake(?:Node|Element|Document)\b/m;

function collectTestFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        collectTestFiles(path.join(dir, entry.name), out);
      }
      continue;
    }
    if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
}

function hasInlineDomShimDeclaration(source: string): boolean {
  return INLINE_DOM_SHIM_CLASS_PATTERN.test(source);
}

describe("shared DOM shim guardrail", () => {
  it("detects inline FakeNode, FakeElement, and FakeDocument class declarations", () => {
    expect(hasInlineDomShimDeclaration(`  ${"class"} FakeDocument {}`)).toBe(true);
    expect(hasInlineDomShimDeclaration(`export ${"class"} FakeElement extends FakeNode {}`)).toBe(
      true,
    );
    expect(hasInlineDomShimDeclaration(`  ${"class"} FakeNode {}`)).toBe(true);
    expect(
      hasInlineDomShimDeclaration(
        'import { setupFakeDom } from "@turq/wallet-ui/testing/dom-shim";',
      ),
    ).toBe(false);
  });

  it("forbids inline FakeNode, FakeElement, or FakeDocument classes in workspace test files", () => {
    const testFiles: string[] = [];
    for (const root of SCAN_ROOTS) {
      collectTestFiles(path.join(REPO_ROOT, root), testFiles);
    }

    const violations: string[] = [];
    for (const absPath of testFiles) {
      const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
      if (relPath === ALLOWED_SHIM_PATH) continue;
      const source = readFileSync(absPath, "utf8");
      if (hasInlineDomShimDeclaration(source)) {
        violations.push(relPath);
      }
    }

    expect(
      violations,
      `Use @turq/wallet-ui/testing/dom-shim instead of defining inline DOM shim classes in: ${violations.join(", ")}`,
    ).toEqual([]);
  });
});
