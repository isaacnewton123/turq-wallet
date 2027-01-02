import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  classifyPath,
  discoverPackageCrossAppGuardrailTargets,
  discoverUxDocsParityPaths,
  discoverWasmPackOutputWorkspaces,
  EDGE_PUBLISH_SECRET_NAMES,
  extractAgentsCiMatrixApiDocsParityCells,
  extractAgentsCiMatrixRootExclusionsClause,
  extractApiDocsParityClause,
  extractBacktickTokens,
  extractBranchRulesetClauses,
  extractCiPathFiltersClause,
  extractJobEnvironmentName,
  extractReferencedAppWorkspaces,
  extractReusableWorkflowCall,
  extractSecurityTestingApiDocsParityClause,
  getConditionalCiJobs,
  getWatchedApiDocsParityMarkdownPaths,
  getWatchedApiDocsParityNonMintlifyMarkdownPaths,
  parseCiWorkflow,
  parseLefthookCommand,
  RELEASE_GOVERNANCE_DOC_PATHS,
  UX_DOCS_PARITY_PATHS,
  UX_DOCS_PARITY_REFERENCE_DOC_PATHS,
  validateLefthookWorkflowLint,
  verifyContributorDocsParity,
  verifyLefthookCiPathFilters,
  verifyPackageCrossAppGuardrails,
  verifyReleaseEdgeSecretsScoping,
  verifyReleaseGovernanceDocsParity,
  verifyRustArtifactsCacheKey,
  verifyUxDocsParity,
} from "./verify-ci-path-filters.mjs";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

const TEST_WORKSPACES = new Map([
  ["packages/wallet-core", { dir: "packages/wallet-core", name: "@turq/wallet-core" }],
  ["packages/wallet-ui", { dir: "packages/wallet-ui", name: "@turq/wallet-ui" }],
  ["apps/web", { dir: "apps/web", name: "turq-wallet-web" }],
]);

function makeMinimalCiYaml(rustBuildJobBody) {
  return `name: CI

jobs:
  changes:
    outputs:
      rust: \${{ steps.filter.outputs.rust }}
    steps:
      - id: filter
        run: |
          rust=false
          if [ "\${fallback}" = "true" ]; then
            rust=true
          else
            case "\${path}" in
              crates/*)
                rust=true
                ;;
            esac
          fi
          echo "rust=\${rust}"

  rust-build-artifacts:
${rustBuildJobBody}
`;
}

function withTempRepo(files, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-ci-filter-test-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("discoverWasmPackOutputWorkspaces", () => {
  it("discovers workspaces from inline wasm-pack build steps", () => {
    const ciYaml = makeMinimalCiYaml(`    runs-on: ubuntu-latest
    steps:
      - name: Build turq-crypto web WASM package
        run: >-
          wasm-pack build --no-gitignore \\
            crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
      - name: Build secondary target via cd
        run: cd crates/turq-crypto && wasm-pack build -t web -d=../../apps/web/src/wasm`);

    const workflow = parseCiWorkflow(ciYaml);
    const result = discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, REPO_ROOT);
    assert.deepEqual(result, ["apps/web", "packages/wallet-core"]);
  });

  it("follows local reusable workflow calls and resolves wasm-pack build targets", () => {
    const ciYaml = makeMinimalCiYaml(`    uses: ./.github/workflows/reusable-rust-build.yml
    with:
      rust-cache-shared-key: rust-build-artifacts`);

    const reusableYaml = `name: Reusable Rust Build
on:
  workflow_call:
jobs:
  rust-build-artifacts:
    runs-on: ubuntu-latest
    steps:
      - name: Build turq-crypto web WASM package
        run: wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
`;

    withTempRepo({ ".github/workflows/reusable-rust-build.yml": reusableYaml }, (tmpDir) => {
      const workflow = parseCiWorkflow(ciYaml);
      const result = discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, tmpDir);
      assert.deepEqual(result, ["packages/wallet-core"]);
    });
  });

  it("scans all jobs in a multi-job reusable workflow and deduplicates workspaces", () => {
    const ciYaml = makeMinimalCiYaml(`    uses: ./.github/workflows/reusable-multi.yml`);

    const reusableYaml = `name: Multi-job Reusable Rust Build
on:
  workflow_call:
jobs:
  build-contracts:
    runs-on: ubuntu-latest
    steps:
      - name: Build contracts
        run: stellar contract build
  build-crypto-core:
    runs-on: ubuntu-latest
    steps:
      - name: Build wallet-core WASM
        run: wasm-pack build crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
  build-extra-wasm:
    runs-on: ubuntu-latest
    steps:
      - name: Duplicate wallet-core target
        run: wasm-pack build crates/turq-crypto --out-dir=../../packages/wallet-core/wasm-alt
      - name: Build web target
        run: wasm-pack build crates/turq-crypto --target web --out-dir ../../apps/web/wasm
`;

    withTempRepo({ ".github/workflows/reusable-multi.yml": reusableYaml }, (tmpDir) => {
      const workflow = parseCiWorkflow(ciYaml);
      const result = discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, tmpDir);
      assert.deepEqual(result, ["apps/web", "packages/wallet-core"]);
    });
  });

  it("returns an empty array without throwing when the reusable workflow file is missing", () => {
    const ciYaml = makeMinimalCiYaml(`    uses: ./.github/workflows/does-not-exist.yml`);

    withTempRepo({}, (tmpDir) => {
      const workflow = parseCiWorkflow(ciYaml);
      const result = discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, tmpDir);
      assert.deepEqual(result, []);
    });
  });

  it("ignores remote reusable workflow uses targets that do not start with ./", () => {
    const ciYaml = makeMinimalCiYaml(
      `    uses: isaacnewton123/other-repo/.github/workflows/reusable-rust-build.yml@0123456789abcdef0123456789abcdef01234567`,
    );

    const workflow = parseCiWorkflow(ciYaml);
    const rustBuildJob = workflow.jobs.get("rust-build-artifacts");
    assert.equal(extractReusableWorkflowCall(rustBuildJob.lines), null);
    assert.deepEqual(discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, REPO_ROOT), []);
  });

  it("discovers packages/wallet-core from the real ci.yml and reusable-rust-build.yml", () => {
    const ciContent = fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const workflow = parseCiWorkflow(ciContent);
    const result = discoverWasmPackOutputWorkspaces(workflow, TEST_WORKSPACES, REPO_ROOT);
    assert.deepEqual(result, ["packages/wallet-core"]);
  });
});

