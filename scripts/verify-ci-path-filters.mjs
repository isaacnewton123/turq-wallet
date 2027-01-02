#!/usr/bin/env node
/**
 * CI path-filter dependency parity check for Turq Wallet monorepo.
 *
 * Uses only Node.js built-in modules so it can run inside the lightweight
 * `changes` job without `pnpm install` overhead.
 *
 * Verifies that `.github/workflows/ci.yml`:
 * 1. Keeps `changes` job outputs, initializations, fallback assignments, and
 *    `GITHUB_OUTPUT` emissions consistent, and routes this script to `ci_config`.
 * 2. Triggers every dependent CI job (and its conditional upstream `needs` jobs)
 *    for all direct and transitive `workspace:*` dependencies declared in
 *    `apps/* /package.json` and `packages/* /package.json`.
 * 3. Triggers every dependent CI job (and its conditional upstream `needs` jobs)
 *    for all relative cross-workspace and shared `scripts/` imports found in
 *    `apps/* /scripts/**` and `apps/* /tests/**`, and for cross-workspace `apps/*`
 *    guardrail targets scanned by `packages/* /src/** /__tests__/*.{ts,tsx}`.
 * 4. Ensures workspaces exporting generated Rust WASM bindings trigger on `rust`
 *    changes and depend on `rust-build-artifacts`.
 * 5. Ensures every path in `API_DOCS_PARITY_PATHS` (exported by
 *    `scripts/verify-api-docs-parity.mjs`) triggers `api-docs-parity` in both
 *    `.github/workflows/ci.yml` and `lefthook.yml`, every path in
 *    `SECURITY_DOCS_PARITY_PATHS` (exported by
 *    `scripts/verify-security-docs-parity.mjs`) triggers `security-docs-parity`
 *    in both `.github/workflows/ci.yml` and `lefthook.yml`, every path in
 *    `UX_DOCS_PARITY_PATHS` (derived dynamically from
 *    `packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts`) triggers
 *    `wallet-ui` in `.github/workflows/ci.yml` and `ux-docs-parity` in
 *    `lefthook.yml`, and the `ci-path-filters` hook in `lefthook.yml` covers
 *    core workflow/parity files, release governance files
 *    (`.github/release-governance.json`,
 *    `.github/workflows/release-governance-check.yml`), contributor guides
 *    (`AGENTS.md`, `CONTRIBUTING.md`), UX docs parity reference docs
 *    (`docs/security-and-testing.md`, `.github/PULL_REQUEST_TEMPLATE.md`),
 *    workspace manifests, local composite actions (`.github/actions/**`), app
 *    scripts/tests (`apps/* /scripts/**`, `apps/* /tests/**`), and package
 *    guardrail tests (`packages/* /src/** /__tests__/*.{ts,tsx}`), and the
 *    `workflow-lint` hook in `lefthook.yml` covers workflow files and composite
 *    actions while running repository-wide `actionlint` without `{staged_files}`.
 * 6. Ensures `Swatinem/rust-cache` `shared-key` in `.github/workflows/release.yml`
 *    (`build-wasm`) matches `.github/workflows/ci.yml` (`rust-build-artifacts`).
 * 7. Ensures `RUST_ARTIFACTS_CACHE_KEY` in the `changes` job hashes
 *    `.github/actions/rust-artifacts-manifest.txt` and
 *    `.github/workflows/reusable-rust-build.yml`.
 * 8. Ensures `AGENTS.md` and `CONTRIBUTING.md` document every workspace package
 *    under `packages/`, every conditional CI job in `.github/workflows/ci.yml`,
 *    every watched Markdown doc in `API_DOCS_PARITY_PATHS`, and both release
 *    governance paths (`.github/release-governance.json` and
 *    `.github/workflows/release-governance-check.yml`) in their
 *    `ci-path-filters` hook clause, ensures `AGENTS.md` documents every
 *    non-Mintlify watched Markdown doc in its Path-Scoped CI Job Matrix
 *    `api_docs_parity` rows and excludes every watched root Markdown doc in
 *    its catch-all row, and ensures `docs/security-and-testing.md` documents
 *    every non-Mintlify watched Markdown doc in its `api_docs_parity` path list
 *    and that `docs/security-and-testing.md` and
 *    `.github/PULL_REQUEST_TEMPLATE.md` document `ux-docs-parity`.
 * 9. Ensures `AGENTS.md`, `CONTRIBUTING.md`, and `docs/security-and-testing.md`
 *    match `.github/release-governance.json` (`branchRuleset.rules` Merge Queue
 *    parity and `environment.canAdminsBypass: false` admin bypass protection)
 *    and reference `.github/workflows/release-governance-check.yml` when that
 *    workflow file exists.
 * 10. Ensures `.github/workflows/release.yml` only references
 *     `secrets.EDGE_PRODUCT_ID`, `secrets.EDGE_CLIENT_ID`, and
 *     `secrets.EDGE_API_KEY` inside jobs scoped to `environment: release`.
 *
 * Usage:
 *   node scripts/verify-ci-path-filters.mjs [--ci-file <path>] [--release-file <path>] [--lefthook-file <path>]
 */

import fs from "node:fs";
import path from "node:path";
import { API_DOCS_PARITY_PATHS } from "./verify-api-docs-parity.mjs";
import { SECURITY_DOCS_PARITY_PATHS } from "./verify-security-docs-parity.mjs";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

const WORKSPACE_TO_CI_JOB = {
  "packages/eslint-config": "shared-packages",
  "packages/wallet-core": "shared-packages",
  "packages/wallet-ui": "wallet-ui",
  "apps/web": "web-wallet",
  "apps/extension": "extension-e2e",
  "apps/pulse": "pulse",
};

const PACKAGE_GUARDRAIL_TEST_PATTERN =
  /^packages\/[^/]+\/src\/(?:.+\/)?__tests__\/[^/]+\.(?:ts|tsx)$/;

const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]);
const WORKSPACE_SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const PARITY_SCRIPT_REL = "scripts/verify-ci-path-filters.mjs";
const API_DOCS_PARITY_SCRIPT_REL = "scripts/verify-api-docs-parity.mjs";
const SECURITY_DOCS_PARITY_SCRIPT_REL = "scripts/verify-security-docs-parity.mjs";
const UX_DOCS_PARITY_TEST_REL = "packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts";
const CI_WORKFLOW_REL = ".github/workflows/ci.yml";
const RELEASE_WORKFLOW_REL = ".github/workflows/release.yml";
const RELEASE_GOVERNANCE_CONFIG_REL = ".github/release-governance.json";
const RELEASE_GOVERNANCE_CHECK_WORKFLOW_REL = ".github/workflows/release-governance-check.yml";
const REUSABLE_RUST_BUILD_WORKFLOW_REL = ".github/workflows/reusable-rust-build.yml";
const RUST_ARTIFACTS_MANIFEST_REL = ".github/actions/rust-artifacts-manifest.txt";
const REQUIRED_RUST_ARTIFACTS_CACHE_KEY_HASH_PATHS = [
  RUST_ARTIFACTS_MANIFEST_REL,
  REUSABLE_RUST_BUILD_WORKFLOW_REL,
];
const LEFTHOOK_REL = "lefthook.yml";
const CONTRIBUTOR_DOC_PATHS = Object.freeze(["AGENTS.md", "CONTRIBUTING.md"]);
export const UX_DOCS_PARITY_REFERENCE_DOC_PATHS = Object.freeze([
  "docs/security-and-testing.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
]);
export const RELEASE_GOVERNANCE_DOC_PATHS = Object.freeze([
  "AGENTS.md",
  "CONTRIBUTING.md",
  "docs/security-and-testing.md",
]);
export const EDGE_PUBLISH_SECRET_NAMES = Object.freeze([
  "EDGE_PRODUCT_ID",
  "EDGE_CLIENT_ID",
  "EDGE_API_KEY",
]);
const RELEASE_ENVIRONMENT_NAME = "release";

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function parseArgs(argv) {
  let ciFile = path.join(REPO_ROOT, CI_WORKFLOW_REL);
  let releaseFile = path.join(REPO_ROOT, RELEASE_WORKFLOW_REL);
  let lefthookFile = path.join(REPO_ROOT, LEFTHOOK_REL);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--ci-file") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --ci-file");
      }
      ciFile = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--release-file") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --release-file");
      }
      releaseFile = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--lefthook-file") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --lefthook-file");
      }
      lefthookFile = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/verify-ci-path-filters.mjs [--ci-file <path>] [--release-file <path>] [--lefthook-file <path>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { ciFile, releaseFile, lefthookFile };
}

function globToRegExp(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      regex += ".*";
    } else if (ch === "?") {
      regex += ".";
    } else if ("\\^$+?.()|[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

function lefthookGlobToRegExp(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        regex += "(?:.*/)?";
        i += 2;
      } else {
        regex += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      regex += "[^/]*";
    } else if (ch === "?") {
      regex += "[^/]";
    } else if (ch === "{") {
      const closeIdx = pattern.indexOf("}", i + 1);
      if (closeIdx !== -1) {
        const alternatives = pattern
          .slice(i + 1, closeIdx)
          .split(",")
          .map((alt) => alt.replace(/[\\^$+?.()|[\]{}*]/g, "\\$&"));
        regex += `(?:${alternatives.join("|")})`;
        i = closeIdx;
      } else {
        regex += "\\{";
      }
    } else if ("\\^$+?.()|[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

function toSamplePath(pathOrGlob) {
  return pathOrGlob
    .replaceAll("**", "__sample__/__sample__")
    .replaceAll("*", "__sample__")
    .replaceAll("?", "x");
}

export function parseLefthookCommand(lefthookContent, commandName) {
  const lines = lefthookContent.split(/\r?\n/);
  const preCommitIdx = lines.findIndex((line) => /^pre-commit:\s*$/.test(line));
  if (preCommitIdx === -1) {
    throw new Error("Could not find 'pre-commit:' section in lefthook.yml");
  }

  let commandsIdx = -1;
  for (let i = preCommitIdx + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i]) && !lines[i].startsWith("#")) break;
    if (/^ {2}commands:\s*$/.test(lines[i])) {
      commandsIdx = i;
      break;
    }
  }
  if (commandsIdx === -1) {
    throw new Error("Could not find 'pre-commit.commands:' section in lefthook.yml");
  }

  const escapedCmd = commandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cmdRe = new RegExp(`^ {4}${escapedCmd}:\\s*$`);
  let cmdIdx = -1;
  for (let i = commandsIdx + 1; i < lines.length; i += 1) {
    if (/^ {0,2}\S/.test(lines[i]) && !lines[i].trimStart().startsWith("#")) break;
    if (cmdRe.test(lines[i])) {
      cmdIdx = i;
      break;
    }
  }
  if (cmdIdx === -1) {
    return null;
  }

  const globs = [];
  let run = null;
  for (let i = cmdIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    if (indent <= 4) break;

    const globMatch = line.match(/^ {6}glob:\s*(.*)$/);
    if (globMatch) {
      const rest = globMatch[1].trim();
      if (rest.startsWith("[") && rest.endsWith("]")) {
        for (const item of rest.slice(1, -1).split(",")) {
          const cleaned = parseYamlScalar(item) ?? "";
          if (cleaned) globs.push(cleaned);
        }
      } else if (rest) {
        const cleaned = parseYamlScalar(rest) ?? "";
        if (cleaned) globs.push(cleaned);
      } else {
        for (let j = i + 1; j < lines.length; j += 1) {
          const itemLine = lines[j];
          if (itemLine.trim() === "" || itemLine.trimStart().startsWith("#")) continue;
          const itemMatch = itemLine.match(/^ {8}-\s+(.+)$/);
          if (!itemMatch) break;
          const cleaned = parseYamlScalar(itemMatch[1]) ?? "";
          if (cleaned) globs.push(cleaned);
          i = j;
        }
      }
      continue;
    }

    const runMatch = line.match(/^ {6}run:\s*(.*)$/);
    if (runMatch) {
      const rest = runMatch[1].trim();
      if (!rest || /^[|>][+-]?$/.test(rest)) {
        const blockLines = [];
        for (let j = i + 1; j < lines.length; j += 1) {
          const blockLine = lines[j];
          if (blockLine.trim() === "") {
            blockLines.push("");
            i = j;
            continue;
          }
          const blockIndent = blockLine.match(/^ */)[0].length;
          if (blockIndent < 8) break;
          blockLines.push(blockLine.trim());
          i = j;
        }
        run = blockLines.join(rest.startsWith(">") ? " " : "\n").trim();
      } else {
        run = parseYamlScalar(rest) ?? "";
      }
    }
  }

  return { globs, run };
}

