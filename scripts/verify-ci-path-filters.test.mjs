import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  discoverWasmPackOutputWorkspaces,
  extractReusableWorkflowCall,
  parseCiWorkflow,
  verifyRustArtifactsCacheKey,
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