describe("verifyUxDocsParity", () => {
  const realCiContent = fs.readFileSync(
    path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  const realLefthookContent = fs.readFileSync(path.join(REPO_ROOT, "lefthook.yml"), "utf8");

  const expectedUxDocsParityPaths = [
    "apps/pulse/src/App.tsx",
    "apps/pulse/src/index.css",
    "docs/dapp-integration.md",
    "docs/ux-and-design-system.md",
    "mintlify/architecture.mdx",
    "mintlify/dapp-integration.mdx",
    "mintlify/quickstart.mdx",
    "mintlify/smart-accounts-and-recovery.mdx",
    "packages/wallet-ui/package.json",
    "packages/wallet-ui/src/components/__tests__/semantic-html.test.tsx",
    "packages/wallet-ui/src/components/fluid-button.tsx",
    "packages/wallet-ui/src/components/full-approval-screen.tsx",
    "packages/wallet-ui/src/components/recovery-phrase-modal.tsx",
    "packages/wallet-ui/src/components/segmented-control.tsx",
    "packages/wallet-ui/src/components/wallet-tour.tsx",
    "packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts",
    "packages/wallet-ui/src/primitives.ts",
    "packages/wallet-ui/src/styles/a11y.css",
    "packages/wallet-ui/src/styles/base.css",
  ];

  it("discovers all 19 guarded paths from the live ux-docs-parity.test.ts, passes on real ci.yml/lefthook.yml, and scopes ux_docs_parity to wallet-ui without rust-build-artifacts", () => {
    const workflow = parseCiWorkflow(realCiContent);
    assert.deepEqual([...UX_DOCS_PARITY_PATHS], expectedUxDocsParityPaths);
    assert.deepEqual(verifyUxDocsParity(workflow, realLefthookContent), []);
    assert.ok(workflow.jobs.get("wallet-ui").changeFlags.has("ux_docs_parity"));
    assert.equal(workflow.jobs.get("shared-packages").changeFlags.has("ux_docs_parity"), false);
    assert.equal(
      workflow.jobs.get("rust-build-artifacts").changeFlags.has("ux_docs_parity"),
      false,
    );
    assert.equal(workflow.jobs.get("web-wallet").changeFlags.has("ux_docs_parity"), false);
    assert.equal(workflow.jobs.get("extension-e2e").changeFlags.has("ux_docs_parity"), false);
    assert.equal(workflow.jobs.get("pulse").changeFlags.has("ux_docs_parity"), false);
  });

  it("routes guarded Mintlify docs to both docs and ux_docs_parity while keeping unrelated mintlify/* files scoped to docs only", () => {
    const workflow = parseCiWorkflow(realCiContent);
    for (const guardedMintlifyDoc of [
      "mintlify/dapp-integration.mdx",
      "mintlify/quickstart.mdx",
      "mintlify/architecture.mdx",
      "mintlify/smart-accounts-and-recovery.mdx",
    ]) {
      const flags = classifyPath(guardedMintlifyDoc, workflow.changes.caseRules);
      assert.deepEqual(flags, ["docs", "ux_docs_parity"]);
      for (const expectedJob of ["docs", "api-docs-parity", "security-docs-parity", "wallet-ui"]) {
        assert.ok(
          flags.some((flag) => workflow.jobs.get(expectedJob).changeFlags.has(flag)),
          `Expected '${guardedMintlifyDoc}' to trigger '${expectedJob}'`,
        );
      }
      for (const excludedJob of [
        "rust-build-artifacts",
        "shared-packages",
        "web-wallet",
        "extension-e2e",
        "pulse",
      ]) {
        assert.equal(
          flags.some((flag) => workflow.jobs.get(excludedJob).changeFlags.has(flag)),
          false,
          `Expected '${guardedMintlifyDoc}' not to trigger '${excludedJob}'`,
        );
      }
    }

    for (const unrelatedMintlifyDoc of [
      "mintlify/introduction.mdx",
      "mintlify/api-reference.mdx",
    ]) {
      const flags = classifyPath(unrelatedMintlifyDoc, workflow.changes.caseRules);
      assert.deepEqual(flags, ["docs"]);
      assert.equal(
        flags.some((flag) => workflow.jobs.get("wallet-ui").changeFlags.has(flag)),
        false,
        `Expected '${unrelatedMintlifyDoc}' not to trigger 'wallet-ui'`,
      );
    }
  });

  it("fails when docs/ux-and-design-system.md or docs/dapp-integration.md is missing from ci.yml path filters", () => {
    const mutatedCi = realCiContent.replace(
      / {16}docs\/ux-and-design-system\.md\|docs\/dapp-integration\.md\)\n {18}ux_docs_parity=true\n {18};;\n/,
      "",
    );
    assert.notEqual(mutatedCi, realCiContent);
    const workflow = parseCiWorkflow(mutatedCi);
    const errors = verifyUxDocsParity(workflow, realLefthookContent);
    assert.equal(errors.length, 2);
    assert.ok(errors.some((err) => err.includes("docs/ux-and-design-system.md")));
    assert.ok(errors.some((err) => err.includes("docs/dapp-integration.md")));
    for (const err of errors) {
      assert.match(err, /does not match any path filter/);
    }
  });

  it("fails when wallet-ui omits ux_docs_parity in ci.yml", () => {
    const mutatedCi = realCiContent.replace(
      /( {2}wallet-ui:[\s\S]*?) {6}needs\.changes\.outputs\.ux_docs_parity == 'true' \|\|\n/,
      "$1",
    );
    assert.notEqual(mutatedCi, realCiContent);
    const workflow = parseCiWorkflow(mutatedCi);
    const errors = verifyUxDocsParity(workflow, realLefthookContent);
    assert.equal(errors.length, 6);
    for (const docPath of [
      "docs/ux-and-design-system.md",
      "docs/dapp-integration.md",
      "mintlify/dapp-integration.mdx",
      "mintlify/quickstart.mdx",
      "mintlify/architecture.mdx",
      "mintlify/smart-accounts-and-recovery.mdx",
    ]) {
      assert.ok(
        errors.some((err) => err.includes(docPath) && /does not trigger job 'wallet-ui'/.test(err)),
        `Expected error for '${docPath}', got: ${errors.join("; ")}`,
      );
    }
  });

  it("fails when a guarded path is missing from lefthook.yml ux-docs-parity globs", () => {
    const mutatedLefthook = realLefthookContent.replace(
      / {8}- "docs\/ux-and-design-system\.md"\n/,
      "",
    );
    assert.notEqual(mutatedLefthook, realLefthookContent);
    const workflow = parseCiWorkflow(realCiContent);
    const errors = verifyUxDocsParity(workflow, mutatedLefthook);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /ux-docs-parity/);
    assert.match(errors[0], /docs\/ux-and-design-system\.md/);
  });

  it("fails when the ux-docs-parity pre-commit hook is missing from lefthook.yml", () => {
    const mutatedLefthook = realLefthookContent.replace(/ {4}ux-docs-parity:[\s\S]*$/, "");
    assert.notEqual(mutatedLefthook, realLefthookContent);
    const workflow = parseCiWorkflow(realCiContent);
    const errors = verifyUxDocsParity(workflow, mutatedLefthook);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Pre-commit hook 'ux-docs-parity' is missing/);
  });

  it("extracts readFileSync targets and relative imports from synthetic test fixtures while ignoring comments", () => {
    const testRel = "packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts";
    const fixtureTest = `
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// import { IGNORED } from "../../components/ignored-component";
import { FLUID_BUTTON_SIZE_CLASSES } from "../../components/fluid-button";
import { EXTRA_HELPER } from "../extra-helper";

const repoRoot = resolve(import.meta.dirname, "../../../../..");
const UX_DOC_PATH = "docs/ux-and-design-system.md";
const NEW_GUIDE_PATH = "docs/new-ux-guide.md" as const;
/* const COMMENTED_DOC = "docs/commented.md";
   readFileSync(resolve(repoRoot, COMMENTED_DOC), "utf8"); */

const uxDoc = readFileSync(resolve(repoRoot, UX_DOC_PATH), "utf8");
const newGuide = readFileSync(
  resolve(repoRoot, NEW_GUIDE_PATH),
  "utf8",
);
const inlineDoc = readFileSync(resolve(repoRoot, "mintlify/new-guide.mdx"), "utf8");
void [FLUID_BUTTON_SIZE_CLASSES, EXTRA_HELPER, uxDoc, newGuide, inlineDoc];
`;

    withTempRepo(
      {
        [testRel]: fixtureTest,
        "packages/wallet-ui/src/components/fluid-button.tsx":
          "export const FLUID_BUTTON_SIZE_CLASSES = {};",
        "packages/wallet-ui/src/lib/extra-helper.ts": "export const EXTRA_HELPER = 1;",
      },
      (tmpDir) => {
        const discovered = discoverUxDocsParityPaths(testRel, tmpDir);
        assert.deepEqual(
          [...discovered],
          [
            "docs/new-ux-guide.md",
            "docs/ux-and-design-system.md",
            "mintlify/new-guide.mdx",
            "packages/wallet-ui/src/components/fluid-button.tsx",
            "packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts",
            "packages/wallet-ui/src/lib/extra-helper.ts",
          ],
        );

        const workflow = parseCiWorkflow(realCiContent);
        const errors = verifyUxDocsParity(workflow, realLefthookContent, discovered);
        assert.ok(
          errors.some(
            (err) =>
              err.includes("docs/new-ux-guide.md") && /does not match any path filter/.test(err),
          ),
          `Expected CI path filter error for 'docs/new-ux-guide.md', got: ${errors.join("; ")}`,
        );
        assert.ok(
          errors.some(
            (err) =>
              err.includes("mintlify/new-guide.mdx") &&
              /does not trigger job 'wallet-ui'/.test(err),
          ),
          `Expected wallet-ui trigger error for 'mintlify/new-guide.mdx', got: ${errors.join("; ")}`,
        );
        assert.ok(
          errors.some(
            (err) =>
              err.includes("packages/wallet-ui/src/lib/extra-helper.ts") &&
              /ux-docs-parity/.test(err),
          ),
          `Expected lefthook ux-docs-parity error for 'packages/wallet-ui/src/lib/extra-helper.ts', got: ${errors.join("; ")}`,
        );
      },
    );
  });
});

describe("verifyLefthookCiPathFilters", () => {
  const realLefthookContent = fs.readFileSync(path.join(REPO_ROOT, "lefthook.yml"), "utf8");

  it("passes on the live lefthook.yml including UX_DOCS_PARITY_REFERENCE_DOC_PATHS", () => {
    const errors = verifyLefthookCiPathFilters(realLefthookContent, TEST_WORKSPACES, [
      ".github/actions/setup-node-pnpm/action.yml",
    ]);
    assert.deepEqual(errors, []);
  });

  it("fails when any path in UX_DOCS_PARITY_REFERENCE_DOC_PATHS is omitted from ci-path-filters", () => {
    for (const refDoc of UX_DOCS_PARITY_REFERENCE_DOC_PATHS) {
      const escaped = refDoc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const mutatedLefthook = realLefthookContent.replace(
        new RegExp(`( {4}ci-path-filters:[\\s\\S]*?) {8}- "${escaped}"\\n`),
        "$1",
      );
      assert.notEqual(mutatedLefthook, realLefthookContent, `Failed to remove '${refDoc}'`);
      const errors = verifyLefthookCiPathFilters(mutatedLefthook, TEST_WORKSPACES, [
        ".github/actions/setup-node-pnpm/action.yml",
      ]);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /ci-path-filters/);
      assert.ok(errors[0].includes(refDoc), `Expected error mentioning '${refDoc}': ${errors[0]}`);
    }
  });

  it("fails when release governance config or scheduled workflow is omitted from ci-path-filters", () => {
    for (const govPath of [
      ".github/release-governance.json",
      ".github/workflows/release-governance-check.yml",
    ]) {
      const escaped = govPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const mutatedLefthook = realLefthookContent.replace(
        new RegExp(`( {4}ci-path-filters:[\\s\\S]*?) {8}- "${escaped}"\\n`),
        "$1",
      );
      assert.notEqual(mutatedLefthook, realLefthookContent, `Failed to remove '${govPath}'`);
      const errors = verifyLefthookCiPathFilters(mutatedLefthook, TEST_WORKSPACES, [
        ".github/actions/setup-node-pnpm/action.yml",
      ]);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /ci-path-filters/);
      assert.ok(
        errors[0].includes(govPath),
        `Expected error mentioning '${govPath}': ${errors[0]}`,
      );
    }
  });
});