function parseLefthookCommandGlobs(lefthookContent, commandName) {
  const command = parseLefthookCommand(lefthookContent, commandName);
  return command ? command.globs : null;
}

export function validateLefthookWorkflowLint(
  lefthookContent,
  requiredWorkflowPaths = [CI_WORKFLOW_REL, ".github/workflows/sample.yaml"],
  requiredActionPaths = [".github/actions/example/action.yml"],
) {
  const errors = [];
  const command = parseLefthookCommand(lefthookContent, "workflow-lint");
  if (!command) {
    errors.push("[lefthook.yml] Pre-commit hook 'workflow-lint' is missing.");
    return errors;
  }

  if (command.globs.length === 0) {
    errors.push("[lefthook.yml] Pre-commit hook 'workflow-lint' has an empty 'glob' list.");
  } else {
    const regexes = command.globs.map(lefthookGlobToRegExp);
    for (const workflowPath of requiredWorkflowPaths) {
      if (!regexes.some((re) => re.test(workflowPath))) {
        errors.push(
          `[lefthook.yml] Pre-commit hook 'workflow-lint' glob does not cover workflow path '${workflowPath}'.`,
        );
      }
    }
    for (const actionPath of requiredActionPaths) {
      if (!regexes.some((re) => re.test(actionPath))) {
        errors.push(
          `[lefthook.yml] Pre-commit hook 'workflow-lint' glob does not cover composite action path '${actionPath}'.`,
        );
      }
    }
  }

  if (!command.run) {
    errors.push("[lefthook.yml] Pre-commit hook 'workflow-lint' is missing a 'run' command.");
  } else {
    if (!/\bactionlint\b/.test(command.run)) {
      errors.push(
        `[lefthook.yml] Pre-commit hook 'workflow-lint' 'run' command must invoke 'actionlint' (found: '${command.run}').`,
      );
    }
    if (command.run.includes("{staged_files}")) {
      errors.push(
        "[lefthook.yml] Pre-commit hook 'workflow-lint' 'run' command must not pass '{staged_files}' to 'actionlint'; run repository-wide 'actionlint' so composite action edits validate all workflow call sites.",
      );
    }
  }

  return errors;
}

function hasWasmExports(exportsField) {
  if (typeof exportsField === "string") {
    return exportsField.endsWith(".wasm") || exportsField.startsWith("./wasm/");
  }
  if (Array.isArray(exportsField)) {
    return exportsField.some((entry) => hasWasmExports(entry));
  }
  if (exportsField && typeof exportsField === "object") {
    return Object.entries(exportsField).some(
      ([key, entry]) => key === "./wasm" || key.startsWith("./wasm/") || hasWasmExports(entry),
    );
  }
  return false;
}

function discoverWorkspaces() {
  const workspaces = new Map();
  const nameToPath = new Map();

  for (const parent of ["packages", "apps"]) {
    const parentAbs = path.join(REPO_ROOT, parent);
    if (!fs.existsSync(parentAbs)) continue;
    for (const entry of fs.readdirSync(parentAbs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgJsonPath = path.join(parentAbs, entry.name, "package.json");
      if (!fs.existsSync(pkgJsonPath)) continue;
      const relDir = `${parent}/${entry.name}`;
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
      const directWorkspaceDeps = new Set();
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const deps = pkg[field];
        if (!deps || typeof deps !== "object") continue;
        for (const [depName, spec] of Object.entries(deps)) {
          if (typeof spec === "string" && spec.startsWith("workspace:")) {
            directWorkspaceDeps.add(depName);
          }
        }
      }
      workspaces.set(relDir, {
        dir: relDir,
        name: pkg.name,
        directWorkspaceDepNames: [...directWorkspaceDeps].sort(),
        workspaceDeps: [],
        exportsWasmBindings: hasWasmExports(pkg.exports),
      });
      if (pkg.name) {
        nameToPath.set(pkg.name, relDir);
      }
    }
  }

  for (const ws of workspaces.values()) {
    const resolved = new Set();
    const queue = [...ws.directWorkspaceDepNames];
    while (queue.length > 0) {
      const depName = queue.shift();
      const depDir = nameToPath.get(depName);
      if (!depDir || resolved.has(depDir) || depDir === ws.dir) continue;
      resolved.add(depDir);
      const depWs = workspaces.get(depDir);
      if (depWs) {
        for (const transitive of depWs.directWorkspaceDepNames) {
          queue.push(transitive);
        }
      }
    }
    ws.workspaceDeps = [...resolved].sort();
  }

  return workspaces;
}

