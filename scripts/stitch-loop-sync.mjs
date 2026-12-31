#!/usr/bin/env node
/**
 * Collects raw operational, SQLite, on-chain, CI/E2E, and documentation streams
 * from Turq Wallet and pushes them into a Stitch Loop workspace via the Stitch CLI.
 *
 * Requires Node.js 20+ and `@google/stitch` installed globally (or on PATH).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_WORKSPACE_CONFIG = path.join(REPO_ROOT, ".stitch.json");
const STATE_DIR = path.join(REPO_ROOT, ".stitch");
const STATE_FILE = path.join(STATE_DIR, "loop-sync-state.json");
const DEFAULT_REFERENCE_ACCOUNT = "CANZZPFO7M5H67WYSLQT5JQIQBVOTBKRLQPSSNKTLMF5LGPIZRVOB7DS";
const DEFAULT_REPO = "isaacnewton123/turq-wallet";
const MAX_PAYLOAD_BYTES = 9.5 * 1024 * 1024;
const ALL_STREAMS = ["logs", "sqlite", "onchain", "ci", "docs"];

const DOC_FILES = [
  {
    path: "README.md",
    description:
      "Turq Wallet repository overview, live endpoints, and Stellar Protocol 30 Testnet contract addresses.",
  },
  {
    path: "docs/architecture.md",
    description:
      "Turq Wallet monorepo system architecture, trust boundaries, two-pass Soroban simulation, and SQLite/API design.",
  },
  {
    path: "docs/mcp-protocol.md",
    description:
      "Turq MCP server transport specification, scoped token policy engine, risk flags, and 8-tool JSON schemas.",
  },
  {
    path: "docs/ux-and-design-system.md",
    description:
      "Turq Wallet UX flows, design tokens, screen hierarchy, and WCAG 2.2 AA accessibility specification.",
  },
  {
    path: "docs/dapp-integration.md",
    description:
      "window.turq extension provider specification, popup signing protocol, and TurqPulse dApp integration guide.",
  },
  {
    path: "docs/quantum-audit-and-migration.md",
    description:
      "Classic Stellar G... account Ed25519 quantum exposure audit tiers, regulated asset flags, and SAC migration flow.",
  },
];

// Read-only Python SQLite collector; omits secret hashes, public key blobs, unsigned XDRs, and admin_nonces.
const PYTHON_SQLITE_COLLECTOR = `
import json, sqlite3, sys
db_path = sys.argv[1]
conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

def rows(sql):
    return [dict(r) for r in cur.execute(sql).fetchall()]

def count_map(table):
    out = {}
    for r in cur.execute(f"SELECT status, COUNT(*) AS cnt FROM {table} GROUP BY status").fetchall():
        out[str(r["status"])] = int(r["cnt"])
    return out

tables = ["wallets", "scoped_tokens", "pairing_sessions", "approval_requests", "activity_log"]
table_counts = {}
for t in tables:
    table_counts[t] = int(cur.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0])

payload = {
    "tableCounts": table_counts,
    "approvalStatusCounts": count_map("approval_requests"),
    "pairingStatusCounts": count_map("pairing_sessions"),
    "wallets": rows(
        "SELECT c_address, is_frozen, created_at FROM wallets ORDER BY created_at DESC LIMIT 50"
    ),
    "pairingSessions": rows(
        "SELECT pairing_id, client_name, client_type, requested_scopes_json, "
        "requested_per_tx_limit_stroop, requested_daily_limit_stroop, requested_ttl_seconds, "
        "status, c_address, token_id, rejection_reason, expires_at, created_at, updated_at "
        "FROM pairing_sessions ORDER BY created_at DESC LIMIT 50"
    ),
    "scopedTokens": rows(
        "SELECT token_id, c_address, label, scopes_json, per_tx_limit_stroop, "
        "daily_limit_stroop, allowed_recipients, allowed_contracts, expires_at, revoked_at, created_at "
        "FROM scoped_tokens ORDER BY created_at DESC LIMIT 50"
    ),
    "approvalRequests": rows(
        "SELECT approval_id, c_address, token_id, kind, status, asset_or_contract, method, "
        "recipient, amount_stroops, args_json, risk_flags_json, summary, tx_hash, error_message, "
        "expires_at, created_at, updated_at "
        "FROM approval_requests ORDER BY created_at DESC LIMIT 100"
    ),
    "activityLog": rows(
        "SELECT id, c_address, actor, action, tx_hash, amount_stroops, metadata_json, created_at "
        "FROM activity_log ORDER BY id DESC LIMIT 100"
    ),
}
conn.close()
print(json.dumps(payload))
`.trim();

function printHelp() {
  console.log(`Usage: node scripts/stitch-loop-sync.mjs [options]

Options:
  --dry-run                 Introspect schemas, validate payloads, and preview Stitch CLI calls without sending.
  --mode <rolling|append>   rolling updates saved context IDs in place; append always creates new contexts (default: rolling).
  --append                  Shortcut for --mode append.
  --streams <list>          Comma-separated subset of: all,logs,sqlite,onchain,ci,docs (default: all).
  --expire-days <N>         Optional RFC 3339 expireTime set N days from now on context records.
  --workspace <id>          Override workspace ID (defaults to STITCH_WORKSPACE or .stitch.json).
  --api-url <url>           Primary turq-server API URL (default: https://api.turqwallet.xyz).
  --backup-api-url <url>    Backup turq-server API URL (default: https://turq-api.duckdns.org).
  --vps-host <host>         SSH host alias for container logs and SQLite DB (default: myvps).
  --no-ssh                  Skip SSH calls; use local ./data/turq.db if present.
  --account <C...,C...>     Comma-separated reference Smart Account addresses.
  --force-docs              Re-upload docs even if SHA-256 matches the last live sync.
  --help, -h                Show this help text.
`);
}

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    mode: "rolling",
    streams: new Set(ALL_STREAMS),
    expireDays: null,
    workspace: process.env.STITCH_WORKSPACE || readWorkspaceFromConfig(),
    apiUrl: (process.env.TURQ_PUBLIC_API_URL || "https://api.turqwallet.xyz").replace(/\/+$/, ""),
    backupApiUrl: (process.env.TURQ_BACKUP_API_URL || "https://turq-api.duckdns.org").replace(
      /\/+$/,
      "",
    ),
    vpsHost: process.env.TURQ_VPS_HOST || "myvps",
    noSsh: false,
    accounts: (process.env.TURQ_REFERENCE_ACCOUNT || DEFAULT_REFERENCE_ACCOUNT)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    forceDocs: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--append") {
      opts.mode = "append";
    } else if (arg === "--mode") {
      const val = argv[++i];
      if (val !== "rolling" && val !== "append") {
        throw new Error(`Invalid --mode value "${val}". Expected "rolling" or "append".`);
      }
      opts.mode = val;
    } else if (arg === "--streams") {
      const raw = argv[++i] || "";
      const list = raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.includes("all")) {
        opts.streams = new Set(ALL_STREAMS);
      } else {
        for (const item of list) {
          if (!ALL_STREAMS.includes(item)) {
            throw new Error(`Unknown stream "${item}". Valid: ${ALL_STREAMS.join(", ")}.`);
          }
        }
        opts.streams = new Set(list);
      }
    } else if (arg === "--expire-days") {
      const raw = Number(argv[++i]);
      if (!Number.isFinite(raw) || raw <= 0) {
        throw new Error(`Invalid --expire-days value "${argv[i]}". Expected positive number.`);
      }
      opts.expireDays = raw;
    } else if (arg === "--workspace") {
      opts.workspace = argv[++i] || "";
    } else if (arg === "--api-url") {
      opts.apiUrl = (argv[++i] || "").replace(/\/+$/, "");
    } else if (arg === "--backup-api-url") {
      opts.backupApiUrl = (argv[++i] || "").replace(/\/+$/, "");
    } else if (arg === "--vps-host") {
      opts.vpsHost = argv[++i] || "";
    } else if (arg === "--no-ssh") {
      opts.noSsh = true;
    } else if (arg === "--account") {
      opts.accounts = (argv[++i] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--force-docs") {
      opts.forceDocs = true;
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    }
  }

  return opts;
}

function readWorkspaceFromConfig() {
  if (!existsSync(DEFAULT_WORKSPACE_CONFIG)) return "";
  try {
    const parsed = JSON.parse(readFileSync(DEFAULT_WORKSPACE_CONFIG, "utf8"));
    return typeof parsed.workspace === "string" ? parsed.workspace.trim() : "";
  } catch {
    return "";
  }
}

function resolveStitchRunner() {
  if (process.platform !== "win32") {
    return { command: "stitch", prefixArgs: [] };
  }
  const whereRes = spawnSync("where.exe", ["stitch"], {
    encoding: "utf8",
    shell: false,
  });
  if (whereRes.status !== 0 || !whereRes.stdout) {
    throw new Error("Could not locate `stitch` on PATH via where.exe.");
  }
  const candidates = whereRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const cmdPath = candidates.find((p) => p.toLowerCase().endsWith(".cmd"));
  if (cmdPath && existsSync(cmdPath)) {
    const cmdText = readFileSync(cmdPath, "utf8");
    const match = cmdText.match(/dp0%\\([^\s"]+\.(?:m?js|cjs))/i);
    if (match) {
      const jsPath = path.resolve(path.dirname(cmdPath), match[1]);
      if (existsSync(jsPath)) {
        return { command: process.execPath, prefixArgs: [jsPath] };
      }
    }
  }
  return { command: candidates[0], prefixArgs: [] };
}

function runStitch(runner, args) {
  const res = spawnSync(runner.command, [...runner.prefixArgs, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
  });
  const stdout = (res.stdout || "").trim();
  const stderr = (res.stderr || "").trim();
  let json = null;
  if (stdout.startsWith("{") || stdout.startsWith("[")) {
    try {
      json = JSON.parse(stdout);
    } catch {
      json = null;
    }
  }
  return { status: res.status ?? 1, stdout, stderr, json, error: res.error };
}

function extractContextId(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const candidate =
    parsed?.data?.id ||
    parsed?.id ||
    parsed?.data?.contextId ||
    parsed?.contextId ||
    (typeof parsed?.data?.name === "string" ? parsed.data.name.split("/").pop() : null) ||
    (typeof parsed?.name === "string" ? parsed.name.split("/").pop() : null);
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : null;
}

function isNotFoundResponse(res) {
  const blob = `${res.stdout}\n${res.stderr}`.toUpperCase();
  return blob.includes("NOT_FOUND") || blob.includes("HTTP 404") || blob.includes("404");
}

function loadState() {
  if (!existsSync(STATE_FILE)) {
    return { contexts: {}, docs: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    return {
      contexts: parsed && typeof parsed.contexts === "object" ? parsed.contexts : {},
      docs: parsed && typeof parsed.docs === "object" ? parsed.docs : {},
    };
  } catch {
    return { contexts: {}, docs: {} };
  }
}

function saveState(state) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function redactSecrets(line) {
  return line
    .replace(/turq_tok_[A-Za-z0-9_-]+/g, "turq_tok_[REDACTED]")
    .replace(/(secret|private_key|mnemonic|seed)\s*[:=]\s*["']?[^\s"',}]+/gi, "$1=[REDACTED]");
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function validatePayloadAgainstSchema(streamKey, payload, createSchema, editSchema) {
  const bodySchema = createSchema?.properties?.body;
  if (!bodySchema || !bodySchema.properties) {
    throw new Error(`[${streamKey}] Missing properties.body in create context schema.`);
  }
  const allowedKeys = new Set(Object.keys(bodySchema.properties));
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `[${streamKey}] Payload key "${key}" is not allowed by create context schema.`,
      );
    }
  }
  for (const req of bodySchema.required || []) {
    if (payload[req] === undefined || payload[req] === null || payload[req] === "") {
      throw new Error(`[${streamKey}] Missing required field "${req}".`);
    }
  }
  const editBodyProps = editSchema?.properties?.body?.properties;
  if (editBodyProps) {
    for (const key of Object.keys(payload)) {
      if (!(key in editBodyProps)) {
        throw new Error(
          `[${streamKey}] Payload key "${key}" is not allowed by edit context schema.`,
        );
      }
    }
  }
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new Error(
      `[${streamKey}] Serialized payload is ${(bytes / (1024 * 1024)).toFixed(2)} MB (> 9.5 MB cap).`,
    );
  }
  return { serialized, bytes };
}

function collectLogs(opts, capturedAt) {
  if (opts.noSsh) {
    return {
      dataSource: "turq-server-logs",
      description: `turq-server log capture skipped (--no-ssh enabled). Captured at ${capturedAt}.`,
      schema:
        "JSON object: {capturedAt, host, container, totalLines, errorAndWarnCount, errorAndWarnEntries: [{lineNumber, raw}], entries: [{lineNumber, raw}]}",
      annotations: { environment: "testnet", service: "turq-server", stream: "logs" },
      data: {
        capturedAt,
        host: null,
        container: "turq-server",
        skipped: true,
        reason: "--no-ssh",
        totalLines: 0,
        errorAndWarnCount: 0,
        errorAndWarnEntries: [],
        entries: [],
      },
    };
  }

  const res = spawnSync(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      opts.vpsHost,
      "docker logs --timestamps --tail 250 turq-server 2>&1",
    ],
    { encoding: "utf8", shell: false, maxBuffer: 8 * 1024 * 1024 },
  );
  if (res.status !== 0) {
    throw new Error(
      `Failed to fetch turq-server logs from ${opts.vpsHost}: ${(res.stderr || res.stdout || "").trim()}`,
    );
  }
  const rawLines = (res.stdout || "").split(/\r?\n/).filter((line) => line.length > 0);
  const entries = rawLines.map((line, index) => ({
    lineNumber: index + 1,
    raw: redactSecrets(line),
  }));
  const errorAndWarnEntries = entries.filter((entry) => /\b(ERROR|WARN)\b/.test(entry.raw));
  return {
    dataSource: "turq-server-logs",
    description: `turq-server Docker container log tail from ${opts.vpsHost}. ${entries.length} raw log lines (${errorAndWarnEntries.length} WARN/ERROR lines). Captured at ${capturedAt}.`,
    schema:
      "JSON object: {capturedAt, host, container, totalLines, errorAndWarnCount, errorAndWarnEntries: [{lineNumber, raw}], entries: [{lineNumber, raw}]}",
    annotations: { environment: "testnet", service: "turq-server", stream: "logs" },
    data: {
      capturedAt,
      host: opts.vpsHost,
      container: "turq-server",
      totalLines: entries.length,
      errorAndWarnCount: errorAndWarnEntries.length,
      errorAndWarnEntries,
      entries,
    },
  };
}

function collectSqlite(opts, capturedAt) {
  let dbSource = "";
  let parsed = null;
  if (!opts.noSsh) {
    dbSource = `${opts.vpsHost}:/opt/turq-wallet/data/turq.db`;
    const res = spawnSync(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        opts.vpsHost,
        "/usr/bin/python3 - /opt/turq-wallet/data/turq.db",
      ],
      {
        input: PYTHON_SQLITE_COLLECTOR,
        encoding: "utf8",
        shell: false,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    if (res.status !== 0) {
      throw new Error(
        `Failed to query SQLite on ${opts.vpsHost}: ${(res.stderr || res.stdout || "").trim()}`,
      );
    }
    parsed = JSON.parse((res.stdout || "").trim());
  } else {
    const localDb = path.join(REPO_ROOT, "data", "turq.db");
    dbSource = localDb;
    if (!existsSync(localDb)) {
      return {
        context: {
          dataSource: "turq-sqlite-operational",
          description: `turq-server SQLite snapshot unavailable locally (missing data/turq.db with --no-ssh). Captured at ${capturedAt}.`,
          schema:
            "JSON object: {capturedAt, dbSource, tableCounts, approvalStatusCounts, pairingStatusCounts, wallets: [...], pairingSessions: [...], scopedTokens: [...], approvalRequests: [...], activityLog: [...]}",
          annotations: { environment: "testnet", service: "turq-server", stream: "sqlite" },
          data: {
            capturedAt,
            dbSource,
            skipped: true,
            reason: "local data/turq.db not found",
            tableCounts: {},
            approvalStatusCounts: {},
            pairingStatusCounts: {},
            wallets: [],
            pairingSessions: [],
            scopedTokens: [],
            approvalRequests: [],
            activityLog: [],
          },
        },
        discoveredWallets: [],
      };
    }
    const res = spawnSync("python3", ["-", localDb], {
      input: PYTHON_SQLITE_COLLECTOR,
      encoding: "utf8",
      shell: false,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (res.status !== 0) {
      throw new Error(
        `Failed to query local SQLite database: ${(res.stderr || res.stdout || "").trim()}`,
      );
    }
    parsed = JSON.parse((res.stdout || "").trim());
  }

  const tc = parsed.tableCounts || {};
  const discoveredWallets = Array.isArray(parsed.wallets)
    ? parsed.wallets
        .map((w) => w.c_address)
        .filter((a) => typeof a === "string" && a.startsWith("C"))
    : [];

  return {
    context: {
      dataSource: "turq-sqlite-operational",
      description: `turq-server SQLite database snapshot (turq.db, read-only). ${tc.wallets ?? 0} wallets, ${tc.pairing_sessions ?? 0} pairing sessions, ${tc.scoped_tokens ?? 0} scoped tokens, ${tc.approval_requests ?? 0} approval requests, ${tc.activity_log ?? 0} activity log records. Captured at ${capturedAt}.`,
      schema:
        "JSON object: {capturedAt, dbSource, tableCounts, approvalStatusCounts, pairingStatusCounts, wallets: [...], pairingSessions: [...], scopedTokens: [...], approvalRequests: [...], activityLog: [...]}",
      annotations: { environment: "testnet", service: "turq-server", stream: "sqlite" },
      data: {
        capturedAt,
        dbSource,
        ...parsed,
      },
    },
    discoveredWallets,
  };
}

async function fetchJsonTimed(url) {
  const started = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const latencyMs = Date.now() - started;
    const text = await response.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text.slice(0, 500) };
    }
    return { url, status: response.status, ok: response.ok, latencyMs, payload };
  } catch (err) {
    return {
      url,
      status: 0,
      ok: false,
      latencyMs: Date.now() - started,
      payload: { error: String(err) },
    };
  }
}

async function collectOnchain(opts, capturedAt, discoveredWallets) {
  const [primaryHealth, backupHealth] = await Promise.all([
    fetchJsonTimed(`${opts.apiUrl}/api/v1/health`),
    fetchJsonTimed(`${opts.backupApiUrl}/api/v1/health`),
  ]);

  const seen = new Set();
  const targetAccounts = [];
  for (const addr of [...opts.accounts, ...discoveredWallets]) {
    if (typeof addr === "string" && addr.startsWith("C") && !seen.has(addr)) {
      seen.add(addr);
      targetAccounts.push(addr);
      if (targetAccounts.length >= 5) break;
    }
  }

  const accounts = await Promise.all(
    targetAccounts.map(async (cAddress) => {
      const [snapshotRes, activityRes] = await Promise.all([
        fetchJsonTimed(`${opts.apiUrl}/api/v1/accounts/${cAddress}`),
        fetchJsonTimed(`${opts.apiUrl}/api/v1/accounts/${cAddress}/activity`),
      ]);
      const rawSnapshot = snapshotRes.payload;
      let snapshot = rawSnapshot;
      if (
        rawSnapshot &&
        typeof rawSnapshot === "object" &&
        typeof rawSnapshot.ml_dsa_public_key_hex === "string"
      ) {
        const { ml_dsa_public_key_hex: pkHex, ...rest } = rawSnapshot;
        snapshot = {
          ...rest,
          ml_dsa_pk_prefix: pkHex.slice(0, 16),
          ml_dsa_pk_bytes: pkHex.length / 2,
        };
      }
      const items = Array.isArray(activityRes.payload?.items) ? activityRes.payload.items : [];
      return {
        c_address: cAddress,
        snapshotStatus: snapshotRes.status,
        snapshot,
        activityStatus: activityRes.status,
        activityCount: items.length,
        activityItems: items,
      };
    }),
  );

  const latestLedger = primaryHealth.payload?.latest_ledger ?? "unknown";
  return {
    dataSource: "turq-testnet-onchain",
    description: `Turq relayer health and Stellar Protocol 30 Testnet Smart Account snapshots and unified activity records for ${accounts.length} accounts. Latest ledger ${latestLedger}. Captured at ${capturedAt}.`,
    schema:
      "JSON object: {capturedAt, primaryHealth: {url, status, ok, latencyMs, payload}, backupHealth: {url, status, ok, latencyMs, payload}, accounts: [{c_address, snapshotStatus, snapshot, activityStatus, activityCount, activityItems: [...]}]}",
    annotations: {
      environment: "testnet",
      network: "stellar:testnet",
      protocol: "30",
      stream: "onchain",
    },
    data: {
      capturedAt,
      primaryHealth,
      backupHealth,
      accounts,
    },
  };
}

function parseWebE2eReportFile(reportPath) {
  const relPath = path.relative(REPO_ROOT, reportPath).replaceAll("\\", "/");
  try {
    const rawReport = JSON.parse(readFileSync(reportPath, "utf8"));
    const run = rawReport?.run;
    if (run && typeof run === "object") {
      return {
        schemaVersion: rawReport.schemaVersion ?? null,
        id: run.id ?? null,
        status: run.status ?? null,
        exitCode: run.exitCode ?? null,
        startedAt: run.startedAt ?? null,
        finishedAt: run.finishedAt ?? null,
        durationMs: run.durationMs ?? null,
        vcs: run.vcs ?? null,
        summary: run.summary ?? null,
        errors: Array.isArray(run.errors) ? run.errors : [],
        results: Array.isArray(run.results)
          ? run.results.map((r) => {
              const lastAttempt =
                Array.isArray(r.attempts) && r.attempts.length > 0
                  ? r.attempts[r.attempts.length - 1]
                  : null;
              return {
                titlePath: r.titlePath ?? null,
                file: r.file ?? null,
                status: r.status ?? null,
                durationMs: lastAttempt?.durationMs ?? null,
                error: lastAttempt?.error?.message ?? lastAttempt?.error ?? null,
              };
            })
          : [],
      };
    }
    return rawReport;
  } catch {
    return { error: `failed to parse ${relPath}` };
  }
}

function collectLocalWebE2eReport() {
  const e2eDir = path.join(REPO_ROOT, "apps", "web", ".e2e");
  const splitReportPaths = {
    parallel: path.join(e2eDir, "parallel", "report.json"),
    recovery: path.join(e2eDir, "recovery", "report.json"),
  };
  const passes = {};
  for (const [passName, reportPath] of Object.entries(splitReportPaths)) {
    if (existsSync(reportPath)) {
      passes[passName] = parseWebE2eReportFile(reportPath);
    }
  }
  if (Object.keys(passes).length > 0) {
    return {
      mode: "split",
      passes,
    };
  }
  const legacyReportPath = path.join(e2eDir, "report.json");
  if (existsSync(legacyReportPath)) {
    return parseWebE2eReportFile(legacyReportPath);
  }
  return null;
}

function collectCi(capturedAt) {
  const runsRes = spawnSync(
    "gh",
    [
      "run",
      "list",
      "--repo",
      DEFAULT_REPO,
      "--limit",
      "20",
      "--json",
      "databaseId,workflowName,displayTitle,event,headBranch,headSha,status,conclusion,createdAt,updatedAt,url",
    ],
    { encoding: "utf8", shell: false, maxBuffer: 4 * 1024 * 1024 },
  );
  const workflowRuns =
    runsRes.status === 0 && runsRes.stdout.trim() ? JSON.parse(runsRes.stdout.trim()) : [];

  const relRes = spawnSync(
    "gh",
    [
      "release",
      "view",
      "--repo",
      DEFAULT_REPO,
      "--json",
      "tagName,name,publishedAt,isDraft,isPrerelease,url,assets",
    ],
    { encoding: "utf8", shell: false, maxBuffer: 2 * 1024 * 1024 },
  );
  let latestRelease = null;
  if (relRes.status === 0 && relRes.stdout.trim()) {
    const rawRel = JSON.parse(relRes.stdout.trim());
    latestRelease = {
      tagName: rawRel.tagName,
      name: rawRel.name,
      publishedAt: rawRel.publishedAt,
      isDraft: rawRel.isDraft,
      isPrerelease: rawRel.isPrerelease,
      url: rawRel.url,
      assets: Array.isArray(rawRel.assets)
        ? rawRel.assets.map((a) => ({
            name: a.name,
            size: a.size,
            downloadCount: a.downloadCount,
          }))
        : [],
    };
  }

  const localWebE2eReport = collectLocalWebE2eReport();

  return {
    dataSource: "turq-ci-e2e-telemetry",
    description: `GitHub Actions CI and Release run history (${workflowRuns.length} latest runs), latest release asset metadata, and local E2E report for ${DEFAULT_REPO}. Captured at ${capturedAt}.`,
    schema:
      "JSON object: {capturedAt, repository, workflowRuns: [...], latestRelease: {tagName, name, publishedAt, isDraft, isPrerelease, url, assets: [{name, size, downloadCount}]}, localWebE2eReport}",
    annotations: { repository: DEFAULT_REPO, stream: "ci-e2e" },
    data: {
      capturedAt,
      repository: DEFAULT_REPO,
      workflowRuns,
      latestRelease,
      localWebE2eReport,
    },
  };
}

function sendContext(runner, opts, state, streamKey, payload, createSchema, editSchema) {
  if (opts.expireDays !== null) {
    payload.expireTime = new Date(Date.now() + opts.expireDays * 86_400_000).toISOString();
  }
  const { serialized, bytes } = validatePayloadAgainstSchema(
    streamKey,
    payload,
    createSchema,
    editSchema,
  );

  if (process.platform === "win32" && serialized.length > 28_000) {
    console.warn(
      `[${streamKey}] WARNING: payload is ${serialized.length} chars; Windows CreateProcessW limits command lines near 32,767 chars.`,
    );
  }
  const savedId = opts.mode === "rolling" ? state.contexts[streamKey]?.contextId : null;
  const baseArgs = ["-w", opts.workspace, "--format", "json"];
  if (opts.dryRun) baseArgs.push("--dry-run");

  if (savedId) {
    const editRes = runStitch(runner, [
      "edit",
      "context",
      savedId,
      ...baseArgs,
      "--json",
      serialized,
    ]);
    if (editRes.status === 0) {
      console.log(
        `[${streamKey}] ${opts.dryRun ? "DRY-RUN EDIT" : "UPDATED"} context ${savedId} (${bytes} bytes)`,
      );
      if (!opts.dryRun) {
        state.contexts[streamKey] = {
          contextId: savedId,
          dataSource: payload.dataSource,
          updatedAt: new Date().toISOString(),
          bytes,
        };
      }
      return;
    }
    if (editRes.status !== 0 && !isNotFoundResponse(editRes)) {
      const detail = editRes.error?.message || editRes.stderr || editRes.stdout || "unknown error";
      throw new Error(
        `[${streamKey}] stitch edit context ${savedId} failed (exit ${editRes.status}): ${detail}`,
      );
    }
    console.warn(
      `[${streamKey}] Saved context ${savedId} was not found remotely; creating a new one.`,
    );
  }

  const createRes = runStitch(runner, ["create", "context", ...baseArgs, "--json", serialized]);
  if (createRes.status !== 0) {
    const detail =
      createRes.error?.message || createRes.stderr || createRes.stdout || "unknown error";
    throw new Error(
      `[${streamKey}] stitch create context failed (exit ${createRes.status}): ${detail}`,
    );
  }
  const createdId = opts.dryRun ? null : extractContextId(createRes.json);
  if (opts.dryRun) {
    console.log(`[${streamKey}] DRY-RUN CREATE OK (${bytes} bytes)`);
  } else {
    console.log(
      `[${streamKey}] CREATED context ${createdId || "(id omitted in response)"} (${bytes} bytes)`,
    );
    if (createdId) {
      state.contexts[streamKey] = {
        contextId: createdId,
        dataSource: payload.dataSource,
        updatedAt: new Date().toISOString(),
        bytes,
      };
    }
  }
}

function syncDocs(runner, opts, state) {
  for (const doc of DOC_FILES) {
    const absPath = path.join(REPO_ROOT, doc.path);
    if (!existsSync(absPath)) {
      console.warn(`[docs:${doc.path}] Skipping missing file.`);
      continue;
    }
    const hash = sha256File(absPath);
    const prev = state.docs[doc.path];
    if (!opts.dryRun && !opts.forceDocs && opts.mode === "rolling" && prev?.sha256 === hash) {
      console.log(`[docs:${doc.path}] Unchanged (sha256 ${hash.slice(0, 12)}), skipped.`);
      continue;
    }

    const args = [
      "upload",
      "file",
      doc.path,
      "-w",
      opts.workspace,
      "--name",
      doc.path,
      "--description",
      doc.description,
      "--format",
      "json",
    ];
    if (opts.dryRun) args.push("--dry-run");
    const res = runStitch(runner, args);
    if (res.status !== 0) {
      throw new Error(
        `[docs:${doc.path}] stitch upload file failed (exit ${res.status}): ${res.stderr || res.stdout}`,
      );
    }
    if (opts.dryRun) {
      console.log(`[docs:${doc.path}] DRY-RUN UPLOAD OK (${hash.slice(0, 12)})`);
    } else {
      const ctxId = extractContextId(res.json);
      console.log(
        `[docs:${doc.path}] UPLOADED ${ctxId ? `(${ctxId})` : ""} (${hash.slice(0, 12)})`,
      );
      state.docs[doc.path] = {
        sha256: hash,
        contextId: ctxId,
        uploadedAt: new Date().toISOString(),
      };
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (!opts.workspace) {
    throw new Error(
      "Missing workspace ID. Set STITCH_WORKSPACE, pass --workspace <id>, or run `stitch config set workspace <id>`.",
    );
  }

  const runner = resolveStitchRunner();
  const createSchemaRes = runStitch(runner, ["create", "context", "--schema"]);
  const editSchemaRes = runStitch(runner, ["edit", "context", "--schema"]);
  if (createSchemaRes.status !== 0 || !createSchemaRes.json) {
    throw new Error(
      `Failed to fetch create context schema: ${createSchemaRes.stderr || createSchemaRes.stdout}`,
    );
  }
  if (editSchemaRes.status !== 0 || !editSchemaRes.json) {
    throw new Error(
      `Failed to fetch edit context schema: ${editSchemaRes.stderr || editSchemaRes.stdout}`,
    );
  }

  const state = loadState();
  const capturedAt = new Date().toISOString();
  let discoveredWallets = [];

  if (opts.streams.has("logs")) {
    const payload = collectLogs(opts, capturedAt);
    sendContext(runner, opts, state, "logs", payload, createSchemaRes.json, editSchemaRes.json);
  }

  if (opts.streams.has("sqlite")) {
    const { context, discoveredWallets: wallets } = collectSqlite(opts, capturedAt);
    discoveredWallets = wallets;
    sendContext(runner, opts, state, "sqlite", context, createSchemaRes.json, editSchemaRes.json);
  }

  if (opts.streams.has("onchain")) {
    const payload = await collectOnchain(opts, capturedAt, discoveredWallets);
    sendContext(runner, opts, state, "onchain", payload, createSchemaRes.json, editSchemaRes.json);
  }

  if (opts.streams.has("ci")) {
    const payload = collectCi(capturedAt);
    sendContext(runner, opts, state, "ci", payload, createSchemaRes.json, editSchemaRes.json);
  }

  if (opts.streams.has("docs")) {
    syncDocs(runner, opts, state);
  }

  if (!opts.dryRun) {
    saveState(state);
    console.log(`Saved Stitch Loop sync state to ${path.relative(REPO_ROOT, STATE_FILE)}.`);
  }
  console.log(
    `Stitch Loop sync complete (workspace=${opts.workspace}, mode=${opts.mode}, dryRun=${opts.dryRun}).`,
  );
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
