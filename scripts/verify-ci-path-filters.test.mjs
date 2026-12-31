import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  discoverWasmPackOutputWorkspaces,
  extractReusableWorkflowCall,
  parseCiWorkflow,
  UX_DOCS_PARITY_PATHS,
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

  it("passes on the real ci.yml and lefthook.yml and scopes ux_docs_parity to shared-packages and rust-build-artifacts", () => {
    const workflow = parseCiWorkflow(realCiContent);
    assert.deepEqual(verifyUxDocsParity(workflow, realLefthookContent), []);
    assert.ok(UX_DOCS_PARITY_PATHS.includes("docs/ux-and-design-system.md"));
    assert.ok(workflow.jobs.get("shared-packages").changeFlags.has("ux_docs_parity"));
    assert.ok(workflow.jobs.get("rust-build-artifacts").changeFlags.has("ux_docs_parity"));
    assert.equal(workflow.jobs.get("web-wallet").changeFlags.has("ux_docs_parity"), false);
    assert.equal(workflow.jobs.get("extension-e2e").changeFlags.has("ux_docs_parity"), false);
    assert.equal(workflow.jobs.get("pulse").changeFlags.has("ux_docs_parity"), false);
  });

  it("fails when docs/ux-and-design-system.md is missing from ci.yml path filters", () => {
    const mutatedCi = realCiContent.replace(
      / {16}docs\/ux-and-design-system\.md\)\n {18}ux_docs_parity=true\n {18};;\n/,
      "",
    );
    assert.notEqual(mutatedCi, realCiContent);
    const workflow = parseCiWorkflow(mutatedCi);
    const errors = verifyUxDocsParity(workflow, realLefthookContent);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /docs\/ux-and-design-system\.md/);
    assert.match(errors[0], /does not match any path filter/);
  });

  it("fails when shared-packages omits ux_docs_parity in ci.yml", () => {
    const mutatedCi = realCiContent.replace(
      /( {2}shared-packages:[\s\S]*?) {8}needs\.changes\.outputs\.ux_docs_parity == 'true' \|\|\n/,
      "$1",
    );
    assert.notEqual(mutatedCi, realCiContent);
    const workflow = parseCiWorkflow(mutatedCi);
    const errors = verifyUxDocsParity(workflow, realLefthookContent);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /docs\/ux-and-design-system\.md/);
    assert.match(errors[0], /does not trigger job 'shared-packages'/);
  });

  it("fails when docs/ux-and-design-system.md is missing from lefthook.yml ux-docs-parity globs", () => {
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
});