function walkFiles(dirPath) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function extractRelativeImportSpecifiers(source) {
  const cleaned = stripJsComments(source);
  const specifiers = new Set();
  const patterns = [
    /(?:^|[\s;{}])(?:import|export)\s+[\s\S]*?\bfrom\s*["'](\.[^"']+)["']/gm,
    /(?:^|[\s;{}])import\s*["'](\.[^"']+)["']/gm,
    /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/gm,
    /\brequire\s*\(\s*["'](\.[^"']+)["']\s*\)/gm,
  ];
  for (const re of patterns) {
    for (const match of cleaned.matchAll(re)) {
      specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

function resolveImportTarget(fromFileAbs, specifier) {
  const base = path.resolve(path.dirname(fromFileAbs), specifier);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) {
    return base;
  }
  for (const ext of SCRIPT_EXTENSIONS) {
    if (fs.existsSync(`${base}${ext}`)) {
      return `${base}${ext}`;
    }
  }
  return base;
}

function resolveWorkspaceImportTarget(fromFileAbs, specifier) {
  const base = path.resolve(path.dirname(fromFileAbs), specifier);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) {
    return base;
  }
  for (const ext of WORKSPACE_SOURCE_EXTENSIONS) {
    const candidate = `${base}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  const existingExt = path.extname(base);
  if (existingExt === ".js" || existingExt === ".mjs" || existingExt === ".cjs") {
    const stem = base.slice(0, -existingExt.length);
    const tsAlts =
      existingExt === ".mjs"
        ? [".mts"]
        : existingExt === ".cjs"
          ? [".cts"]
          : [".ts", ".tsx", ".jsx"];
    for (const ext of tsAlts) {
      const candidate = `${stem}${ext}`;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }
  for (const ext of WORKSPACE_SOURCE_EXTENSIONS) {
    const indexCandidate = path.join(base, `index${ext}`);
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      return indexCandidate;
    }
  }
  return base;
}

export function discoverUxDocsParityPaths(
  testFileRel = UX_DOCS_PARITY_TEST_REL,
  repoRoot = REPO_ROOT,
) {
  const normalizedTestRel = toPosix(testFileRel);
  const testFileAbs = path.resolve(repoRoot, normalizedTestRel);
  const source = fs.readFileSync(testFileAbs, "utf8");
  const cleaned = stripJsComments(source);

  const discovered = new Set([normalizedTestRel]);

  // 1. Collect string literal constants (e.g. `const UX_DOC_PATH = "docs/ux-and-design-system.md";`).
  const stringConstants = new Map();
  for (const match of cleaned.matchAll(
    /\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[^=]+)?\s*=\s*(["'])([^"'\r\n]+)\2(?:\s+as\s+const)?\s*(?:;|$)/gm,
  )) {
    stringConstants.set(match[1], match[3]);
  }

  // 2. Collect every repo-relative path passed to `readFileSync(resolve(repoRoot, ...))`.
  for (const match of cleaned.matchAll(
    /(?:^|[^A-Za-z0-9_$.])(?:fs\.)?readFileSync\s*\(\s*(?:path\.)?(?:resolve|join)\s*\(([^)]+)\)/g,
  )) {
    const rawArgs = match[1]
      .split(",")
      .map((arg) => arg.trim())
      .filter(Boolean);
    if (rawArgs.length < 2) continue;
    if (!/^repo_?root$/i.test(rawArgs[0])) continue;

    const segments = [];
    let resolvedAll = true;
    for (const arg of rawArgs.slice(1)) {
      const literalMatch = arg.match(/^(["'])([^"'\r\n]+)\1$/);
      if (literalMatch) {
        segments.push(literalMatch[2]);
      } else if (stringConstants.has(arg)) {
        segments.push(stringConstants.get(arg));
      } else {
        resolvedAll = false;
        break;
      }
    }
    if (!resolvedAll || segments.length === 0) continue;

    const targetAbs = path.resolve(repoRoot, ...segments);
    const targetRel = toPosix(path.relative(repoRoot, targetAbs));
    if (targetRel && !targetRel.startsWith("../") && targetRel !== "..") {
      discovered.add(targetRel);
    }
  }

  // 3. Collect every local relative import resolved to its workspace source file.
  for (const specifier of extractRelativeImportSpecifiers(source)) {
    const targetAbs = resolveWorkspaceImportTarget(testFileAbs, specifier);
    const targetRel = toPosix(path.relative(repoRoot, targetAbs));
    if (targetRel && !targetRel.startsWith("../") && targetRel !== "..") {
      discovered.add(targetRel);
    }
  }

  return Object.freeze([...discovered].sort());
}

export const UX_DOCS_PARITY_PATHS = discoverUxDocsParityPaths();

function findOwnerWorkspace(relPath, workspaces) {
  for (const wsDir of workspaces.keys()) {
    if (relPath === wsDir || relPath.startsWith(`${wsDir}/`)) {
      return wsDir;
    }
  }
  return null;
}

function discoverCrossWorkspaceScriptImports(workspaces) {
  const edges = [];
  for (const wsDir of workspaces.keys()) {
    if (!wsDir.startsWith("apps/")) continue;
    for (const subDir of ["scripts", "tests"]) {
      const scanDir = path.join(REPO_ROOT, wsDir, subDir);
      if (!fs.existsSync(scanDir)) continue;
      for (const fileAbs of walkFiles(scanDir)) {
        if (!SCRIPT_EXTENSIONS.has(path.extname(fileAbs))) continue;
        const source = fs.readFileSync(fileAbs, "utf8");
        for (const specifier of extractRelativeImportSpecifiers(source)) {
          const targetAbs = resolveImportTarget(fileAbs, specifier);
          const targetRel = toPosix(path.relative(REPO_ROOT, targetAbs));
          const targetWorkspace = findOwnerWorkspace(targetRel, workspaces);
          const isExternalWorkspace = Boolean(targetWorkspace && targetWorkspace !== wsDir);
          const isSharedRootScript = targetRel.startsWith("scripts/");
          if (isExternalWorkspace || isSharedRootScript) {
            edges.push({
              consumerWorkspace: wsDir,
              importerRel: toPosix(path.relative(REPO_ROOT, fileAbs)),
              targetRel,
              targetWorkspace: targetWorkspace ?? "scripts",
            });
            const ext = path.extname(targetRel);
            if (ext && ext !== ".ts") {
              const dtsRel = `${targetRel.slice(0, -ext.length)}.d.ts`;
              if (fs.existsSync(path.join(REPO_ROOT, dtsRel))) {
                edges.push({
                  consumerWorkspace: wsDir,
                  importerRel: toPosix(path.relative(REPO_ROOT, fileAbs)),
                  targetRel: dtsRel,
                  targetWorkspace: targetWorkspace ?? "scripts",
                });
              }
            }
          }
        }
      }
    }
  }
  return edges;
}

export function extractReferencedAppWorkspaces(source, appWorkspaceDirs) {
  const cleaned = stripJsComments(source);
  const validApps = new Set(appWorkspaceDirs);
  const referenced = new Set();

  // 1. Multi-argument path.join/resolve calls naming a specific app:
  //    e.g. path.join(REPO_ROOT, "apps", "web", "src").
  //    Mask matched `"apps"` tokens so they do not trigger the whole-apps scan check below.
  const masked = cleaned.replace(
    /(\b(?:join|resolve)\s*\([^)]*?)(["'])apps\2(\s*,\s*)(["'])([a-zA-Z0-9_-]+)\4/g,
    (match, prefix, _q1, sep, _q2, appName) => {
      const candidate = `apps/${appName}`;
      if (validApps.has(candidate)) {
        referenced.add(candidate);
        return `${prefix}"__masked_apps__"${sep}"${appName}"`;
      }
      return match;
    },
  );

  // 2. Explicit `apps/<appName>` paths inside strings or template literals:
  //    e.g. "apps/web/src", "apps/extension", `apps/pulse/src/index.css`.
  for (const match of masked.matchAll(/\bapps\/([a-zA-Z0-9_-]+)(?=[/"'`\s),;]|$)/g)) {
    const candidate = `apps/${match[1]}`;
    if (validApps.has(candidate)) {
      referenced.add(candidate);
    }
  }

  // 3. Whole-`apps` root references (e.g. SCAN_ROOTS = ["packages", "apps"] or resolve(REPO_ROOT, "apps")):
  if (/(["'`])apps\/?\1/.test(masked)) {
    for (const appDir of appWorkspaceDirs) {
      referenced.add(appDir);
    }
  }

  return [...referenced].sort();
}

export function discoverPackageCrossAppGuardrailTargets(workspaces, repoRoot = REPO_ROOT) {
  const appWorkspaceDirs = [...workspaces.keys()]
    .filter((wsDir) => wsDir.startsWith("apps/"))
    .sort();
  if (appWorkspaceDirs.length === 0) {
    return [];
  }

  const edges = [];
  for (const wsDir of [...workspaces.keys()].sort()) {
    if (!wsDir.startsWith("packages/")) continue;
    const srcDirAbs = path.join(repoRoot, wsDir, "src");
    if (!fs.existsSync(srcDirAbs)) continue;

    for (const fileAbs of walkFiles(srcDirAbs)) {
      const testFileRel = toPosix(path.relative(repoRoot, fileAbs));
      if (!PACKAGE_GUARDRAIL_TEST_PATTERN.test(testFileRel)) continue;
      const source = fs.readFileSync(fileAbs, "utf8");
      const targetApps = extractReferencedAppWorkspaces(source, appWorkspaceDirs);
      for (const targetApp of targetApps) {
        edges.push({
          packageWorkspace: wsDir,
          testFileRel,
          targetApp,
        });
      }
    }
  }

  return edges;
}

export function verifyPackageCrossAppGuardrails(workflow, workspaces, repoRoot = REPO_ROOT) {
  const errors = [];
  const edges = discoverPackageCrossAppGuardrailTargets(workspaces, repoRoot);

  const grouped = new Map();
  for (const edge of edges) {
    const key = `${edge.packageWorkspace}::${edge.targetApp}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        packageWorkspace: edge.packageWorkspace,
        targetApp: edge.targetApp,
        testFiles: new Set(),
      });
    }
    grouped.get(key).testFiles.add(edge.testFileRel);
  }

  for (const { packageWorkspace, targetApp, testFiles } of grouped.values()) {
    const ciJobName = WORKSPACE_TO_CI_JOB[packageWorkspace];
    const ciJob = ciJobName ? workflow.jobs.get(ciJobName) : null;
    if (!ciJob) continue;

    const targetFlags = classifyPath(`${targetApp}/src/index.ts`, workflow.changes.caseRules);
    const sortedTestFiles = [...testFiles].sort();
    if (targetFlags.length === 0) {
      errors.push(
        `[changes] Cross-app guardrail target '${targetApp}' (referenced by ${sortedTestFiles.join(", ")}) does not match any path filter in the 'changes' job.`,
      );
      continue;
    }

    const matchedFlags = targetFlags.filter((flag) => ciJob.changeFlags.has(flag));
    if (matchedFlags.length === 0) {
      errors.push(
        `[${ciJobName}] Missing CI trigger for cross-app guardrail target '${packageWorkspace}' -> '${targetApp}' (referenced by ${sortedTestFiles.join(", ")}). Add "needs.changes.outputs.${targetFlags[0]} == 'true'" to job '${ciJobName}' in .github/workflows/ci.yml.`,
      );
    }
  }

  return { edges, errors };
}

function tokenizeShellArgs(argString) {
  const tokens = [];
  const tokenRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of argString.matchAll(tokenRe)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

const WASM_PACK_VALUE_FLAGS = new Set([
  "-t",
  "--target",
  "--out-name",
  "-s",
  "--scope",
  "-m",
  "--mode",
  "--profile",
  "--features",
  "--manifest-path",
  "--log-level",
  "--color",
]);

function collectWasmPackOutputWorkspacesFromLines(
  jobLines,
  workspaces,
  matchedWorkspaces,
  repoRoot = REPO_ROOT,
) {
  // Join shell backslash line continuations within the job block.
  const logicalLines = [];
  let buffer = "";
  for (const rawLine of jobLines) {
    const trimmed = rawLine.trim();
    if (!buffer && trimmed.startsWith("#")) continue;
    if (trimmed.endsWith("\\")) {
      buffer += `${trimmed.slice(0, -1)} `;
    } else {
      buffer += trimmed;
      if (buffer.trim()) {
        logicalLines.push(buffer.trim());
      }
      buffer = "";
    }
  }
  if (buffer.trim()) {
    logicalLines.push(buffer.trim());
  }

  for (const line of logicalLines) {
    const commandLine = line.replace(/^run:\s*/, "");
    const segments = commandLine.split(/\s*(?:&&|;)\s*/);
    let currentDir = ".";

    for (const segment of segments) {
      const cdMatch = segment.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
      if (cdMatch) {
        currentDir = path.join(currentDir, cdMatch[1] ?? cdMatch[2] ?? cdMatch[3]);
        continue;
      }

      const wasmPackMatch = segment.match(/\bwasm-pack\s+build\b(.*)$/);
      if (!wasmPackMatch) continue;

      const tokens = tokenizeShellArgs(wasmPackMatch[1]);
      let crateDir = ".";
      let crateDirSet = false;
      let outDir = null;

      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        if (token === "--") break;
        if (token === "--out-dir" || token === "-d") {
          if (i + 1 < tokens.length) {
            outDir = tokens[i + 1];
            i += 1;
          }
        } else if (token.startsWith("--out-dir=")) {
          outDir = token.slice("--out-dir=".length);
        } else if (token.startsWith("-d=")) {
          outDir = token.slice("-d=".length);
        } else if (WASM_PACK_VALUE_FLAGS.has(token)) {
          i += 1;
        } else if (!token.startsWith("-") && !crateDirSet) {
          crateDir = token;
          crateDirSet = true;
        }
      }

      if (!outDir) continue;
      const baseDirAbs = path.resolve(repoRoot, currentDir, crateDir);
      const resolvedOutAbs = path.resolve(baseDirAbs, outDir);
      const relOutDir = toPosix(path.relative(repoRoot, resolvedOutAbs));
      const ownerWorkspace = findOwnerWorkspace(relOutDir, workspaces);
      if (ownerWorkspace) {
        matchedWorkspaces.add(ownerWorkspace);
      }
    }
  }
}

export function discoverWasmPackOutputWorkspaces(workflow, workspaces, repoRoot = REPO_ROOT) {
  const rustBuildJob = workflow.jobs.get("rust-build-artifacts");
  if (!rustBuildJob) return [];

  const matchedWorkspaces = new Set();
  collectWasmPackOutputWorkspacesFromLines(
    rustBuildJob.lines,
    workspaces,
    matchedWorkspaces,
    repoRoot,
  );

  const reusableCall = extractReusableWorkflowCall(rustBuildJob.lines);
  if (reusableCall) {
    const reusablePathAbs = path.resolve(repoRoot, reusableCall.usesPath);
    if (fs.existsSync(reusablePathAbs) && fs.statSync(reusablePathAbs).isFile()) {
      const reusableContent = fs.readFileSync(reusablePathAbs, "utf8");
      const reusableJobs = extractJobBlocks(reusableContent, reusableCall.usesPath);
      for (const reusableJobLines of reusableJobs.values()) {
        collectWasmPackOutputWorkspacesFromLines(
          reusableJobLines,
          workspaces,
          matchedWorkspaces,
          repoRoot,
        );
      }
    }
  }

  return [...matchedWorkspaces].sort();
}

function extractJobBlocks(workflowContent, workflowLabel) {
  const lines = workflowContent.split(/\r?\n/);
  const jobsStart = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  if (jobsStart === -1) {
    throw new Error(`Could not find top-level 'jobs:' section in ${workflowLabel}`);
  }

  const jobBlocks = new Map();
  let currentJob = null;
  let currentLines = [];

  for (let i = jobsStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line) && !line.startsWith("#")) {
      break;
    }
    const jobMatch = line.match(/^ {2}([a-zA-Z0-9_-]+):\s*(?:#.*)?$/);
    if (jobMatch) {
      if (currentJob) {
        jobBlocks.set(currentJob, currentLines);
      }
      currentJob = jobMatch[1];
      currentLines = [];
    } else if (currentJob) {
      currentLines.push(line);
    }
  }
  if (currentJob) {
    jobBlocks.set(currentJob, currentLines);
  }

  return jobBlocks;
}

function parseYamlScalar(rawValue) {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }
  if (trimmed.startsWith('"')) {
    const match = trimmed.match(/^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/);
    if (!match) return null;
    try {
      return JSON.parse(`"${match[1]}"`);
    } catch {
      return match[1];
    }
  }
  if (trimmed.startsWith("'")) {
    const match = trimmed.match(/^'((?:[^']|'')*)'(?:\s+#.*)?$/);
    if (!match) return null;
    return match[1].replace(/''/g, "'");
  }
  const unquoted = trimmed.replace(/\s+#.*$/, "").trim();
  return unquoted || null;
}

function extractRustCacheSharedKeyFromSteps(jobLines) {
  let stepsStart = -1;
  let stepsIndent = -1;
  for (let i = 0; i < jobLines.length; i += 1) {
    const match = jobLines[i].match(/^( +)steps:\s*(?:#.*)?$/);
    if (match) {
      stepsStart = i + 1;
      stepsIndent = match[1].length;
      break;
    }
  }
  if (stepsStart === -1) {
    return { found: false, sharedKey: null };
  }

  const steps = [];
  let stepDashIndent = -1;
  let currentStep = null;

  for (let i = stepsStart; i < jobLines.length; i += 1) {
    const line = jobLines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= stepsIndent) {
      break;
    }

    const dashMatch = line.match(/^( +)-(?:\s+(.*))?$/);
    if (dashMatch && (stepDashIndent === -1 || dashMatch[1].length === stepDashIndent)) {
      stepDashIndent = dashMatch[1].length;
      if (currentStep) {
        steps.push(currentStep);
      }
      currentStep = [];
      const rest = dashMatch[2] ?? "";
      if (rest.trim() && !rest.trim().startsWith("#")) {
        currentStep.push(`${" ".repeat(stepDashIndent + 2)}${rest}`);
      }
    } else if (currentStep) {
      currentStep.push(line);
    }
  }
  if (currentStep) {
    steps.push(currentStep);
  }

  for (const stepLines of steps) {
    if (stepLines.length === 0) continue;
    const stepKeyIndent = Math.min(
      ...stepLines.map((line) => line.length - line.trimStart().length),
    );

    let isRustCacheStep = false;
    let sharedKey = null;

    for (let i = 0; i < stepLines.length; i += 1) {
      const line = stepLines[i];
      const indent = line.length - line.trimStart().length;
      if (indent !== stepKeyIndent) continue;

      const usesMatch = line.trim().match(/^uses:\s*(.+)$/);
      if (usesMatch) {
        const usesVal = parseYamlScalar(usesMatch[1]);
        if (usesVal && /^Swatinem\/rust-cache(?:@.*)?$/i.test(usesVal)) {
          isRustCacheStep = true;
        }
        continue;
      }

      if (/^with:\s*(?:#.*)?$/.test(line.trim())) {
        for (let j = i + 1; j < stepLines.length; j += 1) {
          const withLine = stepLines[j];
          const withIndent = withLine.length - withLine.trimStart().length;
          if (withIndent <= stepKeyIndent) {
            break;
          }
          const keyMatch = withLine.trim().match(/^shared-key:\s*(.*)$/);
          if (keyMatch) {
            const parsed = parseYamlScalar(keyMatch[1]);
            sharedKey = parsed && parsed.length > 0 ? parsed : null;
          }
        }
      }
    }

    if (isRustCacheStep) {
      return { found: true, sharedKey };
    }
  }

  return { found: false, sharedKey: null };
}

export function extractReusableWorkflowCall(jobLines) {
  let usesPath = null;
  const withInputs = new Map();

  for (let i = 0; i < jobLines.length; i += 1) {
    const line = jobLines[i];
    const usesMatch = line.match(/^ {4}uses:\s*(.+)$/);
    if (usesMatch) {
      const parsed = parseYamlScalar(usesMatch[1]);
      if (parsed && parsed.startsWith("./")) {
        usesPath = parsed;
      }
      continue;
    }

    if (/^ {4}with:\s*(?:#.*)?$/.test(line)) {
      for (let j = i + 1; j < jobLines.length; j += 1) {
        const withLine = jobLines[j];
        const trimmed = withLine.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const withIndent = withLine.length - withLine.trimStart().length;
        if (withIndent <= 4) {
          break;
        }
        const inputMatch = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
        if (inputMatch) {
          const parsed = parseYamlScalar(inputMatch[2]);
          withInputs.set(inputMatch[1], parsed && parsed.length > 0 ? parsed : null);
        }
      }
    }
  }

  return usesPath ? { usesPath, withInputs } : null;
}

function extractWorkflowCallInputDefaults(workflowContent) {
  const defaults = new Map();
  const lines = workflowContent.split(/\r?\n/);

  const onStart = lines.findIndex((line) => /^(?:on|"on"|'on'):\s*(?:#.*)?$/.test(line));
  if (onStart === -1) return defaults;

  let workflowCallStart = -1;
  let workflowCallIndent = -1;
  for (let i = onStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    const match = line.match(/^( +)workflow_call:\s*(?:#.*)?$/);
    if (match) {
      workflowCallStart = i + 1;
      workflowCallIndent = match[1].length;
      break;
    }
  }
  if (workflowCallStart === -1) return defaults;

  let inputsStart = -1;
  let inputsIndent = -1;
  for (let i = workflowCallStart; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= workflowCallIndent) break;
    const match = line.match(/^( +)inputs:\s*(?:#.*)?$/);
    if (match) {
      inputsStart = i + 1;
      inputsIndent = match[1].length;
      break;
    }
  }
  if (inputsStart === -1) return defaults;

  let inputKeyIndent = -1;
  let currentInput = null;
  for (let i = inputsStart; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= inputsIndent) break;

    if (inputKeyIndent === -1) {
      inputKeyIndent = indent;
    }
    if (indent === inputKeyIndent) {
      const nameMatch = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(?:#.*)?$/);
      currentInput = nameMatch ? nameMatch[1] : null;
      continue;
    }
    if (currentInput && indent > inputKeyIndent) {
      const defaultMatch = trimmed.match(/^default:\s*(.*)$/);
      if (defaultMatch) {
        const parsed = parseYamlScalar(defaultMatch[1]);
        defaults.set(currentInput, parsed && parsed.length > 0 ? parsed : null);
      }
    }
  }

  return defaults;
}

function extractRustCacheSharedKey(jobLines) {
  const inlineResult = extractRustCacheSharedKeyFromSteps(jobLines);
  if (inlineResult.found) {
    return inlineResult.sharedKey;
  }

  const reusableCall = extractReusableWorkflowCall(jobLines);
  if (!reusableCall) {
    return null;
  }

  const reusablePathAbs = path.resolve(REPO_ROOT, reusableCall.usesPath);
  if (!fs.existsSync(reusablePathAbs)) {
    return null;
  }

  const reusableContent = fs.readFileSync(reusablePathAbs, "utf8");
  const inputDefaults = extractWorkflowCallInputDefaults(reusableContent);
  const reusableJobs = extractJobBlocks(reusableContent, reusableCall.usesPath);

  for (const reusableJobLines of reusableJobs.values()) {
    const result = extractRustCacheSharedKeyFromSteps(reusableJobLines);
    if (!result.found) continue;
    if (!result.sharedKey) return null;

    const inputExprMatch = result.sharedKey.match(/^\$\{\{\s*inputs\.([a-zA-Z0-9_-]+)\s*\}\}$/);
    if (inputExprMatch) {
      const inputName = inputExprMatch[1];
      if (reusableCall.withInputs.has(inputName)) {
        return reusableCall.withInputs.get(inputName);
      }
      return inputDefaults.get(inputName) ?? null;
    }

    return result.sharedKey;
  }

  return null;
}

export function parseCiWorkflow(ciContent) {
  const jobBlocks = extractJobBlocks(ciContent, "CI workflow");

  const jobs = new Map();
  for (const [jobName, block] of jobBlocks.entries()) {
    const needs = [];
    let ifExpr = "";

    for (let i = 0; i < block.length; i += 1) {
      const line = block[i];
      const inlineNeeds = line.match(/^ {4}needs:\s*(.+)$/);
      if (inlineNeeds) {
        const raw = inlineNeeds[1].trim();
        if (raw.startsWith("[") && raw.endsWith("]")) {
          for (const item of raw.slice(1, -1).split(",")) {
            const trimmed = item.trim();
            if (trimmed) needs.push(trimmed);
          }
        } else if (raw) {
          needs.push(raw);
        }
        continue;
      }
      if (/^ {4}needs:\s*$/.test(line)) {
        for (let j = i + 1; j < block.length; j += 1) {
          const itemMatch = block[j].match(/^ {6}-\s*([a-zA-Z0-9_-]+)\s*$/);
          if (!itemMatch) break;
          needs.push(itemMatch[1]);
          i = j;
        }
        continue;
      }

      const ifMatch = line.match(/^ {4}if:\s*(.*)$/);
      if (ifMatch) {
        const rest = ifMatch[1].trim();
        if (rest === ">-" || rest === ">" || rest === "|" || rest === "|-") {
          const parts = [];
          for (let j = i + 1; j < block.length; j += 1) {
            if (/^ {6}/.test(block[j])) {
              parts.push(block[j].trim());
              i = j;
            } else if (block[j].trim() === "") {
              i = j;
            } else {
              break;
            }
          }
          ifExpr = parts.join(" ");
        } else {
          ifExpr = rest;
        }
      }
    }

    const changeFlags = new Set();
    for (const m of ifExpr.matchAll(
      /needs\.changes\.outputs\.([a-zA-Z0-9_]+)\s*==\s*['"]true['"]/g,
    )) {
      changeFlags.add(m[1]);
    }

    jobs.set(jobName, {
      name: jobName,
      needs,
      ifExpr,
      changeFlags,
      lines: block,
    });
  }

  const changesJob = jobs.get("changes");
  if (!changesJob) {
    throw new Error("Could not find 'changes' job in CI workflow");
  }

  const declaredOutputs = [];
  for (let i = 0; i < changesJob.lines.length; i += 1) {
    if (/^ {4}outputs:\s*$/.test(changesJob.lines[i])) {
      for (let j = i + 1; j < changesJob.lines.length; j += 1) {
        const outMatch = changesJob.lines[j].match(/^ {6}([a-zA-Z0-9_]+):\s*(.*)$/);
        if (!outMatch) break;
        if (/steps\.filter\.outputs\./.test(outMatch[2])) {
          declaredOutputs.push(outMatch[1]);
        }
      }
      break;
    }
  }

  const changesText = changesJob.lines.join("\n");

  const initFlags = new Set();
  for (const m of changesText.matchAll(/^\s+([a-zA-Z0-9_]+)=false\s*$/gm)) {
    if (m[1] !== "fallback") initFlags.add(m[1]);
  }

  const fallbackMatch = changesText.match(
    /if \[ "\$\{fallback\}" = "true" \]; then([\s\S]*?)^\s+else\s*$/m,
  );
  const fallbackFlags = new Set();
  if (fallbackMatch) {
    for (const m of fallbackMatch[1].matchAll(/^\s+([a-zA-Z0-9_]+)=true\s*$/gm)) {
      fallbackFlags.add(m[1]);
    }
  }

  const emittedOutputs = new Set();
  for (const m of changesText.matchAll(/echo "([a-zA-Z0-9_]+)=\$\{\1\}"/g)) {
    emittedOutputs.add(m[1]);
  }

  const caseMatch = changesText.match(/case "\$\{path\}" in([\s\S]*?)^\s+esac\s*$/m);
  if (!caseMatch) {
    throw new Error('Could not parse `case "${path}" in ... esac` block in changes job');
  }

  const caseRules = [];
  const caseLines = caseMatch[1].split(/\r?\n/);
  let currentPatterns = null;
  let currentFlags = [];

  for (const rawLine of caseLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed === ";;") {
      if (currentPatterns) {
        caseRules.push({
          patterns: currentPatterns,
          regexes: currentPatterns.map(globToRegExp),
          flags: currentFlags,
        });
      }
      currentPatterns = null;
      currentFlags = [];
      continue;
    }
    if (!currentPatterns && trimmed.endsWith(")")) {
      currentPatterns = trimmed
        .slice(0, -1)
        .split("|")
        .map((p) => p.trim())
        .filter(Boolean);
      continue;
    }
    if (currentPatterns) {
      const assign = trimmed.match(/^([a-zA-Z0-9_]+)=true$/);
      if (assign) {
        currentFlags.push(assign[1]);
      }
    }
  }

  return {
    jobs,
    changes: {
      declaredOutputs,
      initFlags,
      fallbackFlags,
      emittedOutputs,
      caseRules,
    },
  };
}

function extractRustArtifactsCacheKeyExpr(changesJobLines) {
  for (let i = 0; i < changesJobLines.length; i += 1) {
    const line = changesJobLines[i];
    const match = line.match(/^( +)RUST_ARTIFACTS_CACHE_KEY:\s*(.*)$/);
    if (!match) continue;
    const keyIndent = match[1].length;
    const rawValue = match[2].trim();
    if (
      rawValue === ">-" ||
      rawValue === ">" ||
      rawValue === "|" ||
      rawValue === "|-" ||
      rawValue === ""
    ) {
      const parts = [];
      for (let j = i + 1; j < changesJobLines.length; j += 1) {
        const nextLine = changesJobLines[j];
        const nextTrimmed = nextLine.trim();
        if (!nextTrimmed) continue;
        const nextIndent = nextLine.length - nextLine.trimStart().length;
        if (nextIndent <= keyIndent) break;
        parts.push(nextTrimmed);
      }
      return parts.join(" ");
    }

    const scalar = parseYamlScalar(rawValue);
    const parts = [scalar ?? rawValue];
    for (let j = i + 1; j < changesJobLines.length; j += 1) {
      const nextLine = changesJobLines[j];
      const nextTrimmed = nextLine.trim();
      if (!nextTrimmed || nextTrimmed.startsWith("#")) continue;
      const nextIndent = nextLine.length - nextLine.trimStart().length;
      if (nextIndent <= keyIndent) break;
      parts.push(nextTrimmed);
    }
    return parts.join(" ");
  }
  return null;
}

export function verifyRustArtifactsCacheKey(workflow) {
  const errors = [];
  const changesJob = workflow.jobs.get("changes");
  if (!changesJob) {
    errors.push(`[rust-cache-key] Could not find 'changes' job in ${CI_WORKFLOW_REL}.`);
    return errors;
  }

  const cacheKeyExpr = extractRustArtifactsCacheKeyExpr(changesJob.lines);
  if (!cacheKeyExpr) {
    errors.push(
      `[rust-cache-key] Could not find 'RUST_ARTIFACTS_CACHE_KEY' in the 'changes' job (${CI_WORKFLOW_REL}).`,
    );
    return errors;
  }

  const hashedPaths = new Set();
  let foundHashFilesCall = false;
  for (const match of cacheKeyExpr.matchAll(/\bhashFiles\s*\(([^)]*)\)/g)) {
    foundHashFilesCall = true;
    const argsStr = match[1];
    for (const argMatch of argsStr.matchAll(/'((?:[^']|'')*)'|"((?:[^"\\]|\\.)*)"/g)) {
      const value = argMatch[1] !== undefined ? argMatch[1].replace(/''/g, "'") : argMatch[2];
      if (value) {
        hashedPaths.add(value);
      }
    }
  }

  if (!foundHashFilesCall) {
    errors.push(
      `[rust-cache-key] 'RUST_ARTIFACTS_CACHE_KEY' in 'changes' (${CI_WORKFLOW_REL}) must include a hashFiles(...) expression.`,
    );
    return errors;
  }

  for (const requiredPath of REQUIRED_RUST_ARTIFACTS_CACHE_KEY_HASH_PATHS) {
    if (!hashedPaths.has(requiredPath)) {
      errors.push(
        `[rust-cache-key] RUST_ARTIFACTS_CACHE_KEY in 'changes' (${CI_WORKFLOW_REL}) must include '${requiredPath}' in hashFiles(...).`,
      );
    }
  }

  return errors;
}

export function classifyPath(relPath, caseRules) {
  for (const rule of caseRules) {
    if (rule.regexes.some((re) => re.test(relPath))) {
      return [...rule.flags];
    }
  }
  return [];
}

function verifyDocsParity(
  workflow,
  lefthookContent,
  { ciJobName, hookName, label, errorTag, paths },
) {
  const errors = [];
  const ciJob = workflow.jobs.get(ciJobName);
  if (!ciJob) {
    errors.push(`[${errorTag}] Job '${ciJobName}' does not exist in .github/workflows/ci.yml.`);
  } else {
    for (const parityPath of paths) {
      const probePath = toSamplePath(parityPath);
      const flags = classifyPath(probePath, workflow.changes.caseRules);
      if (flags.length === 0) {
        errors.push(
          `[changes] ${label} path '${parityPath}' does not match any path filter in .github/workflows/ci.yml.`,
        );
      } else if (!flags.some((flag) => ciJob.changeFlags.has(flag))) {
        errors.push(
          `[${errorTag}] Parity-checked path '${parityPath}' matches '${flags.join(", ")}' in .github/workflows/ci.yml, which does not trigger job '${ciJobName}'.`,
        );
      }
    }
  }

  const lefthookGlobs = parseLefthookCommandGlobs(lefthookContent, hookName);
  if (!lefthookGlobs || lefthookGlobs.length === 0) {
    errors.push(
      `[lefthook.yml] Pre-commit hook '${hookName}' is missing or has an empty 'glob' list.`,
    );
  } else {
    const lefthookRegexes = lefthookGlobs.map(lefthookGlobToRegExp);
    for (const parityPath of paths) {
      const probePath = toSamplePath(parityPath);
      if (!lefthookRegexes.some((re) => re.test(probePath))) {
        errors.push(
          `[lefthook.yml] Pre-commit hook '${hookName}' glob does not cover parity-checked path '${parityPath}'.`,
        );
      }
    }
  }

  return errors;
}

export function verifyUxDocsParity(workflow, lefthookContent, paths = UX_DOCS_PARITY_PATHS) {
  return verifyDocsParity(workflow, lefthookContent, {
    ciJobName: "wallet-ui",
    hookName: "ux-docs-parity",
    label: "UX docs parity",
    errorTag: "ux-docs-parity",
    paths,
  });
}

export function verifyLefthookCiPathFilters(
  lefthookContent,
  workspaces,
  requiredActionPaths = [".github/actions/example/action.yml"],
) {
  const errors = [];
  const lefthookCiPathFilterGlobs = parseLefthookCommandGlobs(lefthookContent, "ci-path-filters");
  if (!lefthookCiPathFilterGlobs || lefthookCiPathFilterGlobs.length === 0) {
    errors.push(
      "[lefthook.yml] Pre-commit hook 'ci-path-filters' is missing or has an empty 'glob' list.",
    );
    return errors;
  }

  const lefthookCiFilterRegexes = lefthookCiPathFilterGlobs.map(lefthookGlobToRegExp);
  const appWorkspaceDirs = [...workspaces.keys()].filter((wsDir) => wsDir.startsWith("apps/"));
  const probeAppDirs = appWorkspaceDirs.length > 0 ? appWorkspaceDirs : ["apps/example"];
  const packageWorkspaceDirs = [...workspaces.keys()].filter((wsDir) =>
    wsDir.startsWith("packages/"),
  );
  const probePackageDirs =
    packageWorkspaceDirs.length > 0 ? packageWorkspaceDirs : ["packages/example"];
  const requiredCiPathFilterPaths = [
    CI_WORKFLOW_REL,
    RELEASE_WORKFLOW_REL,
    RELEASE_GOVERNANCE_CONFIG_REL,
    RELEASE_GOVERNANCE_CHECK_WORKFLOW_REL,
    REUSABLE_RUST_BUILD_WORKFLOW_REL,
    LEFTHOOK_REL,
    PARITY_SCRIPT_REL,
    API_DOCS_PARITY_SCRIPT_REL,
    SECURITY_DOCS_PARITY_SCRIPT_REL,
    ...CONTRIBUTOR_DOC_PATHS,
    ...UX_DOCS_PARITY_REFERENCE_DOC_PATHS,
    ...[...workspaces.keys()].map((wsDir) => `${wsDir}/package.json`),
    ...requiredActionPaths,
  ];
  for (const wsDir of probeAppDirs) {
    for (const subDir of ["scripts", "tests"]) {
      for (const ext of SCRIPT_EXTENSIONS) {
        requiredCiPathFilterPaths.push(`${wsDir}/${subDir}/sample${ext}`);
        requiredCiPathFilterPaths.push(`${wsDir}/${subDir}/nested/sample${ext}`);
      }
    }
  }
  for (const pkgDir of probePackageDirs) {
    for (const ext of [".ts", ".tsx"]) {
      requiredCiPathFilterPaths.push(`${pkgDir}/src/__tests__/sample${ext}`);
      requiredCiPathFilterPaths.push(`${pkgDir}/src/nested/__tests__/sample${ext}`);
    }
  }

  for (const requiredPath of requiredCiPathFilterPaths) {
    if (!lefthookCiFilterRegexes.some((re) => re.test(requiredPath))) {
      errors.push(
        `[lefthook.yml] Pre-commit hook 'ci-path-filters' glob does not cover '${requiredPath}'.`,
      );
    }
  }

  return errors;
}

function stripFencedCodeBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

export function extractBacktickTokens(markdown) {
  const prose = stripFencedCodeBlocks(markdown);
  const tokens = new Set();
  for (const match of prose.matchAll(/(?<!`)`([^`\r\n]+)`(?!`)/g)) {
    const token = match[1].trim();
    if (token) {
      tokens.add(token);
    }
  }
  return tokens;
}

