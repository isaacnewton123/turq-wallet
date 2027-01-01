import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  discoverWasmPackOutputWorkspaces,
  extractBacktickTokens,
  extractReusableWorkflowCall,
  getConditionalCiJobs,
  getWatchedApiDocsParityMarkdownPaths,
  parseCiWorkflow,
  parseLefthookCommand,
  UX_DOCS_PARITY_PATHS,
  UX_DOCS_PARITY_REFERENCE_DOC_PATHS,
  validateLefthookWorkflowLint,
  verifyContributorDocsParity,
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

  const completeContributorDoc = [
    "Packages: `packages/eslint-config` and `packages/wallet-core`.",
    "Conditional CI jobs: `rust-lint-and-test`, `security-docs-parity`.",
    "Watched API docs: `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`.",
  ].join("\n");

  const completeUxRefDoc =
    "UX Docs Parity (`ux-docs-parity`): `pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts`.";

  function makeCompleteFiles(overrides = {}) {
    return {
      "AGENTS.md": completeContributorDoc,
      "CONTRIBUTING.md": completeContributorDoc,
      "docs/security-and-testing.md": completeUxRefDoc,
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
      "Watched API docs: `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`.",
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
      "Watched API docs: `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`.",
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

      withTempRepo(makeCompleteFiles({ "AGENTS.md": docWithoutPath }), (tmpDir) => {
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

  it("reports a clear parity failure when ux-docs-parity is omitted from docs/security-and-testing.md or .github/PULL_REQUEST_TEMPLATE.md", () => {
    const workflow = parseCiWorkflow(makeConditionalJobsCiYaml());
    const docWithoutUxParity =
      "Verification: `pnpm verify:api-docs` and `pnpm verify:security-docs`.";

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

    assert.equal(getConditionalCiJobs(workflow).length, 11);
    const errors = verifyContributorDocsParity({
      workflow,
      workspaces: liveWorkspaces,
      repoRoot: REPO_ROOT,
    });
    assert.deepEqual(errors, []);
  });
});