describe("parseLefthookCommand", () => {
  it("parses quoted glob and run scalars with trailing inline comments", () => {
    const lefthookYaml = `pre-commit:
  commands:
    block-globs:
      glob:
        - ".github/workflows/*.{yml,yaml}" # workflow files
        - '.github/actions/**' # composite actions
      run: "actionlint" # lint all workflows
    inline-glob:
      glob: "docs/ux-and-design-system.md" # ux doc
      run: 'pnpm verify:ci-filters' # verify filters
    flow-globs:
      glob: ["README.md" # readme, 'docs/architecture.md' # arch]
      run: node scripts/verify-ci-path-filters.mjs # unquoted comment
`;
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "block-globs"), {
      globs: [".github/workflows/*.{yml,yaml}", ".github/actions/**"],
      run: "actionlint",
    });
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "inline-glob"), {
      globs: ["docs/ux-and-design-system.md"],
      run: "pnpm verify:ci-filters",
    });
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "flow-globs"), {
      globs: ["README.md", "docs/architecture.md"],
      run: "node scripts/verify-ci-path-filters.mjs",
    });
  });

  it("unescapes double-quoted escapes and doubled single quotes in Lefthook scalars", () => {
    const lefthookYaml = `pre-commit:
  commands:
    double-quoted:
      glob: "docs/\\"quoted\\".md" # escaped double quotes
      run: "node -e \\"console.log('ok')\\"" # escaped command
    single-quoted:
      glob:
        - 'docs/it''s-a-guide.md' # doubled single quote
      run: 'echo ''hello''' # doubled single quotes in run
`;
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "double-quoted"), {
      globs: ['docs/"quoted".md'],
      run: `node -e "console.log('ok')"`,
    });
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "single-quoted"), {
      globs: ["docs/it's-a-guide.md"],
      run: "echo 'hello'",
    });
  });

  it("handles comment-only and malformed quoted scalars safely", () => {
    const lefthookYaml = `pre-commit:
  commands:
    malformed-single:
      glob: "unterminated
      run: "unterminated
    comment-only:
      glob:
        - # comment only
        - "docs/valid.md"
      run: # comment only
`;
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "malformed-single"), {
      globs: [],
      run: "",
    });
    assert.deepEqual(parseLefthookCommand(lefthookYaml, "comment-only"), {
      globs: ["docs/valid.md"],
      run: "",
    });
  });
});

describe("validateLefthookWorkflowLint", () => {
  const SAMPLE_WORKFLOW_PATHS = [".github/workflows/ci.yml", ".github/workflows/sample.yaml"];
  const SAMPLE_ACTION_PATHS = [
    ".github/actions/setup-node-pnpm/action.yml",
    ".github/actions/rust-artifacts-manifest.txt",
  ];

  it("passes for the repository lefthook.yml", () => {
    const lefthookContent = fs.readFileSync(path.join(REPO_ROOT, "lefthook.yml"), "utf8");
    const parsed = parseLefthookCommand(lefthookContent, "workflow-lint");
    assert.deepEqual(parsed, {
      globs: [".github/workflows/*.{yml,yaml}", ".github/actions/**"],
      run: "actionlint",
    });
    const errors = validateLefthookWorkflowLint(
      lefthookContent,
      SAMPLE_WORKFLOW_PATHS,
      SAMPLE_ACTION_PATHS,
    );
    assert.deepEqual(errors, []);
  });

  it("rejects missing .github/actions/** coverage", () => {
    const lefthookYaml = `pre-commit:
  commands:
    workflow-lint:
      glob: ".github/workflows/*.{yml,yaml}"
      run: actionlint
`;
    const errors = validateLefthookWorkflowLint(
      lefthookYaml,
      SAMPLE_WORKFLOW_PATHS,
      SAMPLE_ACTION_PATHS,
    );
    assert.equal(errors.length, SAMPLE_ACTION_PATHS.length);
    for (const actionPath of SAMPLE_ACTION_PATHS) {
      assert.ok(
        errors.some((err) => err.includes(actionPath)),
        `Expected error mentioning '${actionPath}', got: ${errors.join("; ")}`,
      );
    }
  });

  it("rejects {staged_files} in workflow-lint run command", () => {
    const lefthookYaml = `pre-commit:
  commands:
    workflow-lint:
      glob:
        - ".github/workflows/*.{yml,yaml}"
        - ".github/actions/**"
      run: actionlint {staged_files}
`;
    const errors = validateLefthookWorkflowLint(
      lefthookYaml,
      SAMPLE_WORKFLOW_PATHS,
      SAMPLE_ACTION_PATHS,
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\{staged_files\}/);
  });

  it("rejects missing workflow coverage or missing workflow-lint hook", () => {
    const actionsOnlyYaml = `pre-commit:
  commands:
    workflow-lint:
      glob: ".github/actions/**"
      run: actionlint
`;
    const actionsOnlyErrors = validateLefthookWorkflowLint(
      actionsOnlyYaml,
      SAMPLE_WORKFLOW_PATHS,
      SAMPLE_ACTION_PATHS,
    );
    assert.equal(actionsOnlyErrors.length, SAMPLE_WORKFLOW_PATHS.length);

    const missingHookYaml = `pre-commit:
  commands:
    rust-fmt:
      glob: "*.rs"
      run: cargo fmt --all -- --check
`;
    const missingHookErrors = validateLefthookWorkflowLint(
      missingHookYaml,
      SAMPLE_WORKFLOW_PATHS,
      SAMPLE_ACTION_PATHS,
    );
    assert.equal(missingHookErrors.length, 1);
    assert.match(missingHookErrors[0], /'workflow-lint' is missing/);
  });
});

function makeCiYamlWithCacheKey(cacheKeyStepBody) {
  return `name: CI

jobs:
  changes:
    outputs:
      rust: \${{ steps.filter.outputs.rust }}
    steps:
      - id: filter
        run: |
          rust=false
          if [ "\${fallback}" = "true" ]; then
            rust=true
          else
            case "\${path}" in
              crates/*)
                rust=true
                ;;
            esac
          fi
          echo "rust=\${rust}"
${cacheKeyStepBody}
`;
}

describe("verifyRustArtifactsCacheKey", () => {
  it("accepts a valid single-line hashFiles expression with manifest and reusable build workflow", () => {
    const ciYaml = makeCiYamlWithCacheKey(`      - name: Compute Rust artifact cache key
        id: rust-cache-key
        env:
          RUST_ARTIFACTS_CACHE_KEY: \${{ runner.os }}-turq-rust-artifacts-v1-\${{ hashFiles('Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'contracts/**', 'crates/**', '.github/actions/rust-artifacts-manifest.txt', '.github/workflows/reusable-rust-build.yml') }}
        run: echo "key=\${RUST_ARTIFACTS_CACHE_KEY}" >> "$GITHUB_OUTPUT"`);

    const workflow = parseCiWorkflow(ciYaml);
    assert.deepEqual(verifyRustArtifactsCacheKey(workflow), []);
  });

  it("accepts a folded multiline hashFiles expression", () => {
    const ciYaml = makeCiYamlWithCacheKey(`      - name: Compute Rust artifact cache key
        id: rust-cache-key
        env:
          RUST_ARTIFACTS_CACHE_KEY: >-
            \${{ runner.os }}-turq-rust-artifacts-v1-\${{ hashFiles(
              'Cargo.toml',
              '.github/actions/rust-artifacts-manifest.txt',
              '.github/workflows/reusable-rust-build.yml'
            ) }}
        run: echo "key=\${RUST_ARTIFACTS_CACHE_KEY}" >> "$GITHUB_OUTPUT"`);

    const workflow = parseCiWorkflow(ciYaml);
    assert.deepEqual(verifyRustArtifactsCacheKey(workflow), []);
  });

  it("rejects when .github/actions/rust-artifacts-manifest.txt is missing", () => {
    const ciYaml = makeCiYamlWithCacheKey(`      - name: Compute Rust artifact cache key
        id: rust-cache-key
        env:
          RUST_ARTIFACTS_CACHE_KEY: \${{ runner.os }}-turq-rust-artifacts-v1-\${{ hashFiles('Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'contracts/**', 'crates/**', '.github/workflows/reusable-rust-build.yml') }}
        run: echo "key=\${RUST_ARTIFACTS_CACHE_KEY}" >> "$GITHUB_OUTPUT"`);

    const workflow = parseCiWorkflow(ciYaml);
    const errors = verifyRustArtifactsCacheKey(workflow);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\.github\/actions\/rust-artifacts-manifest\.txt/);
  });

  it("rejects when .github/workflows/reusable-rust-build.yml is missing", () => {
    const ciYaml = makeCiYamlWithCacheKey(`      - name: Compute Rust artifact cache key
        id: rust-cache-key
        env:
          RUST_ARTIFACTS_CACHE_KEY: \${{ runner.os }}-turq-rust-artifacts-v1-\${{ hashFiles('Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'contracts/**', 'crates/**', '.github/actions/rust-artifacts-manifest.txt') }}
        run: echo "key=\${RUST_ARTIFACTS_CACHE_KEY}" >> "$GITHUB_OUTPUT"`);

    const workflow = parseCiWorkflow(ciYaml);
    const errors = verifyRustArtifactsCacheKey(workflow);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\.github\/workflows\/reusable-rust-build\.yml/);
  });

  it("rejects when RUST_ARTIFACTS_CACHE_KEY is missing from changes", () => {
    const ciYaml = makeCiYamlWithCacheKey("");
    const workflow = parseCiWorkflow(ciYaml);
    const errors = verifyRustArtifactsCacheKey(workflow);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /RUST_ARTIFACTS_CACHE_KEY/);
  });

  it("passes on the real .github/workflows/ci.yml", () => {
    const ciContent = fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const workflow = parseCiWorkflow(ciContent);
    assert.deepEqual(verifyRustArtifactsCacheKey(workflow), []);
  });
});

