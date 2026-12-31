import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  SECURITY_DOCS_PARITY_PATHS,
  verifySecurityDocsParity,
} from "./verify-security-docs-parity.mjs";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(__dirname, "verify-security-docs-parity.mjs");

function createFixtureRepo(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-security-docs-parity-"));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (const relPath of SECURITY_DOCS_PARITY_PATHS) {
    const src = path.join(REPO_ROOT, relPath);
    const dest = path.join(tmpDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }

  return tmpDir;
}

function mutateFile(repoRoot, relPath, transform) {
  const absPath = path.join(repoRoot, relPath);
  const original = fs.readFileSync(absPath, "utf8");
  const updated = transform(original);
  assert.notEqual(updated, original, `Expected mutation to modify ${relPath}`);
  fs.writeFileSync(absPath, updated, "utf8");
}

describe("verify-security-docs-parity", () => {
  it("passes against the live repository", () => {
    const { errors, summary } = verifySecurityDocsParity(REPO_ROOT);
    assert.deepEqual(errors, []);
    assert.equal(summary.sessionSealVersion, 3);
    assert.equal(summary.sessionKeyDbName, "turq_session_seal_v1");
    assert.equal(summary.docsChecked, 4);
    assert.ok(summary.pulseDirectivesCount >= 12);
    assert.ok(summary.extensionDirectivesCount >= 4);
  });

  it("fails when SEALED_SESSION_ENVELOPE_VERSION is bumped without updating docs", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/extension/lib/session-seal.ts", (src) =>
      src.replace(
        "SEALED_SESSION_ENVELOPE_VERSION = 3 as const",
        "SEALED_SESSION_ENVELOPE_VERSION = 4 as const",
      ),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.equal(errors.length, 4);
    assert.ok(errors.every((err) => err.includes("[session-seal]") && err.includes("v4")));
  });

  it("fails when a security doc has a stale v2 envelope claim or omits SESSION_KEY_DB_NAME", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/extension/README.md", (src) =>
      src
        .replace("in a v3 AAD-bound AES-256-GCM envelope", "in a v2 AAD-bound AES-256-GCM envelope")
        .replace("turq_session_seal_v1", "legacy_store"),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.ok(
      errors.some((err) => err.includes("apps/extension/README.md") && err.includes("stale v2")),
    );
    assert.ok(
      errors.some(
        (err) => err.includes("apps/extension/README.md") && err.includes("turq_session_seal_v1"),
      ),
    );
  });

  it("fails when a directive is added to PULSE_CSP_DIRECTIVES without updating docs/security-and-testing.md", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/pulse/src/lib/security-headers.ts", (src) =>
      src.replace(
        `"require-trusted-types-for 'script'",`,
        `"require-trusted-types-for 'script'",\n  "upgrade-insecure-requests",`,
      ),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) => err.includes("[pulse-csp]") && err.includes("upgrade-insecure-requests"),
      ),
    );
  });

  it("fails when an extension_pages CSP directive is missing from docs", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/extension/README.md", (src) =>
      src.replace("frame-ancestors 'none';", ""),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[extension-csp]") &&
          err.includes("apps/extension/README.md") &&
          err.includes("frame-ancestors 'none'"),
      ),
    );
  });

  it("fails when /api/csp-report bounds or event name drift from docs", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/web/src/app/api/csp-report/route.ts", (src) =>
      src
        .replace("MAX_CSP_REPORT_BYTES = 16 * 1024;", "MAX_CSP_REPORT_BYTES = 32 * 1024;")
        .replace("MAX_REPORTS_PER_BATCH = 20;", "MAX_REPORTS_PER_BATCH = 50;"),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.ok(errors.some((err) => err.includes("[csp-report]") && err.includes("32 KiB")));
    assert.ok(errors.some((err) => err.includes("[csp-report]") && err.includes("50-report")));
  });

  it("fails when @turq/wallet-core/security-headers is omitted from docs/security-and-testing.md", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "docs/security-and-testing.md", (src) =>
      src.replaceAll("@turq/wallet-core/security-headers", "@turq/wallet-core"),
    );

    const { errors } = verifySecurityDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[shared-headers]") && err.includes("@turq/wallet-core/security-headers"),
      ),
    );
  });

  it("exits 0 on valid repo and non-zero on mismatched fixture via CLI", (t) => {
    const stdout = execFileSync(process.execPath, [SCRIPT_PATH], { encoding: "utf8" });
    assert.match(stdout, /Security docs parity check passed/);

    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/post-quantum-security.mdx", (src) =>
      src.replace("turq_session_seal_v1", "missing_db"),
    );

    assert.throws(
      () => {
        execFileSync(process.execPath, [SCRIPT_PATH, "--repo-root", fixtureRoot], {
          encoding: "utf8",
          stdio: "pipe",
        });
      },
      (err) => err.status === 1 && String(err.stderr).includes("Security docs parity check FAILED"),
    );
  });
});