export function getConditionalCiJobs(workflow) {
  return [...workflow.jobs.values()]
    .filter(
      (job) => job.name !== "changes" && job.needs.includes("changes") && job.changeFlags.size > 0,
    )
    .map((job) => job.name)
    .sort();
}

export function getWatchedApiDocsParityMarkdownPaths(apiDocsParityPaths = API_DOCS_PARITY_PATHS) {
  return [...new Set(apiDocsParityPaths.filter((relPath) => /\.(md|mdx)$/i.test(relPath)))].sort();
}

export function getWatchedApiDocsParityNonMintlifyMarkdownPaths(
  apiDocsParityPaths = API_DOCS_PARITY_PATHS,
) {
  return getWatchedApiDocsParityMarkdownPaths(apiDocsParityPaths).filter(
    (relPath) => !relPath.startsWith("mintlify/"),
  );
}

const NEXT_HOOK_CLAUSE_BOUNDARY_RE =
  /`(?:node scripts\/verify-security-docs-parity\.mjs|security-docs-parity|ux-docs-parity|ci-path-filters|workflow-lint|scripts-test|scripts-lint|frontend-fmt|rust-fmt)`/;

const NEXT_CI_PATH_FILTERS_CLAUSE_BOUNDARY_RE =
  /`(?:node scripts\/verify-api-docs-parity\.mjs|api-docs-parity|node scripts\/verify-security-docs-parity\.mjs|security-docs-parity|ux-docs-parity|workflow-lint|scripts-test|scripts-lint|frontend-fmt|rust-fmt)`/;