function makeConditionalJobsCiYaml() {
  return `name: CI

jobs:
  frontend-format:
    runs-on: ubuntu-latest
    steps: []

  changes:
    outputs:
      rust: \${{ steps.filter.outputs.rust }}
      docs: \${{ steps.filter.outputs.docs }}
      ci_config: \${{ steps.filter.outputs.ci_config }}
    steps:
      - id: filter
        run: |
          rust=false
          docs=false
          ci_config=false
          if [ "\${fallback}" = "true" ]; then
            rust=true
            docs=true
            ci_config=true
          else
            case "\${path}" in
              crates/*)
                rust=true
                ;;
              mintlify/*)
                docs=true
                ;;
              .github/workflows/ci.yml)
                ci_config=true
                ;;
            esac
          fi
          echo "rust=\${rust}"
          echo "docs=\${docs}"
          echo "ci_config=\${ci_config}"

  rust-lint-and-test:
    needs: changes
    if: needs.changes.outputs.rust == 'true' || needs.changes.outputs.ci_config == 'true'
    runs-on: ubuntu-latest
    steps: []

  security-docs-parity:
    needs: changes
    if: >-
      needs.changes.outputs.docs == 'true' ||
      needs.changes.outputs.ci_config == 'true'
    runs-on: ubuntu-latest
    steps: []

  ci-status:
    needs:
      - frontend-format
      - changes
      - rust-lint-and-test
      - security-docs-parity
    if: always()
    runs-on: ubuntu-latest
    steps: []
`;
}

