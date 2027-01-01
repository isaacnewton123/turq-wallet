import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const WALLET_UI_SRC_DIR = path.join(REPO_ROOT, "packages/wallet-ui/src");
const WALLET_UI_TESTING_DIR = path.join(WALLET_UI_SRC_DIR, "testing");
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts)$/;

/**
 * Suites that intentionally unit-test `createDefaultPlatformServices` directly
 * rather than constructing a mock `PlatformAdapter` for component rendering.
 */
const ALLOWED_DEFAULT_SERVICES_TESTS = new Set([
  "packages/wallet-ui/src/components/__tests__/dapp-approval-review.test.tsx",
]);

const SHARED_DOM_HELPER_NAMES =
  "setInputValue|setCheckboxChecked|toggleCheckbox|blurInput|findParentForm|findByTestId|getReactProps|createDeferred";

const LOCAL_DOM_HELPER_PATTERN = new RegExp(
  `^\\s*(?:export\\s+)?(?:function\\s+(?:${SHARED_DOM_HELPER_NAMES})\\b|(?:const|let)\\s+(?:${SHARED_DOM_HELPER_NAMES})\\s*=)`,
  "m",
);

const RAW_REACT_PROPS_PATTERN = /__reactProps\$/;

const LOCAL_WALLET_BUILDER_PATTERN =
  /^\s*(?:export\s+)?(?:function\s+(?:makeWallet|makeWalletContext)\b|(?:const|let)\s+(?:makeWallet|makeWalletContext)\s*=)/m;

const MANUAL_PLATFORM_SERVICES_PATTERN = /\bcreateDefaultPlatformServices\s*\(/;

const MANUAL_PLATFORM_ADAPTER_LITERAL_PATTERN =
  /\b(?:const|let)\s+\w+\s*:\s*PlatformAdapter\s*=\s*\{/;

function collectWalletUiTestFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (fullPath === WALLET_UI_TESTING_DIR) {
        continue;
      }
      collectWalletUiTestFiles(fullPath, out);
      continue;
    }
    if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      out.push(fullPath);
    }
  }
}

function hasLocalDomHelperDefinition(source: string): boolean {
  return LOCAL_DOM_HELPER_PATTERN.test(source);
}

function hasRawReactPropsLookup(source: string): boolean {
  return RAW_REACT_PROPS_PATTERN.test(source);
}

function hasLocalWalletBuilderDefinition(source: string): boolean {
  return LOCAL_WALLET_BUILDER_PATTERN.test(source);
}

function hasManualPlatformAdapterConstruction(source: string): boolean {
  return (
    MANUAL_PLATFORM_SERVICES_PATTERN.test(source) ||
    MANUAL_PLATFORM_ADAPTER_LITERAL_PATTERN.test(source)
  );
}