const REQUIRED_CI_PATH_FILTER_DOC_PATHS = Object.freeze([
  RELEASE_GOVERNANCE_CONFIG_REL,
  RELEASE_GOVERNANCE_CHECK_WORKFLOW_REL,
]);

function extractBalancedParenthesizedSegment(text, openParenIndex) {
  let depth = 0;
  for (let i = openParenIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(openParenIndex, i + 1);
      }
    }
  }
  return null;
}

export function extractApiDocsParityClause(markdown) {
  const prose = stripFencedCodeBlocks(markdown);

  // Form B (CONTRIBUTING.md): `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on ...)
  const parenthesizedMatch = prose.match(
    /`api-docs-parity`\s*\(\s*`node scripts\/verify-api-docs-parity\.mjs`/,
  );
  if (parenthesizedMatch && parenthesizedMatch.index !== undefined) {
    const openParenIndex = prose.indexOf("(", parenthesizedMatch.index);
    const segment = extractBalancedParenthesizedSegment(prose, openParenIndex);
    if (segment) {
      return prose.slice(parenthesizedMatch.index, openParenIndex + segment.length);
    }
  }

  // Form A (AGENTS.md): `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged ...
  const commandFirstMatch = prose.match(
    /`node scripts\/verify-api-docs-parity\.mjs`\s*\(\s*`api-docs-parity`\s*\)/,
  );
  if (commandFirstMatch && commandFirstMatch.index !== undefined) {
    const start = commandFirstMatch.index;
    const afterHeader = start + commandFirstMatch[0].length;
    const remainder = prose.slice(afterHeader);
    const newlineIdx = remainder.indexOf("\n");
    const nextHookMatch = remainder.match(NEXT_HOOK_CLAUSE_BOUNDARY_RE);
    let endOffset = remainder.length;
    if (newlineIdx !== -1 && newlineIdx < endOffset) {
      endOffset = newlineIdx;
    }
    if (nextHookMatch && nextHookMatch.index !== undefined && nextHookMatch.index < endOffset) {
      endOffset = nextHookMatch.index;
    }
    return prose.slice(start, afterHeader + endOffset);
  }

  return null;
}

export function extractAgentsCiMatrixApiDocsParityCells(markdown) {
  const prose = stripFencedCodeBlocks(markdown);
  const cells = [];

  for (const line of prose.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const rawCells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    if (rawCells.length < 2) continue;
    const firstCell = rawCells[0];
    if (extractBacktickTokens(firstCell).has("api_docs_parity")) {
      cells.push(firstCell);
    }
  }

  return cells;
}

export function extractAgentsCiMatrixRootExclusionsClause(markdown) {
  const prose = stripFencedCodeBlocks(markdown);

  for (const line of prose.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const rawCells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    if (rawCells.length < 2) continue;
    const firstCell = rawCells[0];
    const match = firstCell.match(/\broot\s+Markdown\s+except\b/i);
    if (match && match.index !== undefined) {
      return firstCell.slice(match.index);
    }
  }

  return null;
}

export function extractSecurityTestingApiDocsParityClause(markdown) {
  const prose = stripFencedCodeBlocks(markdown);
  const match = prose.match(/`api_docs_parity`\s*\(/);
  if (!match || match.index === undefined) {
    return null;
  }
  const openParenIndex = prose.indexOf("(", match.index);
  const segment = extractBalancedParenthesizedSegment(prose, openParenIndex);
  if (!segment) {
    return null;
  }
  return prose.slice(match.index, openParenIndex + segment.length);
}

export function extractCiPathFiltersClause(markdown) {
  const prose = stripFencedCodeBlocks(markdown);

  // Form B (CONTRIBUTING.md): `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on ...)
  const parenthesizedMatch = prose.match(
    /`ci-path-filters`\s*\(\s*`node scripts\/verify-ci-path-filters\.mjs`/,
  );
  if (parenthesizedMatch && parenthesizedMatch.index !== undefined) {
    const openParenIndex = prose.indexOf("(", parenthesizedMatch.index);
    const segment = extractBalancedParenthesizedSegment(prose, openParenIndex);
    if (segment) {
      return prose.slice(parenthesizedMatch.index, openParenIndex + segment.length);
    }
  }

  // Form A (AGENTS.md): `node scripts/verify-ci-path-filters.mjs` (`ci-path-filters`) for staged ...
  const commandFirstMatch = prose.match(
    /`node scripts\/verify-ci-path-filters\.mjs`\s*\(\s*`ci-path-filters`\s*\)/,
  );
  if (commandFirstMatch && commandFirstMatch.index !== undefined) {
    const start = commandFirstMatch.index;
    const afterHeader = start + commandFirstMatch[0].length;
    const remainder = prose.slice(afterHeader);
    const newlineIdx = remainder.indexOf("\n");
    const nextHookMatch = remainder.match(NEXT_CI_PATH_FILTERS_CLAUSE_BOUNDARY_RE);
    let endOffset = remainder.length;
    if (newlineIdx !== -1 && newlineIdx < endOffset) {
      endOffset = newlineIdx;
    }
    if (nextHookMatch && nextHookMatch.index !== undefined && nextHookMatch.index < endOffset) {
      endOffset = nextHookMatch.index;
    }
    return prose.slice(start, afterHeader + endOffset);
  }

  return null;
}

export function verifyContributorDocsParity({
  workflow,
  workspaces,
  repoRoot = REPO_ROOT,
  docPaths = CONTRIBUTOR_DOC_PATHS,
  apiDocsParityPaths = API_DOCS_PARITY_PATHS,
  uxDocsParityReferenceDocPaths = UX_DOCS_PARITY_REFERENCE_DOC_PATHS,
  requiredCiPathFilterDocPaths = REQUIRED_CI_PATH_FILTER_DOC_PATHS,
}) {
  const errors = [];
  const packageDirs = [...workspaces.keys()]
    .filter((wsDir) => wsDir.startsWith("packages/"))
    .sort();
  const conditionalJobs = getConditionalCiJobs(workflow);
  const watchedApiDocsMarkdownPaths = getWatchedApiDocsParityMarkdownPaths(apiDocsParityPaths);
  const nonMintlifyWatchedApiDocsMarkdownPaths =
    getWatchedApiDocsParityNonMintlifyMarkdownPaths(apiDocsParityPaths);
  const watchedRootMarkdownPaths = nonMintlifyWatchedApiDocsMarkdownPaths.filter(
    (relPath) => !relPath.includes("/"),
  );

  for (const docRelPath of docPaths) {
    const docAbsPath = path.join(repoRoot, docRelPath);
    if (!fs.existsSync(docAbsPath)) {
      errors.push(`[contributor-docs] Required contributor guide '${docRelPath}' does not exist.`);
      continue;
    }

    const content = fs.readFileSync(docAbsPath, "utf8");
    const tokens = extractBacktickTokens(content);

    for (const pkgDir of packageDirs) {
      if (!tokens.has(pkgDir)) {
        errors.push(
          `[contributor-docs] '${docRelPath}' does not document workspace package \`${pkgDir}\`. Add \`${pkgDir}\` to '${docRelPath}'.`,
        );
      }
    }

    for (const jobName of conditionalJobs) {
      if (!tokens.has(jobName)) {
        errors.push(
          `[contributor-docs] '${docRelPath}' does not document conditional CI job \`${jobName}\`. Add \`${jobName}\` to '${docRelPath}'.`,
        );
      }
    }

    const apiDocsParityClause = extractApiDocsParityClause(content);
    if (!apiDocsParityClause) {
      errors.push(
        `[contributor-docs] '${docRelPath}' is missing an \`api-docs-parity\` hook clause referencing \`node scripts/verify-api-docs-parity.mjs\`. Document the \`api-docs-parity\` pre-commit hook and its watched docs in '${docRelPath}'.`,
      );
    } else {
      const apiDocsClauseTokens = extractBacktickTokens(apiDocsParityClause);
      for (const apiDocRelPath of watchedApiDocsMarkdownPaths) {
        if (!apiDocsClauseTokens.has(apiDocRelPath)) {
          errors.push(
            `[contributor-docs] '${docRelPath}' does not document api-docs-parity watched doc \`${apiDocRelPath}\` in its \`api-docs-parity\` hook clause. Add \`${apiDocRelPath}\` to the \`api-docs-parity\` clause in '${docRelPath}'.`,
          );
        }
      }
    }

    if (docRelPath === "AGENTS.md" && nonMintlifyWatchedApiDocsMarkdownPaths.length > 0) {
      const matrixApiDocsCells = extractAgentsCiMatrixApiDocsParityCells(content);
      if (matrixApiDocsCells.length === 0) {
        errors.push(
          `[contributor-docs] '${docRelPath}' is missing Path-Scoped CI Job Matrix rows for \`api_docs_parity\`. Document the \`api_docs_parity\` path-filter matrix rows in '${docRelPath}'.`,
        );
      } else {
        const matrixApiDocsTokens = new Set();
        for (const cell of matrixApiDocsCells) {
          for (const token of extractBacktickTokens(cell)) {
            matrixApiDocsTokens.add(token);
          }
        }
        for (const apiDocRelPath of nonMintlifyWatchedApiDocsMarkdownPaths) {
          if (!matrixApiDocsTokens.has(apiDocRelPath)) {
            errors.push(
              `[contributor-docs] '${docRelPath}' does not document api-docs-parity watched doc \`${apiDocRelPath}\` in its Path-Scoped CI Job Matrix \`api_docs_parity\` rows. Add \`${apiDocRelPath}\` to an \`api_docs_parity\` matrix row in '${docRelPath}'.`,
            );
          }
        }
      }

      if (watchedRootMarkdownPaths.length > 0) {
        const rootExclusionsClause = extractAgentsCiMatrixRootExclusionsClause(content);
        if (!rootExclusionsClause) {
          errors.push(
            `[contributor-docs] '${docRelPath}' is missing the catch-all \`root Markdown except\` exclusion clause in its Path-Scoped CI Job Matrix. Document watched root Markdown exclusions in '${docRelPath}'.`,
          );
        } else {
          const rootExclusionTokens = extractBacktickTokens(rootExclusionsClause);
          for (const rootDocRelPath of watchedRootMarkdownPaths) {
            if (!rootExclusionTokens.has(rootDocRelPath)) {
              errors.push(
                `[contributor-docs] '${docRelPath}' does not exclude watched root Markdown doc \`${rootDocRelPath}\` in its Path-Scoped CI Job Matrix catch-all row (\`root Markdown except ...\`). Add \`${rootDocRelPath}\` to the catch-all exclusion list in '${docRelPath}'.`,
              );
            }
          }
        }
      }
    }

    const ciPathFiltersClause = extractCiPathFiltersClause(content);
    if (!ciPathFiltersClause) {
      errors.push(
        `[contributor-docs] '${docRelPath}' is missing a \`ci-path-filters\` hook clause referencing \`node scripts/verify-ci-path-filters.mjs\`. Document the \`ci-path-filters\` pre-commit hook and its watched governance paths in '${docRelPath}'.`,
      );
    } else {
      const ciPathFiltersClauseTokens = extractBacktickTokens(ciPathFiltersClause);
      for (const requiredRelPath of requiredCiPathFilterDocPaths) {
        if (!ciPathFiltersClauseTokens.has(requiredRelPath)) {
          errors.push(
            `[contributor-docs] '${docRelPath}' does not document \`${requiredRelPath}\` in its \`ci-path-filters\` hook clause. Add \`${requiredRelPath}\` to the \`ci-path-filters\` clause in '${docRelPath}'.`,
          );
        }
      }
    }
  }

  for (const refDocRelPath of uxDocsParityReferenceDocPaths) {
    const refDocAbsPath = path.join(repoRoot, refDocRelPath);
    if (!fs.existsSync(refDocAbsPath)) {
      errors.push(
        `[contributor-docs] Required ux-docs-parity reference doc '${refDocRelPath}' does not exist.`,
      );
      continue;
    }

    const content = fs.readFileSync(refDocAbsPath, "utf8");
    const tokens = extractBacktickTokens(content);
    const hasUxDocsParityReference = [...tokens].some((token) => token.includes("ux-docs-parity"));
    if (!hasUxDocsParityReference) {
      errors.push(
        `[contributor-docs] '${refDocRelPath}' does not document \`ux-docs-parity\`. Add \`ux-docs-parity\` to '${refDocRelPath}'.`,
      );
    }

    if (
      refDocRelPath === "docs/security-and-testing.md" &&
      nonMintlifyWatchedApiDocsMarkdownPaths.length > 0
    ) {
      const securityTestingApiDocsClause = extractSecurityTestingApiDocsParityClause(content);
      if (!securityTestingApiDocsClause) {
        errors.push(
          `[contributor-docs] '${refDocRelPath}' is missing an \`api_docs_parity\` path list clause. Document the \`api_docs_parity\` watched paths in '${refDocRelPath}'.`,
        );
      } else {
        const clauseTokens = extractBacktickTokens(securityTestingApiDocsClause);
        for (const apiDocRelPath of nonMintlifyWatchedApiDocsMarkdownPaths) {
          if (!clauseTokens.has(apiDocRelPath)) {
            errors.push(
              `[contributor-docs] '${refDocRelPath}' does not document api-docs-parity watched doc \`${apiDocRelPath}\` in its \`api_docs_parity\` path list. Add \`${apiDocRelPath}\` to the \`api_docs_parity\` clause in '${refDocRelPath}'.`,
            );
          }
        }
      }
    }
  }

  return errors;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractBranchRulesetClauses(markdown, branchRulesetName = "Protect main branch") {
  const prose = stripFencedCodeBlocks(markdown);
  const escapedName = escapeRegExp(branchRulesetName);
  const clausePattern = new RegExp(
    `\\b${escapedName}\\b|\\bProtect main branch\\b|\\bbranchRuleset\\b|\`?main\`?\\s+branch\\s+(?:GitHub\\s+)?ruleset\\b`,
    "i",
  );
  const clauses = [];
  for (const line of prose.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const sentence of trimmed.split(/(?<!e\.g|i\.e)(?<=[.!?])\s+/)) {
      const candidate = sentence.trim();
      if (candidate && clausePattern.test(candidate)) {
        clauses.push(candidate);
      }
    }
  }
  return clauses;
}

const MERGE_QUEUE_MENTION_RE = /\bmerge[\s_-]+queue\b/i;

export function verifyReleaseGovernanceDocsParity({
  repoRoot = REPO_ROOT,
  governanceConfigRel = RELEASE_GOVERNANCE_CONFIG_REL,
  governanceCheckWorkflowRel = RELEASE_GOVERNANCE_CHECK_WORKFLOW_REL,
  docPaths = RELEASE_GOVERNANCE_DOC_PATHS,
} = {}) {
  const errors = [];
  const configAbsPath = path.join(repoRoot, governanceConfigRel);
  if (!fs.existsSync(configAbsPath)) {
    errors.push(
      `[release-governance-docs] Required release governance config '${governanceConfigRel}' does not exist.`,
    );
    return errors;
  }

  let governanceConfig;
  try {
    governanceConfig = JSON.parse(fs.readFileSync(configAbsPath, "utf8"));
  } catch (err) {
    errors.push(
      `[release-governance-docs] Failed to parse '${governanceConfigRel}': ${err instanceof Error ? err.message : String(err)}`,
    );
    return errors;
  }

  const branchRuleset = governanceConfig?.branchRuleset;
  if (!branchRuleset || !Array.isArray(branchRuleset.rules)) {
    errors.push(
      `[release-governance-docs] '${governanceConfigRel}' is missing a 'branchRuleset.rules' array.`,
    );
    return errors;
  }

  const branchRulesetName =
    typeof branchRuleset.name === "string" && branchRuleset.name.trim()
      ? branchRuleset.name.trim()
      : "Protect main branch";
  const hasMergeQueueRule = branchRuleset.rules.some(
    (rule) =>
      rule === "merge_queue" ||
      (rule !== null && typeof rule === "object" && rule.type === "merge_queue"),
  );
  const hasGovernanceCheckWorkflow = fs.existsSync(path.join(repoRoot, governanceCheckWorkflowRel));
  const requiresNoAdminBypassDoc = governanceConfig?.environment?.canAdminsBypass === false;

  for (const docRelPath of docPaths) {
    const docAbsPath = path.join(repoRoot, docRelPath);
    if (!fs.existsSync(docAbsPath)) {
      errors.push(
        `[release-governance-docs] Required release governance doc '${docRelPath}' does not exist.`,
      );
      continue;
    }

    const content = fs.readFileSync(docAbsPath, "utf8");
    const tokens = extractBacktickTokens(content);
    const clauses = extractBranchRulesetClauses(content, branchRulesetName);
    const mergeQueueClauses = clauses.filter((clause) => MERGE_QUEUE_MENTION_RE.test(clause));

    if (!hasMergeQueueRule && mergeQueueClauses.length > 0) {
      errors.push(
        `[release-governance-docs] '${docRelPath}' claims Merge Queue in a '${branchRulesetName}' / \`branchRuleset\` clause, but 'merge_queue' is not configured in '${governanceConfigRel}' (branchRuleset.rules). Remove the stale Merge Queue claim from '${docRelPath}'.`,
      );
    } else if (hasMergeQueueRule && mergeQueueClauses.length === 0) {
      errors.push(
        `[release-governance-docs] '${docRelPath}' does not document Merge Queue in its '${branchRulesetName}' / \`branchRuleset\` clause, but 'merge_queue' is configured in '${governanceConfigRel}' (branchRuleset.rules). Document Merge Queue in '${docRelPath}'.`,
      );
    }

    if (hasGovernanceCheckWorkflow && !tokens.has(governanceCheckWorkflowRel)) {
      errors.push(
        `[release-governance-docs] '${docRelPath}' does not reference \`${governanceCheckWorkflowRel}\`. Document \`${governanceCheckWorkflowRel}\` in '${docRelPath}'.`,
      );
    }

    if (requiresNoAdminBypassDoc) {
      const hasCanAdminsBypassDoc = [...tokens].some(
        (token) =>
          /\bcanAdminsBypass\b/.test(token) && !/\bcanAdminsBypass\s*[:=]\s*true\b/i.test(token),
      );
      if (!hasCanAdminsBypassDoc) {
        errors.push(
          `[release-governance-docs] '${docRelPath}' does not document \`canAdminsBypass: false\` while '${governanceConfigRel}' sets 'environment.canAdminsBypass' to false. Document \`canAdminsBypass: false\` in '${docRelPath}'.`,
        );
      }
    }
  }

  return errors;
}

export function extractJobEnvironmentName(jobLines) {
  for (let i = 0; i < jobLines.length; i += 1) {
    const line = jobLines[i];
    const envMatch = line.match(/^ {4}environment:\s*(.*)$/);
    if (!envMatch) continue;

    const rawValue = envMatch[1].trim();
    if (rawValue.startsWith("{")) {
      const inlineNameMatch = rawValue.match(/(?:^|[{,\s])name\s*:\s*("[^"]*"|'[^']*'|[^,}\s#]+)/);
      return inlineNameMatch ? parseYamlScalar(inlineNameMatch[1]) : null;
    }

    const scalar = parseYamlScalar(rawValue);
    if (scalar) {
      return scalar;
    }

    for (let j = i + 1; j < jobLines.length; j += 1) {
      const subLine = jobLines[j];
      const trimmed = subLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = subLine.length - subLine.trimStart().length;
      if (indent <= 4) break;
      const nameMatch = subLine.match(/^ {6,}name:\s*(.*)$/);
      if (nameMatch) {
        return parseYamlScalar(nameMatch[1]);
      }
    }
    return null;
  }
  return null;
}

export function verifyReleaseEdgeSecretsScoping(
  releaseWorkflowContent,
  { requiredEnvironment = RELEASE_ENVIRONMENT_NAME, workflowLabel = RELEASE_WORKFLOW_REL } = {},
) {
  const errors = [];
  const jobBlocks = extractJobBlocks(releaseWorkflowContent, workflowLabel);
  const joinedNames = EDGE_PUBLISH_SECRET_NAMES.join("|");
  const secretPattern = new RegExp(
    `\\bsecrets(?:\\.(${joinedNames})\\b|\\[['"](${joinedNames})['"]\\])`,
    "g",
  );

  for (const [jobName, jobLines] of jobBlocks) {
    const jobEnvironment = extractJobEnvironmentName(jobLines);
    const referencedSecrets = new Set();

    for (const line of jobLines) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("#") && !trimmed.includes("${{")) {
        continue;
      }
      secretPattern.lastIndex = 0;
      let match;
      while ((match = secretPattern.exec(line)) !== null) {
        const secretName = match[1] ?? match[2];
        if (secretName) {
          referencedSecrets.add(secretName);
        }
      }
    }

    if (referencedSecrets.size > 0 && jobEnvironment !== requiredEnvironment) {
      const secretList = [...referencedSecrets].map((name) => `secrets.${name}`).join(", ");
      const envDescription = jobEnvironment ? `'${jobEnvironment}'` : "none";
      errors.push(
        `[release-secrets] Job '${jobName}' in ${workflowLabel} references ${secretList} without 'environment: ${requiredEnvironment}' (found: ${envDescription}). Scope Microsoft Edge Add-ons publish secrets exclusively to jobs protected by 'environment: ${requiredEnvironment}'.`,
      );
    }
  }

  return errors;
}

function verify() {
  const { ciFile, releaseFile, lefthookFile } = parseArgs(process.argv.slice(2));
  const ciContent = fs.readFileSync(ciFile, "utf8");
  const releaseContent = fs.readFileSync(releaseFile, "utf8");
  const lefthookContent = fs.readFileSync(lefthookFile, "utf8");
  const workflow = parseCiWorkflow(ciContent);
  const releaseJobBlocks = extractJobBlocks(releaseContent, "release workflow");
  const workspaces = discoverWorkspaces();
  const scriptImports = discoverCrossWorkspaceScriptImports(workspaces);
  const errors = [];

  // 1. Verify internal consistency of `changes` job outputs and fallback branch.
  for (const output of workflow.changes.declaredOutputs) {
    if (!workflow.changes.initFlags.has(output)) {
      errors.push(
        `[changes] Output '${output}' is declared in changes.outputs but not initialized with '${output}=false'.`,
      );
    }
    if (!workflow.changes.fallbackFlags.has(output)) {
      errors.push(
        `[changes] Output '${output}' is missing '${output}=true' in the fallback=true fail-open branch.`,
      );
    }
    if (!workflow.changes.emittedOutputs.has(output)) {
      errors.push(
        `[changes] Output '${output}' is not emitted to GITHUB_OUTPUT via 'echo "${output}=\${${output}}"'.`,
      );
    }
  }

  // 2. Verify CI workflow, local composite actions, and parity script itself trigger `ci_config`.
  for (const requiredCiPath of [CI_WORKFLOW_REL, PARITY_SCRIPT_REL]) {
    const flags = classifyPath(requiredCiPath, workflow.changes.caseRules);
    if (!flags.includes("ci_config")) {
      errors.push(
        `[changes] Path '${requiredCiPath}' must match 'ci_config=true' in .github/workflows/ci.yml (matched: ${flags.join(", ") || "none"}).`,
      );
    }
  }

  const actionFiles = walkFiles(path.join(REPO_ROOT, ".github", "actions")).map((fileAbs) =>
    toPosix(path.relative(REPO_ROOT, fileAbs)),
  );
  const requiredActionPaths =
    actionFiles.length > 0 ? actionFiles : [".github/actions/example/action.yml"];
  for (const actionPath of requiredActionPaths) {
    const flags = classifyPath(actionPath, workflow.changes.caseRules);
    if (!flags.includes("ci_config") || !flags.includes("workflow_files")) {
      errors.push(
        `[changes] Path '${actionPath}' must match both 'ci_config=true' and 'workflow_files=true' in .github/workflows/ci.yml (matched: ${flags.join(", ") || "none"}).`,
      );
    }
  }

  // 3. Verify every conditional job triggers on `ci_config` and has consistent upstream `needs`.
  for (const job of workflow.jobs.values()) {
    if (job.name === "changes" || !job.needs.includes("changes") || job.changeFlags.size === 0) {
      continue;
    }
    if (!job.changeFlags.has("ci_config")) {
      errors.push(
        `[${job.name}] Conditional job is missing "needs.changes.outputs.ci_config == 'true'" in its 'if' condition.`,
      );
    }
    for (const upstreamName of job.needs) {
      if (upstreamName === "changes") continue;
      const upstream = workflow.jobs.get(upstreamName);
      if (!upstream || upstream.changeFlags.size === 0) continue;
      for (const flag of job.changeFlags) {
        if (!upstream.changeFlags.has(flag)) {
          errors.push(
            `[${upstreamName}] Upstream dependency of '${job.name}' is missing "needs.changes.outputs.${flag} == 'true'" in its 'if' condition; otherwise '${job.name}' will be skipped when only '${flag}' is true.`,
          );
        }
      }
    }
  }

  // 4. Verify every workspace is mapped to a CI job and self-triggers.
  for (const ws of workspaces.values()) {
    const ciJobName = WORKSPACE_TO_CI_JOB[ws.dir];
    if (!ciJobName) {
      errors.push(
        `[workspace] Workspace '${ws.dir}' (${ws.name}) is not mapped to a CI job in scripts/verify-ci-path-filters.mjs.`,
      );
      continue;
    }
    const ciJob = workflow.jobs.get(ciJobName);
    if (!ciJob) {
      errors.push(`[workspace] Mapped CI job '${ciJobName}' for '${ws.dir}' does not exist in CI.`);
      continue;
    }
    const selfFlags = classifyPath(`${ws.dir}/package.json`, workflow.changes.caseRules);
    if (selfFlags.length === 0) {
      errors.push(
        `[changes] Workspace '${ws.dir}' does not match any path filter in the 'changes' job.`,
      );
    } else if (!selfFlags.some((flag) => ciJob.changeFlags.has(flag))) {
      errors.push(
        `[${ciJobName}] Job does not trigger on edits to '${ws.dir}/**'. Add "needs.changes.outputs.${selfFlags[0]} == 'true'" to '${ciJobName}' in .github/workflows/ci.yml.`,
      );
    }
  }

  // 5. Verify workspace:* dependency parity (direct and transitive).
  for (const ws of workspaces.values()) {
    const consumerJobName = WORKSPACE_TO_CI_JOB[ws.dir];
    const consumerJob = consumerJobName ? workflow.jobs.get(consumerJobName) : null;
    if (!consumerJob) continue;

    for (const depDir of ws.workspaceDeps) {
      const depFlags = classifyPath(`${depDir}/src/index.ts`, workflow.changes.caseRules);
      if (depFlags.length === 0) {
        errors.push(
          `[changes] Dependency workspace '${depDir}' (required by '${ws.dir}') does not match any path filter in the 'changes' job.`,
        );
        continue;
      }
      const matchedFlags = depFlags.filter((flag) => consumerJob.changeFlags.has(flag));
      if (matchedFlags.length === 0) {
        errors.push(
          `[${consumerJobName}] Missing CI trigger for workspace dependency '${ws.dir}' -> '${depDir}'. Add "needs.changes.outputs.${depFlags[0]} == 'true'" to job '${consumerJobName}' in .github/workflows/ci.yml.`,
        );
      }
    }
  }

  // 6. Verify cross-workspace script import parity in apps/*/scripts/** and apps/*/tests/**.
  for (const edge of scriptImports) {
    const consumerJobName = WORKSPACE_TO_CI_JOB[edge.consumerWorkspace];
    const consumerJob = consumerJobName ? workflow.jobs.get(consumerJobName) : null;
    if (!consumerJob) continue;

    const targetFlags = classifyPath(edge.targetRel, workflow.changes.caseRules);
    if (targetFlags.length === 0) {
      errors.push(
        `[changes] Cross-app script target '${edge.targetRel}' (imported by '${edge.importerRel}') does not match any path filter in the 'changes' job.`,
      );
      continue;
    }

    const matchedFlags = targetFlags.filter((flag) => consumerJob.changeFlags.has(flag));
    if (matchedFlags.length === 0) {
      errors.push(
        `[${consumerJobName}] Missing CI trigger for cross-app script import '${edge.importerRel}' -> '${edge.targetRel}'. Map '${edge.targetRel}' to a dedicated output flag (or add ${targetFlags.map((f) => `"needs.changes.outputs.${f} == 'true'"`).join(" / ")}) in job '${consumerJobName}' in .github/workflows/ci.yml.`,
      );
    }
  }

  // 6b. Verify cross-workspace guardrail targets in packages/*/src/**/__tests__/*.{ts,tsx}.
  const { edges: guardrailTargets, errors: guardrailErrors } = verifyPackageCrossAppGuardrails(
    workflow,
    workspaces,
    REPO_ROOT,
  );
  errors.push(...guardrailErrors);

  // 7. Verify workspaces exporting or receiving generated Rust WASM bindings trigger on `rust`
  //    and depend on `rust-build-artifacts`.
  const wasmWorkspaceDirs = new Set(
    [...workspaces.values()].filter((ws) => ws.exportsWasmBindings).map((ws) => ws.dir),
  );
  for (const wsDir of discoverWasmPackOutputWorkspaces(workflow, workspaces)) {
    wasmWorkspaceDirs.add(wsDir);
  }
  const wasmBindingWorkspaces = [...wasmWorkspaceDirs]
    .sort()
    .map((dir) => workspaces.get(dir))
    .filter(Boolean);

  if (workflow.jobs.has("rust-build-artifacts") && wasmBindingWorkspaces.length === 0) {
    errors.push(
      "[wasm] Workflow defines 'rust-build-artifacts' but no workspace was detected as exporting or receiving generated Rust WASM bindings.",
    );
  }

  for (const ws of wasmBindingWorkspaces) {
    const ciJobName = WORKSPACE_TO_CI_JOB[ws.dir];
    const ciJob = ciJobName ? workflow.jobs.get(ciJobName) : null;
    if (!ciJob) continue;

    const rustFlags = classifyPath("crates/turq-crypto/src/lib.rs", workflow.changes.caseRules);
    if (rustFlags.length === 0) {
      errors.push(
        `[changes] Rust source path 'crates/turq-crypto/src/lib.rs' (required by WASM exports in '${ws.dir}') does not match any path filter in the 'changes' job.`,
      );
    } else if (!rustFlags.some((flag) => ciJob.changeFlags.has(flag))) {
      errors.push(
        `[${ciJobName}] Workspace '${ws.dir}' exports generated Rust WASM bindings but job '${ciJobName}' does not trigger on Rust changes. Add "needs.changes.outputs.${rustFlags[0]} == 'true'" to '${ciJobName}' in .github/workflows/ci.yml.`,
      );
    }

    if (!ciJob.needs.includes("rust-build-artifacts")) {
      errors.push(
        `[${ciJobName}] Workspace '${ws.dir}' exports generated Rust WASM bindings but job '${ciJobName}' does not depend on 'rust-build-artifacts'. Add 'rust-build-artifacts' to '${ciJobName}.needs' in .github/workflows/ci.yml.`,
      );
    }
  }

  // 8. Verify every path in API_DOCS_PARITY_PATHS triggers `api-docs-parity`
  //    in both `.github/workflows/ci.yml` and `lefthook.yml`.
  errors.push(
    ...verifyDocsParity(workflow, lefthookContent, {
      ciJobName: "api-docs-parity",
      hookName: "api-docs-parity",
      label: "API docs parity",
      errorTag: "api-docs-parity",
      paths: API_DOCS_PARITY_PATHS,
    }),
  );

  // 8b. Verify every path in SECURITY_DOCS_PARITY_PATHS triggers `security-docs-parity`
  //     in both `.github/workflows/ci.yml` and `lefthook.yml`.
  errors.push(
    ...verifyDocsParity(workflow, lefthookContent, {
      ciJobName: "security-docs-parity",
      hookName: "security-docs-parity",
      label: "Security docs parity",
      errorTag: "security-docs-parity",
      paths: SECURITY_DOCS_PARITY_PATHS,
    }),
  );

  // 8c. Verify every path in UX_DOCS_PARITY_PATHS triggers `wallet-ui`
  //     in `.github/workflows/ci.yml` and `ux-docs-parity` in `lefthook.yml`.
  errors.push(...verifyUxDocsParity(workflow, lefthookContent));

  // 8d. Verify pre-commit hook `ci-path-filters` in `lefthook.yml` covers core
  //     workflow/parity files, contributor guides, ux-docs-parity reference docs,
  //     workspace manifests, composite actions, app scripts/tests, and package
  //     cross-app guardrail tests.
  errors.push(...verifyLefthookCiPathFilters(lefthookContent, workspaces, requiredActionPaths));

  // 8d. Verify pre-commit hook `workflow-lint` in `lefthook.yml` covers workflow files
  //     and local composite actions, and runs repository-wide `actionlint` without `{staged_files}`.
  const workflowFiles = walkFiles(path.join(REPO_ROOT, ".github", "workflows"))
    .map((fileAbs) => toPosix(path.relative(REPO_ROOT, fileAbs)))
    .filter((relPath) => relPath.endsWith(".yml") || relPath.endsWith(".yaml"));
  const requiredWorkflowPaths = workflowFiles.length > 0 ? [...workflowFiles] : [CI_WORKFLOW_REL];
  if (!requiredWorkflowPaths.some((relPath) => relPath.endsWith(".yaml"))) {
    requiredWorkflowPaths.push(".github/workflows/sample.yaml");
  }
  errors.push(
    ...validateLefthookWorkflowLint(lefthookContent, requiredWorkflowPaths, requiredActionPaths),
  );

  // 9. Verify Swatinem/rust-cache shared-key parity between CI and release workflows.
  const ciRustBuildJob = workflow.jobs.get("rust-build-artifacts");
  const releaseBuildWasmLines = releaseJobBlocks.get("build-wasm");
  const ciRustCacheKey = ciRustBuildJob ? extractRustCacheSharedKey(ciRustBuildJob.lines) : null;
  const releaseRustCacheKey = releaseBuildWasmLines
    ? extractRustCacheSharedKey(releaseBuildWasmLines)
    : null;

  if (!ciRustBuildJob) {
    errors.push(`[rust-cache] Could not find 'rust-build-artifacts' job in ${CI_WORKFLOW_REL}.`);
  } else if (!ciRustCacheKey) {
    errors.push(
      `[rust-cache] Missing Swatinem/rust-cache 'shared-key' in 'rust-build-artifacts' (${CI_WORKFLOW_REL}).`,
    );
  }

  if (!releaseBuildWasmLines) {
    errors.push(`[rust-cache] Could not find 'build-wasm' job in ${RELEASE_WORKFLOW_REL}.`);
  } else if (!releaseRustCacheKey) {
    errors.push(
      `[rust-cache] Missing Swatinem/rust-cache 'shared-key' in 'build-wasm' (${RELEASE_WORKFLOW_REL}).`,
    );
  }

  if (ciRustCacheKey && releaseRustCacheKey && ciRustCacheKey !== releaseRustCacheKey) {
    errors.push(
      `[rust-cache] Swatinem/rust-cache 'shared-key' mismatch: '${ciRustCacheKey}' in ${CI_WORKFLOW_REL} (rust-build-artifacts) != '${releaseRustCacheKey}' in ${RELEASE_WORKFLOW_REL} (build-wasm).`,
    );
  }

  // 10. Verify RUST_ARTIFACTS_CACHE_KEY hashes the artifact manifest and reusable build workflow.
  errors.push(...verifyRustArtifactsCacheKey(workflow));

  // 11. Verify contributor guides (`AGENTS.md`, `CONTRIBUTING.md`) document every
  //     `packages/*` workspace package, every conditional CI job, and every watched
  //     Markdown doc in `API_DOCS_PARITY_PATHS`, and verify `docs/security-and-testing.md`
  //     and `.github/PULL_REQUEST_TEMPLATE.md` document `ux-docs-parity`.
  const packageCount = [...workspaces.keys()].filter((wsDir) =>
    wsDir.startsWith("packages/"),
  ).length;
  const conditionalJobCount = getConditionalCiJobs(workflow).length;
  const watchedApiDocsMarkdownCount = getWatchedApiDocsParityMarkdownPaths().length;
  errors.push(
    ...verifyContributorDocsParity({
      workflow,
      workspaces,
      repoRoot: REPO_ROOT,
      docPaths: CONTRIBUTOR_DOC_PATHS,
    }),
  );

  // 12. Verify release governance docs (`AGENTS.md`, `CONTRIBUTING.md`,
  //     `docs/security-and-testing.md`) match `.github/release-governance.json`
  //     and reference `.github/workflows/release-governance-check.yml`.
  errors.push(
    ...verifyReleaseGovernanceDocsParity({
      repoRoot: REPO_ROOT,
    }),
  );

  // 13. Verify `.github/workflows/release.yml` only references Edge publish secrets
  //     inside jobs scoped to `environment: release`.
  errors.push(
    ...verifyReleaseEdgeSecretsScoping(releaseContent, {
      workflowLabel: RELEASE_WORKFLOW_REL,
    }),
  );

  if (errors.length > 0) {
    console.error("CI path filter parity check FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `CI path filter parity check passed (${workspaces.size} workspaces, ${scriptImports.length} cross-workspace script import checks, ${guardrailTargets.length} cross-app guardrail target checks, ${wasmBindingWorkspaces.length} Rust WASM binding checks, ${API_DOCS_PARITY_PATHS.length} api-docs-parity paths, ${SECURITY_DOCS_PARITY_PATHS.length} security-docs-parity paths, ${UX_DOCS_PARITY_PATHS.length} ux-docs-parity paths, contributor docs parity for ${packageCount} packages/*, ${conditionalJobCount} conditional CI jobs, ${watchedApiDocsMarkdownCount} watched api-docs-parity Markdown docs across ${CONTRIBUTOR_DOC_PATHS.join(" & ")}, ux-docs-parity references across ${UX_DOCS_PARITY_REFERENCE_DOC_PATHS.join(" & ")}, release governance docs parity across ${RELEASE_GOVERNANCE_DOC_PATHS.join(" & ")}, release Edge secrets scoped to 'environment: ${RELEASE_ENVIRONMENT_NAME}', and ci-path-filters and workflow-lint hooks verified in .github/workflows/ci.yml and lefthook.yml, ${workflow.changes.declaredOutputs.length} change outputs, rust-cache shared-key '${ciRustCacheKey}' verified).`,
  );
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename;

if (isDirectExecution) {
  verify();
}