describe("verifyContributorDocsParity", () => {
  const sampleWorkspaces = new Map([
    ["packages/eslint-config", { dir: "packages/eslint-config", name: "@turq/eslint-config" }],
    ["packages/wallet-core", { dir: "packages/wallet-core", name: "@turq/wallet-core" }],
    ["apps/web", { dir: "apps/web", name: "turq-wallet-web" }],
  ]);

  const sampleApiDocsParityPaths = [
    ".env.example",
    "docs/architecture.md",
    "docs/security-and-testing.md",
    "README.md",
    "crates/turq-server/src/*.rs",
  ];

  const sampleAgentsCiMatrix = [
    "| Changed Paths (`changes` output) | CI Jobs Triggered | Matching Local Verification Steps |",
    "| :-- | :-- | :-- |",
    "| `docs/architecture.md`, `README.md`, `.env.example` (`api_docs_parity`) | `api-docs-parity` | `pnpm verify:api-docs` |",
    "| `docs/security-and-testing.md` (`api_docs_parity`, `security_docs_parity`) | `api-docs-parity`, `security-docs-parity` | `pnpm verify:api-docs` |",
    "| Other non-code/non-Mintlify files (e.g., `docs/` except `docs/architecture.md`, root Markdown except `README.md`, `.github/PULL_REQUEST_TEMPLATE.md`) | `frontend-format`, `changes`, and `ci-status` only (heavy jobs skipped) | `pnpm format:check` |",
  ].join("\n");

  const completeContributorDoc = [
    "Packages: `packages/eslint-config` and `packages/wallet-core`.",
    "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
    "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`), `security-docs-parity` (`node scripts/verify-security-docs-parity.mjs` on `docs/security-and-testing.md`).",
  ].join("\n");

  const completeAgentsDoc = [completeContributorDoc, sampleAgentsCiMatrix].join("\n");

  const completeUxRefDoc =
    "UX Docs Parity (`ux-docs-parity`): `pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts`.";

  const completeSecurityTestingDoc = [
    "- **API Docs & OpenAPI Parity (`pnpm verify:api-docs`):** runs on `api_docs_parity` (`.env.example`, `README.md`, `docs/architecture.md`, `docs/security-and-testing.md`).",
    completeUxRefDoc,
  ].join("\n");

  function makeCompleteFiles(overrides = {}) {
    return {
      "AGENTS.md": completeAgentsDoc,
      "CONTRIBUTING.md": completeContributorDoc,
      "docs/security-and-testing.md": completeSecurityTestingDoc,
      ".github/PULL_REQUEST_TEMPLATE.md": completeUxRefDoc,
      ...overrides,
    };
  }

  it("extracts inline backtick tokens while ignoring fenced code blocks", () => {
    const tokens = extractBacktickTokens(`
Use \`packages/eslint-config\` and \`security-docs-parity\`.

\`\`\`bash
echo "\`ignored-token\`"
\`\`\`
`);
    assert.deepEqual([...tokens].sort(), ["packages/eslint-config", "security-docs-parity"]);
  });

  it("extracts watched Markdown docs from API_DOCS_PARITY_PATHS while ignoring non-Markdown paths", () => {
    const watched = getWatchedApiDocsParityMarkdownPaths(sampleApiDocsParityPaths);
    assert.deepEqual(watched, [
      "README.md",
      "docs/architecture.md",
      "docs/security-and-testing.md",
    ]);

    const liveWatched = getWatchedApiDocsParityMarkdownPaths();
    assert.ok(liveWatched.includes("docs/architecture.md"));
    assert.ok(liveWatched.includes("docs/security-and-testing.md"));
    assert.ok(liveWatched.includes("README.md"));
    assert.ok(!liveWatched.includes(".env.example"));
  });

  it("passes when contributor docs cover all packages/*, conditional CI jobs, watched API docs, and ux-docs-parity references", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    assert.deepEqual(getConditionalCiJobs(workflow), [
      "rust-lint-and-test",
      "security-docs-parity",
    ]);

    withTempRepo(makeCompleteFiles(), (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.deepEqual(errors, []);
    });
  });

  it("reports a clear parity failure when a packages/* workspace is omitted from AGENTS.md or CONTRIBUTING.md", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const missingPkgDoc = [
      "Packages: `packages/wallet-core`.",
      "Jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`).",
      sampleAgentsCiMatrix,
    ].join("\n");

    withTempRepo(makeCompleteFiles({ "AGENTS.md": missingPkgDoc }), (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /AGENTS\.md/);
      assert.match(errors[0], /packages\/eslint-config/);
    });
  });

  it("reports a clear parity failure when a conditional CI job is omitted from AGENTS.md or CONTRIBUTING.md", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const missingJobDoc = [
      "Packages: `packages/eslint-config`, `packages/wallet-core`.",
      "Jobs: `rust-lint-and-test`.",
      "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`).",
    ].join("\n");

    withTempRepo(makeCompleteFiles({ "CONTRIBUTING.md": missingJobDoc }), (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /CONTRIBUTING\.md/);
      assert.match(errors[0], /security-docs-parity/);
    });
  });

  it("reports a clear parity failure when a watched API_DOCS_PARITY_PATHS Markdown doc is omitted from AGENTS.md or CONTRIBUTING.md", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());

    for (const omittedDoc of [
      "docs/architecture.md",
      "docs/security-and-testing.md",
      "README.md",
    ]) {
      const docWithoutPath = completeContributorDoc.replace(`\`${omittedDoc}\``, "");
      const agentsWithoutPathInHook = [docWithoutPath, sampleAgentsCiMatrix].join("\n");

      withTempRepo(makeCompleteFiles({ "AGENTS.md": agentsWithoutPathInHook }), (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: sampleApiDocsParityPaths,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /AGENTS\.md/);
        assert.ok(errors[0].includes(omittedDoc));
      });

      withTempRepo(makeCompleteFiles({ "CONTRIBUTING.md": docWithoutPath }), (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: sampleApiDocsParityPaths,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /CONTRIBUTING\.md/);
        assert.ok(errors[0].includes(omittedDoc));
      });
    }
  });

  it("extracts only the api-docs-parity hook clause in both AGENTS.md and CONTRIBUTING.md formats", () => {
    const agentsStyle =
      "Before commit: `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged Mintlify docs (`mintlify/api-reference.mdx`, `mintlify/post-quantum-security.mdx`), `README.md`, `node scripts/verify-security-docs-parity.mjs` (`security-docs-parity`) for staged `docs/cryptography.md`.";
    const agentsClause = extractApiDocsParityClause(agentsStyle);
    assert.ok(agentsClause);
    assert.ok(agentsClause.includes("mintlify/post-quantum-security.mdx"));
    assert.ok(!agentsClause.includes("docs/cryptography.md"));

    const contributingStyle =
      "Hooks: `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `mintlify/api-reference.mdx`, `README.md`), `security-docs-parity` (`node scripts/verify-security-docs-parity.mjs` on `mintlify/post-quantum-security.mdx`).";
    const contributingClause = extractApiDocsParityClause(contributingStyle);
    assert.ok(contributingClause);
    assert.ok(contributingClause.includes("mintlify/api-reference.mdx"));
    assert.ok(!contributingClause.includes("mintlify/post-quantum-security.mdx"));

    assert.equal(
      extractApiDocsParityClause(
        "```bash\n`api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `README.md`)\n```",
      ),
      null,
    );
  });

  it("fails when a watched api-docs-parity Markdown path appears only in another clause such as security-docs-parity, and passes when inside api-docs-parity", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const watchedPaths = [...sampleApiDocsParityPaths, "mintlify/post-quantum-security.mdx"];

    const agentsMissingInApiClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hook runs `node scripts/verify-ci-path-filters.mjs` (`ci-path-filters`) for staged `.github/workflows/release-governance-check.yml` and `.github/release-governance.json`, `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, `node scripts/verify-security-docs-parity.mjs` (`security-docs-parity`) for staged `mintlify/post-quantum-security.mdx`.",
      sampleAgentsCiMatrix,
    ].join("\n");

    const agentsPresentInApiClause = agentsMissingInApiClause.replace(
      "`README.md`,",
      "`README.md`, `mintlify/post-quantum-security.mdx`,",
    );

    const contributingMissingInApiClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`), `security-docs-parity` (`node scripts/verify-security-docs-parity.mjs` on `mintlify/post-quantum-security.mdx`).",
    ].join("\n");

    const contributingPresentInApiClause = contributingMissingInApiClause.replace(
      "`README.md`),",
      "`README.md`, `mintlify/post-quantum-security.mdx`),",
    );

    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": agentsMissingInApiClause,
        "CONTRIBUTING.md": contributingMissingInApiClause,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: watchedPaths,
        });
        assert.equal(errors.length, 2);
        assert.match(errors[0], /AGENTS\.md/);
        assert.ok(errors[0].includes("mintlify/post-quantum-security.mdx"));
        assert.match(errors[0], /api-docs-parity/);
        assert.match(errors[1], /CONTRIBUTING\.md/);
        assert.ok(errors[1].includes("mintlify/post-quantum-security.mdx"));
        assert.match(errors[1], /api-docs-parity/);
      },
    );

    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": agentsPresentInApiClause,
        "CONTRIBUTING.md": contributingPresentInApiClause,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: watchedPaths,
        });
        assert.deepEqual(errors, []);
      },
    );
  });

  it("reports a clear parity failure when the api-docs-parity hook clause itself is missing", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const docWithoutApiClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`).",
      "Docs mentioned elsewhere: `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`.",
      sampleAgentsCiMatrix,
    ].join("\n");

    withTempRepo(makeCompleteFiles({ "AGENTS.md": docWithoutApiClause }), (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /AGENTS\.md/);
      assert.match(errors[0], /api-docs-parity/);
    });
  });

  it("extracts only the ci-path-filters hook clause in both AGENTS.md and CONTRIBUTING.md formats while ignoring fenced code blocks", () => {
    const agentsStyle =
      "Before commit: `node scripts/verify-ci-path-filters.mjs` (`ci-path-filters`) for staged CI workflow (including `.github/workflows/release-governance-check.yml`), release governance config (`.github/release-governance.json`), parity script (`scripts/verify-api-docs-parity.mjs`, `scripts/verify-security-docs-parity.mjs`), `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged `README.md`.";
    const agentsClause = extractCiPathFiltersClause(agentsStyle);
    assert.ok(agentsClause);
    assert.ok(agentsClause.includes(".github/workflows/release-governance-check.yml"));
    assert.ok(agentsClause.includes(".github/release-governance.json"));
    assert.ok(agentsClause.includes("scripts/verify-security-docs-parity.mjs"));
    assert.ok(!agentsClause.includes("README.md"));

    const contributingStyle =
      "Hooks: `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/release-governance-check.yml`, `.github/release-governance.json`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `README.md`).";
    const contributingClause = extractCiPathFiltersClause(contributingStyle);
    assert.ok(contributingClause);
    assert.ok(contributingClause.includes(".github/workflows/release-governance-check.yml"));
    assert.ok(contributingClause.includes(".github/release-governance.json"));
    assert.ok(!contributingClause.includes("README.md"));

    assert.equal(
      extractCiPathFiltersClause(
        "```bash\n`ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/release-governance.json`, `.github/workflows/release-governance-check.yml`)\n```",
      ),
      null,
    );
  });

  it("fails when governance paths are omitted from or placed outside the ci-path-filters hook clause", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());

    const agentsOutsideClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hook runs `node scripts/verify-ci-path-filters.mjs` (`ci-path-filters`) for staged `lefthook.yml`, `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, and `scripts-test` for `.github/release-governance.json` plus `.github/workflows/release-governance-check.yml`.",
      sampleAgentsCiMatrix,
    ].join("\n");

    const contributingOutsideClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hooks: `scripts-test` (`.github/release-governance.json`), `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/ci.yml`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`).",
      "Weekly checks run `.github/workflows/release-governance-check.yml`.",
    ].join("\n");

    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": agentsOutsideClause,
        "CONTRIBUTING.md": contributingOutsideClause,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: sampleApiDocsParityPaths,
        });
        assert.equal(errors.length, 4);
        for (const docRelPath of ["AGENTS.md", "CONTRIBUTING.md"]) {
          for (const govPath of [
            ".github/release-governance.json",
            ".github/workflows/release-governance-check.yml",
          ]) {
            assert.ok(
              errors.some(
                (err) =>
                  err.includes(docRelPath) &&
                  err.includes(govPath) &&
                  err.includes("ci-path-filters"),
              ),
              `Expected ci-path-filters error for '${docRelPath}' missing '${govPath}', got: ${errors.join("; ")}`,
            );
          }
        }
      },
    );
  });

  it("reports a clear parity failure when the ci-path-filters hook clause itself is missing", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const docWithoutCiFiltersClause = [
      "Packages: `packages/eslint-config` and `packages/wallet-core`.",
      "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
      "Hooks: `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`).",
      "Governance paths elsewhere: `.github/release-governance.json`, `.github/workflows/release-governance-check.yml`.",
    ].join("\n");

    withTempRepo(makeCompleteFiles({ "CONTRIBUTING.md": docWithoutCiFiltersClause }), (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /CONTRIBUTING\.md/);
      assert.match(errors[0], /ci-path-filters/);
    });
  });

  it("reports a clear parity failure when ux-docs-parity is omitted from docs/security-and-testing.md or .github/PULL_REQUEST_TEMPLATE.md", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const docWithoutUxParity =
      "Verification: `pnpm verify:api-docs` on `api_docs_parity` (`.env.example`, `README.md`, `docs/architecture.md`, `docs/security-and-testing.md`) and `pnpm verify:security-docs`.";

    for (const refDoc of UX_DOCS_PARITY_REFERENCE_DOC_PATHS) {
      withTempRepo(makeCompleteFiles({ [refDoc]: docWithoutUxParity }), (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: sampleApiDocsParityPaths,
        });
        assert.equal(errors.length, 1);
        assert.ok(errors[0].includes(refDoc));
        assert.match(errors[0], /ux-docs-parity/);
      });
    }
  });

  it("reports a failure when a required ux-docs-parity reference doc is missing", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const files = makeCompleteFiles();
    delete files[".github/PULL_REQUEST_TEMPLATE.md"];

    withTempRepo(files, (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /\.github\/PULL_REQUEST_TEMPLATE\.md/);
      assert.match(errors[0], /does not exist/);
    });
  });

  it("reports a failure when a required contributor guide file is missing", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const files = makeCompleteFiles();
    delete files["CONTRIBUTING.md"];

    withTempRepo(files, (tmpDir) => {
      const errors = verifyContributorDocsParity({
        workflow,
        workspaces: sampleWorkspaces,
        repoRoot: tmpDir,
        apiDocsParityPaths: sampleApiDocsParityPaths,
      });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /CONTRIBUTING\.md/);
      assert.match(errors[0], /does not exist/);
    });
  });

  it("extracts AGENTS.md CI matrix api_docs_parity cells, catch-all root exclusions, and docs/security-and-testing.md api_docs_parity clause while ignoring fenced code blocks", () => {
    const fencedOnly = [
      "```markdown",
      "| `AGENTS.md` (`api_docs_parity`) | `api-docs-parity` | `pnpm verify:api-docs` |",
      "| Other files (root Markdown except `AGENTS.md`) | skipped | check |",
      "`api_docs_parity` (`AGENTS.md`, `README.md`)",
      "```",
    ].join("\n");
    assert.deepEqual(extractAgentsCiMatrixApiDocsParityCells(fencedOnly), []);
    assert.equal(extractAgentsCiMatrixRootExclusionsClause(fencedOnly), null);
    assert.equal(extractSecurityTestingApiDocsParityClause(fencedOnly), null);

    const cells = extractAgentsCiMatrixApiDocsParityCells(sampleAgentsCiMatrix);
    assert.equal(cells.length, 2);
    assert.ok(cells[0].includes("docs/architecture.md"));
    assert.ok(cells[1].includes("docs/security-and-testing.md"));

    const rootClause = extractAgentsCiMatrixRootExclusionsClause(sampleAgentsCiMatrix);
    assert.ok(rootClause);
    assert.ok(rootClause.includes("README.md"));
    assert.ok(!rootClause.includes("docs/architecture.md"));

    const secClause = extractSecurityTestingApiDocsParityClause(completeSecurityTestingDoc);
    assert.ok(secClause);
    assert.ok(secClause.includes("README.md"));
    assert.ok(secClause.includes("docs/security-and-testing.md"));
  });

  it("excludes mintlify/ paths from getWatchedApiDocsParityNonMintlifyMarkdownPaths", () => {
    const paths = [
      ...sampleApiDocsParityPaths,
      "AGENTS.md",
      "mintlify/api-reference.mdx",
      "mintlify/skill.md",
    ];
    assert.deepEqual(getWatchedApiDocsParityNonMintlifyMarkdownPaths(paths), [
      "AGENTS.md",
      "README.md",
      "docs/architecture.md",
      "docs/security-and-testing.md",
    ]);
  });

  it("reports clear parity failures when AGENTS.md is omitted from the AGENTS.md CI matrix row, catch-all root exclusion row, or docs/security-and-testing.md api_docs_parity list", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const pathsWithAgents = [
      ...sampleApiDocsParityPaths,
      "AGENTS.md",
      "mintlify/post-quantum-security.mdx",
      "mintlify/skill.md",
    ];

    const contributorDocWithAgents = completeContributorDoc.replace(
      "`README.md`",
      "`README.md`, `AGENTS.md`, `mintlify/post-quantum-security.mdx`, `mintlify/skill.md`",
    );
    const matrixWithAgents = sampleAgentsCiMatrix
      .replace(
        "`docs/architecture.md`, `README.md`",
        "`AGENTS.md`, `docs/architecture.md`, `README.md`",
      )
      .replace(
        "root Markdown except `README.md`",
        "root Markdown except `README.md` and `AGENTS.md`",
      );
    const securityTestingWithAgents = completeSecurityTestingDoc.replace(
      "`README.md`",
      "`AGENTS.md`, `README.md`",
    );

    // Baseline with AGENTS.md everywhere (and Mintlify docs only in the Lefthook hook clause) passes.
    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": [contributorDocWithAgents, matrixWithAgents].join("\n"),
        "CONTRIBUTING.md": contributorDocWithAgents,
        "docs/security-and-testing.md": securityTestingWithAgents,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: pathsWithAgents,
        });
        assert.deepEqual(errors, []);
      },
    );

    // 1. Missing AGENTS.md in the AGENTS.md CI matrix api_docs_parity row.
    const matrixMissingAgentsRow = matrixWithAgents.replace("`AGENTS.md`, ", "");
    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": [contributorDocWithAgents, matrixMissingAgentsRow].join("\n"),
        "CONTRIBUTING.md": contributorDocWithAgents,
        "docs/security-and-testing.md": securityTestingWithAgents,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: pathsWithAgents,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /AGENTS\.md/);
        assert.match(errors[0], /Path-Scoped CI Job Matrix `api_docs_parity` rows/);
        assert.match(errors[0], /`AGENTS\.md`/);
      },
    );

    // 2. Missing AGENTS.md in the AGENTS.md catch-all root Markdown exclusion row.
    const matrixMissingRootExclusion = matrixWithAgents.replace(
      "root Markdown except `README.md` and `AGENTS.md`",
      "root Markdown except `README.md`",
    );
    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": [contributorDocWithAgents, matrixMissingRootExclusion].join("\n"),
        "CONTRIBUTING.md": contributorDocWithAgents,
        "docs/security-and-testing.md": securityTestingWithAgents,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: pathsWithAgents,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /AGENTS\.md/);
        assert.match(errors[0], /catch-all row/);
        assert.match(errors[0], /`AGENTS\.md`/);
      },
    );

    // 3. Missing AGENTS.md in docs/security-and-testing.md api_docs_parity list (even if mentioned elsewhere).
    const securityTestingMissingAgentsInList = [
      completeSecurityTestingDoc,
      "Other table referencing `README.md` / `AGENTS.md`.",
    ].join("\n");
    withTempRepo(
      makeCompleteFiles({
        "AGENTS.md": [contributorDocWithAgents, matrixWithAgents].join("\n"),
        "CONTRIBUTING.md": contributorDocWithAgents,
        "docs/security-and-testing.md": securityTestingMissingAgentsInList,
      }),
      (tmpDir) => {
        const errors = verifyContributorDocsParity({
          workflow,
          workspaces: sampleWorkspaces,
          repoRoot: tmpDir,
          apiDocsParityPaths: pathsWithAgents,
        });
        assert.equal(errors.length, 1);
        assert.match(errors[0], /docs\/security-and-testing\.md/);
        assert.match(errors[0], /`api_docs_parity` path list/);
        assert.match(errors[0], /`AGENTS\.md`/);
      },
    );
  });

  it("passes against the live repository AGENTS.md, CONTRIBUTING.md, docs/security-and-testing.md, .github/PULL_REQUEST_TEMPLATE.md, and ci.yml", () => {
    const ciContent = fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const workflow = parseCiWorkflow(ciContent);
    const liveWorkspaces = new Map([
      ["packages/eslint-config", { dir: "packages/eslint-config", name: "@turq/eslint-config" }],
      ["packages/wallet-core", { dir: "packages/wallet-core", name: "@turq/wallet-core" }],
      ["packages/wallet-ui", { dir: "packages/wallet-ui", name: "@turq/wallet-ui" }],
    ]);

    assert.equal(getConditionalCiJobs(workflow).length, 12);
    const errors = verifyContributorDocsParity({
      workflow,
      workspaces: liveWorkspaces,
      repoRoot: REPO_ROOT,
    });
    assert.deepEqual(errors, []);
  });
});

