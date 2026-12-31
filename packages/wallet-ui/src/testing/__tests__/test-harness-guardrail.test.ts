import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const COMPONENT_TESTS_DIR = path.join(REPO_ROOT, "packages/wallet-ui/src/components/__tests__");
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts)$/;

/**
 * Suites that intentionally unit-test `createDefaultPlatformServices` directly
 * rather than constructing a mock `PlatformAdapter` for component rendering.
 */
const ALLOWED_DEFAULT_SERVICES_TESTS = new Set([
  "packages/wallet-ui/src/components/__tests__/dapp-approval-review.test.tsx",
]);

const LOCAL_INPUT_HELPER_PATTERN =
  /^\s*(?:export\s+)?(?:function\s+(?:setInputValue|setCheckboxChecked|toggleCheckbox)\b|(?:const|let)\s+(?:setInputValue|setCheckboxChecked|toggleCheckbox)\s*=)/m;

const LOCAL_WALLET_BUILDER_PATTERN =
  /^\s*(?:export\s+)?(?:function\s+(?:makeWallet|makeWalletContext)\b|(?:const|let)\s+(?:makeWallet|makeWalletContext)\s*=)/m;

const MANUAL_PLATFORM_SERVICES_PATTERN = /\bcreateDefaultPlatformServices\s*\(/;

const MANUAL_PLATFORM_ADAPTER_LITERAL_PATTERN =
  /\b(?:const|let)\s+\w+\s*:\s*PlatformAdapter\s*=\s*\{/;

function collectComponentTestFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      collectComponentTestFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
}

function hasLocalInputHelperDefinition(source: string): boolean {
  return LOCAL_INPUT_HELPER_PATTERN.test(source);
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

describe("component test harness consolidation guardrail", () => {
  it("detects synthetic local input/checkbox helpers, wallet builders, and manual PlatformAdapter definitions", () => {
    expect(hasLocalInputHelperDefinition(`function ${"setInputValue"}(el: FakeElement) {}`)).toBe(
      true,
    );
    expect(
      hasLocalInputHelperDefinition(`const ${"setCheckboxChecked"} = (el: FakeElement) => {};`),
    ).toBe(true);
    expect(hasLocalInputHelperDefinition(`function ${"toggleCheckbox"}(el: FakeElement) {}`)).toBe(
      true,
    );
    expect(
      hasLocalInputHelperDefinition(
        'import { setInputValue, setCheckboxChecked, toggleCheckbox } from "../../testing/dom-shim";',
      ),
    ).toBe(false);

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

  it("forbids local input helpers, wallet builders, and manual PlatformAdapter construction in wallet-ui component tests", () => {
    const testFiles: string[] = [];
    collectComponentTestFiles(COMPONENT_TESTS_DIR, testFiles);

    const inputHelperViolations: string[] = [];
    const walletBuilderViolations: string[] = [];
    const adapterViolations: string[] = [];

    for (const absPath of testFiles) {
      const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
      const source = readFileSync(absPath, "utf8");

      if (hasLocalInputHelperDefinition(source)) {
        inputHelperViolations.push(relPath);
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
      inputHelperViolations,
      `Import setInputValue/setCheckboxChecked/toggleCheckbox from ../../testing/dom-shim instead of defining them locally in: ${inputHelperViolations.join(", ")}`,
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
