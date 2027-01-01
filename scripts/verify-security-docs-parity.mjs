#!/usr/bin/env node
/**
 * Read-only security documentation parity check for Turq Wallet.
 *
 * Uses only Node.js built-in modules so it can run in lightweight CI jobs
 * without `pnpm install` overhead.
 *
 * Verifies five security invariant groups across live source files and the
 * four security documents (`apps/extension/README.md`, `docs/cryptography.md`,
 * `docs/security-and-testing.md`, and `mintlify/post-quantum-security.mdx`):
 * 1. `SEALED_SESSION_ENVELOPE_VERSION` and `SESSION_KEY_DB_NAME` in
 *    `apps/extension/lib/session-seal.ts` match all four docs, with no stale
 *    `v2` session envelope claims.
 * 2. Every directive in `PULSE_CSP_DIRECTIVES`
 *    (`apps/pulse/src/lib/security-headers.ts`) appears in
 *    `docs/security-and-testing.md`.
 * 3. Every `extension_pages` CSP directive in `apps/extension/wxt.config.ts`
 *    appears in `docs/security-and-testing.md` and `apps/extension/README.md`.
 * 4. `MAX_CSP_REPORT_BYTES`, `MAX_REPORTS_PER_BATCH`, and `csp_violation_report`
 *    from `apps/web/src/app/api/csp-report/route.ts` are documented in
 *    `docs/security-and-testing.md` and `docs/cryptography.md`.
 * 5. `@turq/wallet-core/security-headers` (backed by
 *    `packages/wallet-core/src/security-headers.ts`) is referenced in
 *    `docs/security-and-testing.md`.
 *
 * Usage:
 *   node scripts/verify-security-docs-parity.mjs [--repo-root <path>]
 */

import fs from "node:fs";
import path from "node:path";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

const SESSION_SEAL_SOURCE_REL = "apps/extension/lib/session-seal.ts";
const EXTENSION_WXT_CONFIG_REL = "apps/extension/wxt.config.ts";
const PULSE_SECURITY_HEADERS_REL = "apps/pulse/src/lib/security-headers.ts";
const CSP_REPORT_ROUTE_REL = "apps/web/src/app/api/csp-report/route.ts";
const WALLET_CORE_SECURITY_HEADERS_REL = "packages/wallet-core/src/security-headers.ts";
const PARITY_SCRIPT_REL = "scripts/verify-security-docs-parity.mjs";

const EXTENSION_README_REL = "apps/extension/README.md";
const CRYPTOGRAPHY_DOC_REL = "docs/cryptography.md";
const SECURITY_TESTING_DOC_REL = "docs/security-and-testing.md";
const MINTLIFY_PQ_SECURITY_REL = "mintlify/post-quantum-security.mdx";

const ALL_SECURITY_DOC_PATHS = Object.freeze([
  EXTENSION_README_REL,
  CRYPTOGRAPHY_DOC_REL,
  SECURITY_TESTING_DOC_REL,
  MINTLIFY_PQ_SECURITY_REL,
]);

export const SECURITY_DOCS_PARITY_PATHS = Object.freeze([
  SESSION_SEAL_SOURCE_REL,
  EXTENSION_WXT_CONFIG_REL,
  PULSE_SECURITY_HEADERS_REL,
  CSP_REPORT_ROUTE_REL,
  WALLET_CORE_SECURITY_HEADERS_REL,
  ...ALL_SECURITY_DOC_PATHS,
  PARITY_SCRIPT_REL,
]);

const SHARED_SECURITY_HEADERS_SUBPATH = "@turq/wallet-core/security-headers";

function parseArgs(argv) {
  let repoRoot = REPO_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo-root") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --repo-root");
      }
      repoRoot = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/verify-security-docs-parity.mjs [--repo-root <path>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { repoRoot };
}