describe("verifyPackageCrossAppGuardrails", () => {
  const realCiContent = fs.readFileSync(
    path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  const fullWorkspaces = new Map([
    ["packages/eslint-config", { dir: "packages/eslint-config", name: "@turq/eslint-config" }],
    ["packages/wallet-core", { dir: "packages/wallet-core", name: "@turq/wallet-core" }],
    ["packages/wallet-ui", { dir: "packages/wallet-ui", name: "@turq/wallet-ui" }],
    ["apps/web", { dir: "apps/web", name: "turq-wallet-web" }],
    ["apps/extension", { dir: "apps/extension", name: "turq-wallet" }],
    ["apps/pulse", { dir: "apps/pulse", name: "turq-pulse" }],
  ]);

  it("extracts explicit apps/<name>, multi-arg path.join/resolve, and whole-apps scans while ignoring comments", () => {
    const appDirs = ["apps/extension", "apps/pulse", "apps/web"];

    assert.deepEqual(
      extractReferencedAppWorkspaces(
        `
        // apps/web/src/ignored.ts
        /* apps/extension/ignored.ts */
        const pulseCss = readFileSync(resolve(REPO_ROOT, "apps/pulse/src/index.css"), "utf8");
        `,
        appDirs,
      ),
      ["apps/pulse"],
    );

    assert.deepEqual(
      extractReferencedAppWorkspaces(
        `const webDir = path.join(REPO_ROOT, "apps", "web", "src");`,
        appDirs,
      ),
      ["apps/web"],
    );

    assert.deepEqual(
      extractReferencedAppWorkspaces(`const SCAN_ROOTS = ["packages", "apps"] as const;`, appDirs),
      ["apps/extension", "apps/pulse", "apps/web"],
    );

    assert.deepEqual(
      extractReferencedAppWorkspaces(`const files = collect(resolve(REPO_ROOT, "apps"));`, appDirs),
      ["apps/extension", "apps/pulse", "apps/web"],
    );
  });

  it("discovers cross-app guardrail targets across packages/*/src/**/__tests__/*.{ts,tsx}", () => {
    withTempRepo(
      {
        "packages/wallet-ui/src/components/__tests__/guardrail-a.test.tsx":
          'const target = resolve(REPO_ROOT, "apps/pulse/src/index.css");',
        "packages/wallet-ui/src/__tests__/guardrail-b.test.ts":
          'const roots = ["packages", "apps"];',
        "packages/wallet-ui/src/components/not-a-test.ts":
          'const ignored = "apps/web/src/index.ts";',
      },
      (tmpDir) => {
        const edges = discoverPackageCrossAppGuardrailTargets(fullWorkspaces, tmpDir);
        assert.deepEqual(edges, [
          {
            packageWorkspace: "packages/wallet-ui",
            testFileRel: "packages/wallet-ui/src/__tests__/guardrail-b.test.ts",
            targetApp: "apps/extension",
          },
          {
            packageWorkspace: "packages/wallet-ui",
            testFileRel: "packages/wallet-ui/src/__tests__/guardrail-b.test.ts",
            targetApp: "apps/pulse",
          },
          {
            packageWorkspace: "packages/wallet-ui",
            testFileRel: "packages/wallet-ui/src/__tests__/guardrail-b.test.ts",
            targetApp: "apps/web",
          },
          {
            packageWorkspace: "packages/wallet-ui",
            testFileRel: "packages/wallet-ui/src/components/__tests__/guardrail-a.test.tsx",
            targetApp: "apps/pulse",
          },
        ]);
      },
    );
  });

  it("passes on the live repository and confirms wallet-ui is decoupled from rust-build-artifacts", () => {
    const workflow = parseCiWorkflow(realCiContent);
    const { edges, errors } = verifyPackageCrossAppGuardrails(workflow, fullWorkspaces, REPO_ROOT);
    assert.deepEqual(errors, []);

    const walletUiTargets = new Set(
      edges
        .filter((edge) => edge.packageWorkspace === "packages/wallet-ui")
        .map((edge) => edge.targetApp),
    );
    assert.deepEqual([...walletUiTargets].sort(), ["apps/extension", "apps/pulse", "apps/web"]);

    const walletUiJob = workflow.jobs.get("wallet-ui");
    assert.ok(walletUiJob);
    assert.deepEqual(walletUiJob.needs, ["changes"]);
    assert.equal(walletUiJob.needs.includes("rust-build-artifacts"), false);
    for (const flag of [
      "wallet_core",
      "wallet_ui",
      "workspace_js",
      "web",
      "extension",
      "pulse",
      "ux_docs_parity",
      "ci_config",
    ]) {
      assert.ok(walletUiJob.changeFlags.has(flag), `Expected wallet-ui to trigger on '${flag}'`);
    }

    const rustBuildJob = workflow.jobs.get("rust-build-artifacts");
    assert.equal(rustBuildJob.changeFlags.has("pulse"), false);
    assert.equal(rustBuildJob.changeFlags.has("ux_docs_parity"), false);
    assert.equal(rustBuildJob.changeFlags.has("wallet_ui"), true);
  });

  it("fails when web, extension, or pulse is removed from the wallet-ui CI job triggers", () => {
    for (const [flag, appDir] of [
      ["web", "apps/web"],
      ["extension", "apps/extension"],
      ["pulse", "apps/pulse"],
    ]) {
      const pattern = new RegExp(
        `( {2}wallet-ui:[\\s\\S]*?) {6}needs\\.changes\\.outputs\\.${flag} == 'true' \\|\\|\\n`,
      );
      const mutatedCi = realCiContent.replace(pattern, "$1");
      assert.notEqual(mutatedCi, realCiContent, `Failed to remove '${flag}' from wallet-ui`);

      const workflow = parseCiWorkflow(mutatedCi);
      const { errors } = verifyPackageCrossAppGuardrails(workflow, fullWorkspaces, REPO_ROOT);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /\[wallet-ui\]/);
      assert.ok(errors[0].includes(appDir), `Expected error to mention '${appDir}': ${errors[0]}`);
      assert.ok(
        errors[0].includes(`needs.changes.outputs.${flag} == 'true'`),
        `Expected error to suggest '${flag}': ${errors[0]}`,
      );
    }
  });
});

