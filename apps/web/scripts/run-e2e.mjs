#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

const WEB_DIR = path.resolve(import.meta.dirname, "..");
const PNPM_BIN = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const VALUE_FLAGS = new Set([
  "--config",
  "--target",
  "--tag",
  "--tag-mode",
  "--exclude-tag",
  "--grep",
  "--grep-invert",
  "--changed-since",
  "--shard",
  "--device",
  "--agent",
  "--workers",
  "--retries",
  "--action-timeout",
  "--assertion-timeout",
  "--max-failures",
  "--max-duration",
  "--repeat-each",
  "--reporter",
  "--output",
  "--cache-dir",
  "--timings",
]);

const OPTIONAL_VALUE_FLAGS = new Set(["--trace", "--video"]);

const rawArgs = process.argv.slice(2);
const extraArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;

function hasCustomSelectionOrOutput(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (
      arg === "--tag" ||
      arg.startsWith("--tag=") ||
      arg === "--exclude-tag" ||
      arg.startsWith("--exclude-tag=") ||
      arg === "--output" ||
      arg.startsWith("--output=") ||
      arg === "--last-failed"
    ) {
      return true;
    }
    if (VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (OPTIONAL_VALUE_FLAGS.has(arg)) {
      const next = args[i + 1];
      if (next && !next.startsWith("-")) {
        i += 1;
      }
      continue;
    }
    if (!arg.startsWith("-")) {
      return true;
    }
  }
  return false;
}

function stripWorkersFlag(args) {
  const result = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--workers") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--workers=")) {
      continue;
    }
    result.push(arg);
  }
  return result;
}

function hasWorkersFlag(args) {
  return args.some((arg) => arg === "--workers" || arg.startsWith("--workers="));
}

function runE2e(args) {
  const res = spawnSync(PNPM_BIN, ["exec", "e2e", "run", ...args], {
    cwd: WEB_DIR,
    stdio: "inherit",
  });
  if (res.error) {
    throw res.error;
  }
  return res.status ?? 1;
}

if (hasCustomSelectionOrOutput(extraArgs)) {
  process.exit(runE2e(extraArgs));
}

const parallelArgs = [
  "--exclude-tag",
  "recovery",
  ...(hasWorkersFlag(extraArgs) ? [] : ["--workers", "2"]),
  "--output",
  ".e2e/parallel",
  ...extraArgs,
];

const recoveryArgs = [
  "--tag",
  "recovery",
  "--workers",
  "1",
  "--output",
  ".e2e/recovery",
  ...stripWorkersFlag(extraArgs),
];

console.log("[e2e] Pass 1/2: Running stateless E2E suites in parallel (.e2e/parallel)...");
const parallelStatus = runE2e(parallelArgs);

console.log("[e2e] Pass 2/2: Running isolated recovery E2E suite (.e2e/recovery)...");
const recoveryStatus = runE2e(recoveryArgs);

process.exit(parallelStatus !== 0 ? parallelStatus : recoveryStatus);