function readFileFromRoot(repoRoot, relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

function parseNumericExpr(rawExpr, label) {
  const cleaned = rawExpr.replace(/_/g, "").trim();
  if (/^\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  const mulMatch = cleaned.match(/^(\d+)\s*\*\s*(\d+)$/);
  if (mulMatch) {
    return Number.parseInt(mulMatch[1], 10) * Number.parseInt(mulMatch[2], 10);
  }
  throw new Error(`Unable to parse numeric expression for ${label}: ${rawExpr}`);
}

export function extractSessionSealInvariants(source) {
  const versionMatch = source.match(
    /\bexport\s+const\s+SEALED_SESSION_ENVELOPE_VERSION\s*=\s*(\d+)\b/,
  );
  if (!versionMatch) {
    throw new Error(
      `Could not extract SEALED_SESSION_ENVELOPE_VERSION from ${SESSION_SEAL_SOURCE_REL}`,
    );
  }
  const dbNameMatch = source.match(/\bconst\s+SESSION_KEY_DB_NAME\s*=\s*["']([^"']+)["']/);
  if (!dbNameMatch) {
    throw new Error(`Could not extract SESSION_KEY_DB_NAME from ${SESSION_SEAL_SOURCE_REL}`);
  }
  return {
    version: Number.parseInt(versionMatch[1], 10),
    dbName: dbNameMatch[1],
  };
}

export function extractPulseCspDirectives(source) {
  const originsMatch = source.match(
    /\bexport\s+const\s+PULSE_CONNECT_SRC_ORIGINS\s*=\s*\[([\s\S]*?)\]/,
  );
  const origins = [];
  if (originsMatch) {
    for (const m of originsMatch[1].matchAll(/["']([^"']+)["']/g)) {
      origins.push(m[1]);
    }
  }

  const directivesMatch = source.match(
    /\bexport\s+const\s+PULSE_CSP_DIRECTIVES\s*=\s*\[([\s\S]*?)\]/,
  );
  if (!directivesMatch) {
    throw new Error(`Could not extract PULSE_CSP_DIRECTIVES from ${PULSE_SECURITY_HEADERS_REL}`);
  }

  const directives = [];
  const tokenRe = /`([^`]+)`|"([^"]+)"|'([^']+)'/g;
  for (const m of directivesMatch[1].matchAll(tokenRe)) {
    let directive = m[1] ?? m[2] ?? m[3];
    if (m[1] !== undefined && directive.includes("${PULSE_CONNECT_SRC_ORIGINS.join(")) {
      directive = directive.replace(
        /\$\{PULSE_CONNECT_SRC_ORIGINS\.join\(["']\s*["']\)\}/g,
        origins.join(" "),
      );
    }
    const trimmed = directive.trim();
    if (trimmed) {
      directives.push(trimmed);
    }
  }

  if (directives.length === 0) {
    throw new Error(`PULSE_CSP_DIRECTIVES in ${PULSE_SECURITY_HEADERS_REL} resolved to 0 entries`);
  }

  return directives;
}

export function extractExtensionPagesCspDirectives(source) {
  const literalCspMatch = source.match(
    /\bcontent_security_policy\s*:\s*\{[\s\S]*?\bextension_pages\s*:\s*(["'])([\s\S]*?)\1/,
  );
  if (literalCspMatch) {
    const directives = literalCspMatch[2]
      .split(";")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (directives.length === 0) {
      throw new Error(
        `content_security_policy.extension_pages in ${EXTENSION_WXT_CONFIG_REL} resolved to 0 directives`,
      );
    }
    return directives;
  }

  const directives = [];
  const seen = new Set();
  const arrayRe = /\bconst\s+EXTENSION_PAGES_CSP_[A-Z0-9_]*DIRECTIVES\s*=\s*\[([\s\S]*?)\]/g;
  const tokenRe = /"([^"]+)"|'([^']+)'/g;
  for (const arrayMatch of source.matchAll(arrayRe)) {
    for (const tokenMatch of arrayMatch[1].matchAll(tokenRe)) {
      const directive = (tokenMatch[1] ?? tokenMatch[2] ?? "").trim();
      if (directive && !seen.has(directive)) {
        seen.add(directive);
        directives.push(directive);
      }
    }
  }

  if (directives.length === 0) {
    throw new Error(
      `Could not extract content_security_policy.extension_pages from ${EXTENSION_WXT_CONFIG_REL}`,
    );
  }
  return directives;
}

export function extractCspReportInvariants(source) {
  const maxBytesMatch = source.match(/\bconst\s+MAX_CSP_REPORT_BYTES\s*=\s*([^;\n]+);/);
  if (!maxBytesMatch) {
    throw new Error(`Could not extract MAX_CSP_REPORT_BYTES from ${CSP_REPORT_ROUTE_REL}`);
  }
  const maxReportsMatch = source.match(/\bconst\s+MAX_REPORTS_PER_BATCH\s*=\s*([^;\n]+);/);
  if (!maxReportsMatch) {
    throw new Error(`Could not extract MAX_REPORTS_PER_BATCH from ${CSP_REPORT_ROUTE_REL}`);
  }
  const eventMatch = source.match(/\bevent\s*:\s*["']([a-z0-9_]+)["']/i);
  if (!eventMatch) {
    throw new Error(`Could not extract structured log event name from ${CSP_REPORT_ROUTE_REL}`);
  }

  return {
    maxBytes: parseNumericExpr(maxBytesMatch[1], "MAX_CSP_REPORT_BYTES"),
    maxReportsPerBatch: parseNumericExpr(maxReportsMatch[1], "MAX_REPORTS_PER_BATCH"),
    logEvent: eventMatch[1],
  };
}

function hasStaleV2SessionEnvelopeClaim(docContent) {
  return (
    /\bv2\b[^.\n]*(?:AAD-bound|\benvelope\b|session-seal)/i.test(docContent) ||
    /(?:AAD-bound|\benvelope\b|session-seal)[^.\n]*\bv2\b/i.test(docContent) ||
    /turq-session:v2/i.test(docContent)
  );
}

export function verifySecurityDocsParity(repoRoot = REPO_ROOT) {
  const errors = [];

  const sessionSealSource = readFileFromRoot(repoRoot, SESSION_SEAL_SOURCE_REL);
  const wxtConfigSource = readFileFromRoot(repoRoot, EXTENSION_WXT_CONFIG_REL);
  const pulseHeadersSource = readFileFromRoot(repoRoot, PULSE_SECURITY_HEADERS_REL);
  const cspReportSource = readFileFromRoot(repoRoot, CSP_REPORT_ROUTE_REL);
  const walletCoreHeadersSource = readFileFromRoot(repoRoot, WALLET_CORE_SECURITY_HEADERS_REL);

  const docs = new Map();
  for (const relPath of ALL_SECURITY_DOC_PATHS) {
    docs.set(relPath, readFileFromRoot(repoRoot, relPath));
  }

  // 1. Session sealing version, IndexedDB store, and stale v2 detection across all four docs.
  const sessionSeal = extractSessionSealInvariants(sessionSealSource);
  const expectedVersionToken = new RegExp(`\\bv${sessionSeal.version}\\b`, "i");

  for (const relPath of ALL_SECURITY_DOC_PATHS) {
    const content = docs.get(relPath);
    if (!expectedVersionToken.test(content)) {
      errors.push(
        `[session-seal] ${relPath} is missing session envelope version 'v${sessionSeal.version}' (from ${SESSION_SEAL_SOURCE_REL} SEALED_SESSION_ENVELOPE_VERSION=${sessionSeal.version}).`,
      );
    }
    if (!content.includes(sessionSeal.dbName)) {
      errors.push(
        `[session-seal] ${relPath} is missing IndexedDB database name '${sessionSeal.dbName}' (from ${SESSION_SEAL_SOURCE_REL} SESSION_KEY_DB_NAME).`,
      );
    }
    if (!/\bIndexedDB\b/.test(content)) {
      errors.push(
        `[session-seal] ${relPath} does not mention IndexedDB session key storage for '${sessionSeal.dbName}'.`,
      );
    }
    if (sessionSeal.version > 2 && hasStaleV2SessionEnvelopeClaim(content)) {
      errors.push(
        `[session-seal] ${relPath} still contains a stale v2 session sealing envelope claim (live version is v${sessionSeal.version}).`,
      );
    }
  }

  // 2. TurqPulse CSP directives in docs/security-and-testing.md.
  const pulseDirectives = extractPulseCspDirectives(pulseHeadersSource);
  const securityTestingDoc = docs.get(SECURITY_TESTING_DOC_REL);
  for (const directive of pulseDirectives) {
    if (!securityTestingDoc.includes(directive)) {
      errors.push(
        `[pulse-csp] ${SECURITY_TESTING_DOC_REL} is missing PULSE_CSP_DIRECTIVES entry "${directive}" (from ${PULSE_SECURITY_HEADERS_REL}).`,
      );
    }
  }

  // 3. Extension extension_pages CSP directives in docs/security-and-testing.md and apps/extension/README.md.
  const extensionDirectives = extractExtensionPagesCspDirectives(wxtConfigSource);
  for (const relPath of [SECURITY_TESTING_DOC_REL, EXTENSION_README_REL]) {
    const content = docs.get(relPath);
    for (const directive of extensionDirectives) {
      if (!content.includes(directive)) {
        errors.push(
          `[extension-csp] ${relPath} is missing extension_pages CSP directive "${directive}" (from ${EXTENSION_WXT_CONFIG_REL}).`,
        );
      }
    }
  }

  // 4. /api/csp-report bounds and structured event in docs/security-and-testing.md and docs/cryptography.md.
  const cspReport = extractCspReportInvariants(cspReportSource);
  const maxBytesKib =
    cspReport.maxBytes % 1024 === 0 ? `${cspReport.maxBytes / 1024} KiB` : `${cspReport.maxBytes}`;
  const batchCapRe = new RegExp(
    `\\b${cspReport.maxReportsPerBatch}(?:-report|\\s+reports?)\\b`,
    "i",
  );

  for (const relPath of [SECURITY_TESTING_DOC_REL, CRYPTOGRAPHY_DOC_REL]) {
    const content = docs.get(relPath);
    if (!content.includes("MAX_CSP_REPORT_BYTES")) {
      errors.push(
        `[csp-report] ${relPath} is missing constant token 'MAX_CSP_REPORT_BYTES' (from ${CSP_REPORT_ROUTE_REL}).`,
      );
    }
    if (!content.includes(maxBytesKib)) {
      errors.push(
        `[csp-report] ${relPath} is missing body limit '${maxBytesKib}' matching MAX_CSP_REPORT_BYTES=${cspReport.maxBytes} (from ${CSP_REPORT_ROUTE_REL}).`,
      );
    }
    if (!content.includes("MAX_REPORTS_PER_BATCH")) {
      errors.push(
        `[csp-report] ${relPath} is missing constant token 'MAX_REPORTS_PER_BATCH' (from ${CSP_REPORT_ROUTE_REL}).`,
      );
    }
    if (!batchCapRe.test(content)) {
      errors.push(
        `[csp-report] ${relPath} is missing batch limit '${cspReport.maxReportsPerBatch}-report' / '${cspReport.maxReportsPerBatch} reports' matching MAX_REPORTS_PER_BATCH=${cspReport.maxReportsPerBatch} (from ${CSP_REPORT_ROUTE_REL}).`,
      );
    }
    if (!content.includes(cspReport.logEvent)) {
      errors.push(
        `[csp-report] ${relPath} is missing structured log event '${cspReport.logEvent}' (from ${CSP_REPORT_ROUTE_REL}).`,
      );
    }
  }

  // 5. Shared @turq/wallet-core/security-headers reference in docs/security-and-testing.md.
  if (
    !walletCoreHeadersSource.includes("UNIVERSAL_BASELINE_SECURITY_HEADERS") ||
    !walletCoreHeadersSource.includes("BASELINE_SECURITY_HEADERS")
  ) {
    errors.push(
      `[shared-headers] ${WALLET_CORE_SECURITY_HEADERS_REL} is missing expected baseline security header exports.`,
    );
  }
  if (!securityTestingDoc.includes(SHARED_SECURITY_HEADERS_SUBPATH)) {
    errors.push(
      `[shared-headers] ${SECURITY_TESTING_DOC_REL} is missing reference to '${SHARED_SECURITY_HEADERS_SUBPATH}'.`,
    );
  }

  return {
    errors,
    summary: {
      sessionSealVersion: sessionSeal.version,
      sessionKeyDbName: sessionSeal.dbName,
      pulseDirectivesCount: pulseDirectives.length,
      extensionDirectivesCount: extensionDirectives.length,
      cspReportMaxBytes: cspReport.maxBytes,
      cspReportMaxBatch: cspReport.maxReportsPerBatch,
      cspReportEvent: cspReport.logEvent,
      docsChecked: ALL_SECURITY_DOC_PATHS.length,
    },
  };
}

function main() {
  const { repoRoot } = parseArgs(process.argv.slice(2));
  const { errors, summary } = verifySecurityDocsParity(repoRoot);

  if (errors.length > 0) {
    console.error("Security docs parity check FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `Security docs parity check passed (${summary.docsChecked} docs, session sealing v${summary.sessionSealVersion} / ${summary.sessionKeyDbName}, ${summary.pulseDirectivesCount} Pulse CSP directives, ${summary.extensionDirectivesCount} extension_pages CSP directives, /api/csp-report ${summary.cspReportMaxBytes / 1024} KiB / ${summary.cspReportMaxBatch}-report / ${summary.cspReportEvent}, and ${SHARED_SECURITY_HEADERS_SUBPATH} verified).`,
  );
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename);
  } catch {
    return path.resolve(process.argv[1]) === import.meta.filename;
  }
}

if (isMainModule()) {
  main();
}