describe("verifyReleaseGovernanceDocsParity", () => {
  function makeGovernanceConfig(rules, environment = { name: "release", canAdminsBypass: false }) {
    const config = {
      repository: "isaacnewton123/turq-wallet",
      ...(environment !== null ? { environment } : {}),
      branchRuleset: {
        name: "Protect main branch",
        target: "branch",
        enforcement: "active",
        include: ["~DEFAULT_BRANCH"],
        exclude: [],
        rules,
        bypassActors: [],
      },
    };
    return JSON.stringify(config, null, 2);
  }

  const BASE_RULES = [
    "deletion",
    "non_fast_forward",
    { type: "pull_request", parameters: { required_approving_review_count: 0 } },
    {
      type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "CI Status" }] },
    },
  ];

  function makeValidGovernanceRepo(overrides = {}) {
    return {
      ".github/release-governance.json": makeGovernanceConfig(BASE_RULES),
      ".github/workflows/release-governance-check.yml":
        "name: Scheduled Release Governance Check\n",
      "AGENTS.md": [
        "`.github/workflows/ci.yml` triggers on `push`, `pull_request`, `merge_group` (for GitHub Merge Queue), and `workflow_dispatch`.",
        "The `release` environment enforces required reviewers with `canAdminsBypass: false` so repository admins cannot bypass required reviewers.",
        "The `main` branch GitHub Ruleset (`Protect main branch` — enforcing pull requests, `CI Status`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`).",
        "Weekly checks run in `.github/workflows/release-governance-check.yml`.",
      ].join("\n"),
      "CONTRIBUTING.md": [
        "CI triggers and Merge Queue notes:",
        "- `merge_group` runs so GitHub Merge Queue can validate queued PRs against `main`.",
        "- The `main` branch ruleset (`Protect main branch` — enforcing pull requests, `CI Status`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`) alongside the `release` environment (`canAdminsBypass: false`).",
        "`.github/workflows/release-governance-check.yml` runs weekly.",
      ].join("\n"),
      "docs/security-and-testing.md": [
        "- **Release & Branch Governance Drift Verification:** `.github/workflows/release-governance-check.yml` verifies the protected `release` environment (`canAdminsBypass: false`) and the `Protect main branch` ruleset (`branchRuleset`, enforcing pull requests, `CI Status`, deletion protection, and non-fast-forward protection).",
      ].join("\n"),
      ...overrides,
    };
  }

  it("passes on valid synthetic governance docs with allowed merge_group trigger notes", () => {
    withTempRepo(makeValidGovernanceRepo(), (tmpDir) => {
      assert.deepEqual(verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir }), []);
    });
  });

  it("passes against the live repository governance config, workflow, and docs", () => {
    assert.deepEqual(verifyReleaseGovernanceDocsParity({ repoRoot: REPO_ROOT }), []);
  });

  it("fails when any governance doc claims Merge Queue in a Protect main branch or branchRuleset clause while merge_queue is absent", () => {
    const staleVariants = {
      "AGENTS.md": [
        "The `release` environment sets `canAdminsBypass: false`.",
        "The `main` branch GitHub Ruleset (`Protect main branch` — enforcing pull requests, **Merge Queue**, `CI Status`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`).",
        "Weekly checks run in `.github/workflows/release-governance-check.yml`.",
      ].join("\n"),
      "CONTRIBUTING.md": [
        "- The `main` branch ruleset (`Protect main branch` — enforcing pull requests, **Merge Queue**, `CI Status`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`) alongside the `release` environment (`canAdminsBypass: false`).",
        "`.github/workflows/release-governance-check.yml` runs weekly.",
      ].join("\n"),
      "docs/security-and-testing.md": [
        "`.github/workflows/release-governance-check.yml` checks the `release` environment (`canAdminsBypass: false`) and the `Protect main branch` ruleset (`branchRuleset`, enforcing pull requests, `CI Status`, Merge Queue, deletion protection, and non-fast-forward protection).",
      ].join("\n"),
    };

    for (const [docRelPath, staleContent] of Object.entries(staleVariants)) {
      withTempRepo(makeValidGovernanceRepo({ [docRelPath]: staleContent }), (tmpDir) => {
        const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
        assert.equal(errors.length, 1);
        assert.ok(
          errors[0].includes(docRelPath),
          `Expected error for '${docRelPath}': ${errors[0]}`,
        );
        assert.match(errors[0], /Merge Queue/);
        assert.match(errors[0], /merge_queue/);
      });
    }
  });

  it("catches stale Merge Queue claims in active main branch ruleset sentences without literal Protect main branch", () => {
    const docWithMainBranchRuleset = [
      "The `release` environment sets `canAdminsBypass: false`.",
      "An active `main` branch ruleset enforcing pull requests, `CI Status`, Merge Queue, deletion protection, and non-fast-forward protection.",
      "Weekly checks run in `.github/workflows/release-governance-check.yml`.",
    ].join("\n");

    withTempRepo(makeValidGovernanceRepo({ "AGENTS.md": docWithMainBranchRuleset }), (tmpDir) => {
      const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /AGENTS\.md/);
      assert.match(errors[0], /Merge Queue/);
    });
  });

  it("flags the reverse when merge_queue is restored in branchRuleset.rules but docs omit Merge Queue", () => {
    for (const mergeQueueRule of ["merge_queue", { type: "merge_queue", parameters: {} }]) {
      withTempRepo(
        makeValidGovernanceRepo({
          ".github/release-governance.json": makeGovernanceConfig([...BASE_RULES, mergeQueueRule]),
        }),
        (tmpDir) => {
          const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
          assert.equal(errors.length, RELEASE_GOVERNANCE_DOC_PATHS.length);
          for (const docRelPath of RELEASE_GOVERNANCE_DOC_PATHS) {
            assert.ok(
              errors.some(
                (err) => err.includes(docRelPath) && /does not document Merge Queue/.test(err),
              ),
              `Expected missing Merge Queue error for '${docRelPath}', got: ${errors.join("; ")}`,
            );
          }
        },
      );
    }
  });

  it("fails when any governance doc omits .github/workflows/release-governance-check.yml while that workflow exists", () => {
    for (const docRelPath of RELEASE_GOVERNANCE_DOC_PATHS) {
      const files = makeValidGovernanceRepo();
      files[docRelPath] = files[docRelPath].replaceAll(
        "`.github/workflows/release-governance-check.yml`",
        "the weekly workflow",
      );
      withTempRepo(files, (tmpDir) => {
        const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
        assert.equal(errors.length, 1);
        assert.ok(
          errors[0].includes(docRelPath),
          `Expected error for '${docRelPath}': ${errors[0]}`,
        );
        assert.ok(errors[0].includes(".github/workflows/release-governance-check.yml"));
      });
    }
  });

  it("does not require .github/workflows/release-governance-check.yml references when the workflow file does not exist", () => {
    const files = makeValidGovernanceRepo();
    delete files[".github/workflows/release-governance-check.yml"];
    for (const docRelPath of RELEASE_GOVERNANCE_DOC_PATHS) {
      files[docRelPath] = files[docRelPath].replaceAll(
        "`.github/workflows/release-governance-check.yml`",
        "the weekly workflow",
      );
    }
    withTempRepo(files, (tmpDir) => {
      assert.deepEqual(verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir }), []);
    });
  });

  it("ignores fenced code blocks when extracting branch ruleset clauses", () => {
    const markdown = [
      "```md",
      "Protect main branch enforces Merge Queue inside a code block.",
      "```",
      "`.github/workflows/ci.yml` triggers on `merge_group` (for GitHub Merge Queue).",
      "The `Protect main branch` ruleset enforces pull requests and `CI Status`.",
    ].join("\n");
    const clauses = extractBranchRulesetClauses(markdown);
    assert.deepEqual(clauses, [
      "The `Protect main branch` ruleset enforces pull requests and `CI Status`.",
    ]);
  });

  it("fails when any governance doc omits canAdminsBypass: false while environment.canAdminsBypass is false", () => {
    for (const docRelPath of RELEASE_GOVERNANCE_DOC_PATHS) {
      const files = makeValidGovernanceRepo();
      files[docRelPath] = files[docRelPath].replaceAll("`canAdminsBypass: false`", "reviewers");
      withTempRepo(files, (tmpDir) => {
        const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
        assert.equal(errors.length, 1);
        assert.ok(
          errors[0].includes(docRelPath),
          `Expected error for '${docRelPath}': ${errors[0]}`,
        );
        assert.match(errors[0], /canAdminsBypass/);
      });
    }
  });

  it("does not allow canAdminsBypass inside a fenced code block to satisfy governance doc parity", () => {
    const files = makeValidGovernanceRepo();
    files["AGENTS.md"] = [
      "The `main` branch GitHub Ruleset (`Protect main branch` — enforcing pull requests and `CI Status`) is codified in `.github/release-governance.json` (`branchRuleset`).",
      "Weekly checks run in `.github/workflows/release-governance-check.yml`.",
      "```json",
      '  "canAdminsBypass": false',
      "```",
      "```md",
      "`canAdminsBypass: false`",
      "```",
    ].join("\n");

    withTempRepo(files, (tmpDir) => {
      const errors = verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /AGENTS\.md/);
      assert.match(errors[0], /canAdminsBypass/);
    });
  });

  it("skips the canAdminsBypass doc requirement when environment.canAdminsBypass is true or environment is omitted", () => {
    for (const envConfig of [{ name: "release", canAdminsBypass: true }, null]) {
      const files = makeValidGovernanceRepo({
        ".github/release-governance.json": makeGovernanceConfig(BASE_RULES, envConfig),
      });
      for (const docRelPath of RELEASE_GOVERNANCE_DOC_PATHS) {
        files[docRelPath] = files[docRelPath].replaceAll("`canAdminsBypass: false`", "reviewers");
      }
      withTempRepo(files, (tmpDir) => {
        assert.deepEqual(verifyReleaseGovernanceDocsParity({ repoRoot: tmpDir }), []);
      });
    }
  });
});

