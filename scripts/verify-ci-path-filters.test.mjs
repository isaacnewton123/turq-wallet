import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  discoverWasmPackOutputWorkspaces,
  extractReusableWorkflowCall,
  parseCiWorkflow,
  parseLefthookCommand,
  validateLefthookWorkflowLint,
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