describe("wallet-ui test harness consolidation guardrail", () => {
  it("detects synthetic local dom-shim helpers, raw __reactProps$ lookups, wallet builders, and manual PlatformAdapter definitions", () => {
    expect(hasLocalDomHelperDefinition(`function ${"setInputValue"}(el: FakeElement) {}`)).toBe(
      true,
    );
    expect(
      hasLocalDomHelperDefinition(`const ${"setCheckboxChecked"} = (el: FakeElement) => {};`),
    ).toBe(true);
    expect(hasLocalDomHelperDefinition(`function ${"toggleCheckbox"}(el: FakeElement) {}`)).toBe(
      true,
    );
    expect(hasLocalDomHelperDefinition(`const ${"blurInput"} = (el: FakeElement) => {};`)).toBe(
      true,
    );
    expect(
      hasLocalDomHelperDefinition(
        `function ${"findParentForm"}(el: FakeNode | null): FakeElement | null { return null; }`,
      ),
    ).toBe(true);
    expect(
      hasLocalDomHelperDefinition(
        `function ${"findByTestId"}(root: FakeNode, id: string) { return null; }`,
      ),
    ).toBe(true);
    expect(hasLocalDomHelperDefinition(`function ${"getReactProps"}<T>(el: unknown): T {}`)).toBe(
      true,
    );
    expect(hasLocalDomHelperDefinition(`function ${"createDeferred"}<T>() {}`)).toBe(true);
    expect(
      hasLocalDomHelperDefinition(
        'import { blurInput, createDeferred, findByTestId, findParentForm, getReactProps, setInputValue, setCheckboxChecked, toggleCheckbox } from "../../testing/dom-shim";',
      ),
    ).toBe(false);

    expect(
      hasRawReactPropsLookup(
        `const key = Object.keys(el).find((k) => k.startsWith("${"__reactProps$"}"));`,
      ),
    ).toBe(true);
    expect(hasRawReactPropsLookup(`const props = getReactProps(el);`)).toBe(false);

    expect(hasLocalWalletBuilderDefinition(`function ${"makeWallet"}() { return {}; }`)).toBe(true);
    expect(
      hasLocalWalletBuilderDefinition(`function ${"makeWalletContext"}() { return {}; }`),
    ).toBe(true);
    expect(
      hasLocalWalletBuilderDefinition(
        'import { createWalletTestSlices } from "../../testing/wallet-test-provider";',
      ),
    ).toBe(false);

    expect(
      hasManualPlatformAdapterConstruction(`const s = ${"createDefaultPlatformServices"}({});`),
    ).toBe(true);
    expect(
      hasManualPlatformAdapterConstruction(`const adapter: ${"PlatformAdapter"} = { surface };`),
    ).toBe(true);
    expect(
      hasManualPlatformAdapterConstruction(
        'const adapter = createMockPlatformAdapter({ surface: { surface: "web", isCompact: false } });',
      ),
    ).toBe(false);
  });

  it("forbids local dom-shim helpers, raw __reactProps$ lookups, wallet builders, and manual PlatformAdapter construction across wallet-ui tests", () => {
    const testFiles: string[] = [];
    collectWalletUiTestFiles(WALLET_UI_SRC_DIR, testFiles);

    const relPaths = testFiles.map((absPath) =>
      path.relative(REPO_ROOT, absPath).split(path.sep).join("/"),
    );
    expect(relPaths.some((p) => p.startsWith("packages/wallet-ui/src/components/__tests__/"))).toBe(
      true,
    );
    expect(relPaths.some((p) => p.startsWith("packages/wallet-ui/src/lib/__tests__/"))).toBe(true);
    expect(relPaths.some((p) => p.startsWith("packages/wallet-ui/src/testing/"))).toBe(false);

    const domHelperViolations: string[] = [];
    const reactPropsViolations: string[] = [];
    const walletBuilderViolations: string[] = [];
    const adapterViolations: string[] = [];

    for (const absPath of testFiles) {
      const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
      const source = readFileSync(absPath, "utf8");

      if (hasLocalDomHelperDefinition(source)) {
        domHelperViolations.push(relPath);
      }
      if (hasRawReactPropsLookup(source)) {
        reactPropsViolations.push(relPath);
      }
      if (hasLocalWalletBuilderDefinition(source)) {
        walletBuilderViolations.push(relPath);
      }
      if (
        !ALLOWED_DEFAULT_SERVICES_TESTS.has(relPath) &&
        hasManualPlatformAdapterConstruction(source)
      ) {
        adapterViolations.push(relPath);
      }
    }

    expect(
      domHelperViolations,
      `Import setInputValue/setCheckboxChecked/toggleCheckbox/blurInput/findParentForm/findByTestId/getReactProps/createDeferred from ../../testing/dom-shim instead of defining them locally in: ${domHelperViolations.join(", ")}`,
    ).toEqual([]);

    expect(
      reactPropsViolations,
      `Use getReactProps/setInputValue/setCheckboxChecked/blurInput from ../../testing/dom-shim instead of scanning __reactProps$ directly in: ${reactPropsViolations.join(", ")}`,
    ).toEqual([]);

    expect(
      walletBuilderViolations,
      `Use createWalletTestSlices from ../../testing/wallet-test-provider instead of defining makeWallet/makeWalletContext in: ${walletBuilderViolations.join(", ")}`,
    ).toEqual([]);

    expect(
      adapterViolations,
      `Use createMockPlatformAdapter from ../../testing/platform-adapter instead of manual PlatformAdapter/createDefaultPlatformServices setup in: ${adapterViolations.join(", ")}`,
    ).toEqual([]);
  });
});