describe("verifyReleaseEdgeSecretsScoping", () => {
  const realReleaseContent = fs.readFileSync(
    path.join(REPO_ROOT, ".github", "workflows", "release.yml"),
    "utf8",
  );

  it("passes on the live .github/workflows/release.yml", () => {
    assert.deepEqual(verifyReleaseEdgeSecretsScoping(realReleaseContent), []);
  });

  it("accepts Edge publish secrets when job uses scalar, quoted, block-mapping, or flow-mapping environment: release", () => {
    const variants = [
      "    environment: release",
      '    environment: "release" # protected release env',
      "    environment: 'release'",
      "    environment:\n      name: release\n      url: https://microsoftedge.microsoft.com/addons",
      "    environment: { name: release, url: https://microsoftedge.microsoft.com/addons }",
    ];

    for (const envBlock of variants) {
      const releaseYaml = `name: Release Extension
jobs:
  publish-edge-addon:
    runs-on: ubuntu-latest
${envBlock}
    steps:
      - name: Publish
        env:
          EDGE_PRODUCT_ID: \${{ secrets.EDGE_PRODUCT_ID }}
          EDGE_CLIENT_ID: \${{ secrets.EDGE_CLIENT_ID }}
          EDGE_API_KEY: \${{ secrets.EDGE_API_KEY }}
        run: node scripts/publish-edge-addon.mjs
`;
      assert.deepEqual(
        verifyReleaseEdgeSecretsScoping(releaseYaml),
        [],
        `Expected variant '${envBlock}' to pass`,
      );
    }
  });

  it("fails when a test fixture adds secrets.EDGE_API_KEY to validate-tag without environment: release", () => {
    const mutatedRelease = realReleaseContent.replace(
      "          node scripts/sync-release-governance.mjs --check\n",
      `          node scripts/sync-release-governance.mjs --check

      - name: Leak Edge API key outside release environment
        env:
          EDGE_API_KEY: \${{ secrets.EDGE_API_KEY }}
        run: echo "check"
`,
    );
    assert.notEqual(mutatedRelease, realReleaseContent);
    const errors = verifyReleaseEdgeSecretsScoping(mutatedRelease);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /validate-tag/);
    assert.match(errors[0], /secrets\.EDGE_API_KEY/);
    assert.match(errors[0], /environment: release/);
    assert.match(errors[0], /found: none/);
  });

  it("fails for each EDGE_* secret in dot or bracket notation when environment is missing or not release", () => {
    for (const secretName of EDGE_PUBLISH_SECRET_NAMES) {
      const dotYaml = `name: Release Extension
jobs:
  package-extension:
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - name: Use secret
        env:
          VAL: \${{ secrets.${secretName} }}
        run: echo "dry-run"
`;
      const dotErrors = verifyReleaseEdgeSecretsScoping(dotYaml);
      assert.equal(dotErrors.length, 1);
      assert.match(dotErrors[0], /package-extension/);
      assert.ok(dotErrors[0].includes(`secrets.${secretName}`));
      assert.match(dotErrors[0], /found: 'staging'/);

      const bracketYaml = `name: Release Extension
jobs:
  validate-tag:
    runs-on: ubuntu-latest
    steps:
      - name: Use bracket secret
        env:
          VAL: \${{ secrets['${secretName}'] }}
        run: echo "check"
`;
      const bracketErrors = verifyReleaseEdgeSecretsScoping(bracketYaml);
      assert.equal(bracketErrors.length, 1);
      assert.match(bracketErrors[0], /validate-tag/);
      assert.ok(bracketErrors[0].includes(`secrets.${secretName}`));
    }
  });

  it("ignores pure YAML comments mentioning secrets.EDGE_* but flags expression references inside shell comments", () => {
    const commentOnlyYaml = `name: Release Extension
jobs:
  validate-tag:
    runs-on: ubuntu-latest
    steps:
      # Never read secrets.EDGE_API_KEY outside environment: release
      - name: Check
        run: echo "ok"
`;
    assert.deepEqual(verifyReleaseEdgeSecretsScoping(commentOnlyYaml), []);

    const shellExprCommentYaml = `name: Release Extension
jobs:
  validate-tag:
    runs-on: ubuntu-latest
    steps:
      - name: Check
        run: |
          # \${{ secrets.EDGE_API_KEY }}
          echo "ok"
`;
    const errors = verifyReleaseEdgeSecretsScoping(shellExprCommentYaml);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /validate-tag/);
    assert.match(errors[0], /secrets\.EDGE_API_KEY/);
  });

  it("does not allow nested environment: release under steps to satisfy job-level environment extraction", () => {
    const spoofedJobLines = [
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Fake",
      "        with:",
      "          environment: release",
    ];
    assert.equal(extractJobEnvironmentName(spoofedJobLines), null);
  });
});
