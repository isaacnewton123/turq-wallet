#!/usr/bin/env node
/**
 * Microsoft Edge Add-ons Publish API v1.1 automation script.
 *
 * Uses only Node.js built-in modules (Node 20+ global fetch).
 * Implements the 4-step v1.1 workflow:
 *   1. POST /v1/products/{productID}/submissions/draft/package (application/zip)
 *   2. GET  /v1/products/{productID}/submissions/draft/package/operations/{operationID}
 *   3. POST /v1/products/{productID}/submissions (application/json: { notes })
 *   4. GET  /v1/products/{productID}/submissions/operations/{operationID}
 *
 * Required environment variables for live submission:
 *   EDGE_PRODUCT_ID   Product ID GUID from Partner Center -> Microsoft Edge -> Overview
 *   EDGE_CLIENT_ID    Client ID from Partner Center -> Microsoft Edge -> Publish API
 *   EDGE_API_KEY      API Key from Partner Center -> Microsoft Edge -> Publish API
 *
 * Usage:
 *   node scripts/publish-edge-addon.mjs --zip <path> [--version X.Y.Z] [--notes "..."] [--dry-run]
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_API_BASE_URL = "https://api.addons.microsoftedge.microsoft.com";
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MAX_TRANSIENT_RETRIES = 3;
const ZIP_MAGIC_BYTES = [0x50, 0x4b, 0x03, 0x04];

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export function redactSecrets(text, secrets = []) {
  let sanitized = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  return sanitized;
}

export function extractOperationId(locationHeader) {
  if (typeof locationHeader !== "string") {
    throw new Error("Microsoft Edge Publish API response is missing a Location header.");
  }
  const trimmed = locationHeader.trim();
  if (!trimmed) {
    throw new Error("Microsoft Edge Publish API returned an empty Location header.");
  }
  const withoutQuery = trimmed.split("?")[0].split("#")[0].replace(/\/+$/, "");
  const segments = withoutQuery.split("/").filter(Boolean);
  const opId = segments[segments.length - 1];
  if (!opId) {
    throw new Error(`Could not extract operation ID from Location header: ${trimmed}`);
  }
  return opId;
}

function parsePositiveInteger(raw, flagName) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${flagName} must be a positive integer (received: ${raw}).`);
  }
  return num;
}

function parseArgs(argv) {
  const opts = {
    zipPath: null,
    version: null,
    notes: null,
    apiBaseUrl: process.env.EDGE_PUBLISH_API_BASE_URL || DEFAULT_API_BASE_URL,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--zip") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --zip");
      opts.zipPath = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--version") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --version");
      opts.version = argv[i + 1].trim();
      i += 1;
    } else if (arg === "--notes") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --notes");
      opts.notes = argv[i + 1];
      i += 1;
    } else if (arg === "--api-base-url") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --api-base-url");
      opts.apiBaseUrl = argv[i + 1].trim();
      i += 1;
    } else if (arg === "--poll-interval-ms") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --poll-interval-ms");
      opts.pollIntervalMs = parsePositiveInteger(argv[i + 1], "--poll-interval-ms");
      i += 1;
    } else if (arg === "--timeout-ms") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --timeout-ms");
      opts.timeoutMs = parsePositiveInteger(argv[i + 1], "--timeout-ms");
      i += 1;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/publish-edge-addon.mjs --zip <path> [--version X.Y.Z] [--notes <text>] [--api-base-url <url>] [--poll-interval-ms <ms>] [--timeout-ms <ms>] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function validateApiBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Microsoft Edge Publish API base URL: ${rawUrl}`);
  }
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error(
      `Microsoft Edge Publish API base URL must use https: (got ${parsed.protocol}//${parsed.hostname}).`,
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function validateZipArchive(zipPath) {
  if (!zipPath) {
    throw new Error("Missing required --zip <path> argument.");
  }
  if (!fs.existsSync(zipPath)) {
    throw new Error(`Edge package archive not found: ${zipPath}`);
  }
  const stat = fs.statSync(zipPath);
  if (!stat.isFile()) {
    throw new Error(`Edge package path is not a regular file: ${zipPath}`);
  }
  if (stat.size === 0) {
    throw new Error(`Edge package archive is empty: ${zipPath}`);
  }
  const data = fs.readFileSync(zipPath);
  if (
    data.length < ZIP_MAGIC_BYTES.length ||
    !ZIP_MAGIC_BYTES.every((byte, idx) => data[idx] === byte)
  ) {
    throw new Error(`Edge package archive is not a valid ZIP file (bad magic header): ${zipPath}`);
  }
  return data;
}

function validateCredentials({ productId, clientId, apiKey, dryRun }) {
  const cleanProductId = typeof productId === "string" ? productId.trim() : "";
  const cleanClientId = typeof clientId === "string" ? clientId.trim() : "";
  const cleanApiKey = typeof apiKey === "string" ? apiKey.trim() : "";

  const missing = [];
  if (!cleanProductId) missing.push("EDGE_PRODUCT_ID");
  if (!cleanClientId) missing.push("EDGE_CLIENT_ID");
  if (!cleanApiKey) missing.push("EDGE_API_KEY");

  if (!dryRun && missing.length > 0) {
    throw new Error(
      `Missing required Microsoft Edge Add-ons Publish API v1.1 environment variable(s): ${missing.join(", ")}.`,
    );
  }

  if (cleanProductId && /\s/.test(cleanProductId)) {
    throw new Error("EDGE_PRODUCT_ID must not contain whitespace or newlines.");
  }
  if (cleanClientId && /\s/.test(cleanClientId)) {
    throw new Error("EDGE_CLIENT_ID must not contain whitespace or newlines.");
  }
  if (cleanApiKey && /\s/.test(cleanApiKey)) {
    throw new Error("EDGE_API_KEY must not contain whitespace or newlines.");
  }

  return {
    productId: cleanProductId,
    clientId: cleanClientId,
    apiKey: cleanApiKey,
    missing,
  };
}

function parseRetryAfterMs(headerValue, fallbackMs) {
  if (!headerValue) return fallbackMs;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 30_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 30_000));
  }
  return fallbackMs;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatOperationFailure(stage, payload, secrets) {
  const errorCode =
    payload && typeof payload.errorCode === "string" && payload.errorCode
      ? payload.errorCode
      : "UnknownError";
  const message =
    payload && typeof payload.message === "string" && payload.message
      ? payload.message
      : "Microsoft Edge Add-ons reported a failed operation.";
  const details =
    payload && Array.isArray(payload.errors) && payload.errors.length > 0
      ? ` Details: ${JSON.stringify(payload.errors)}`
      : "";
  const hint =
    errorCode === "InProgressSubmission"
      ? " Hint: Wait for the existing submission in Microsoft Partner Center to finish certification review before submitting again."
      : "";
  return redactSecrets(
    `Microsoft Edge ${stage} failed (${errorCode}): ${message}${details}${hint}`,
    secrets,
  );
}

async function fetchWithRetry({
  url,
  init,
  fetchImpl,
  sleepImpl,
  retryBaseDelayMs,
  secrets,
  label,
}) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
        const delayMs = parseRetryAfterMs(
          response.headers.get("retry-after"),
          retryBaseDelayMs * 2 ** (attempt - 1),
        );
        await sleepImpl(delayMs);
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < MAX_TRANSIENT_RETRIES) {
        await sleepImpl(retryBaseDelayMs * 2 ** (attempt - 1));
        continue;
      }
    }
  }
  const errMsg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(redactSecrets(`${label} failed after retries: ${errMsg}`, secrets));
}

async function pollOperation({
  url,
  headers,
  stage,
  pollIntervalMs,
  timeoutMs,
  fetchImpl,
  sleepImpl,
  nowImpl,
  retryBaseDelayMs,
  secrets,
  logger,
}) {
  const deadline = nowImpl() + timeoutMs;
  while (true) {
    const response = await fetchWithRetry({
      url,
      init: { method: "GET", headers },
      fetchImpl,
      sleepImpl,
      retryBaseDelayMs,
      secrets,
      label: `Polling Microsoft Edge ${stage}`,
    });

    const rawText = await response.text();
    let payload = null;
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = null;
      }
    }

    if (response.status !== 200 && response.status !== 202) {
      throw new Error(
        redactSecrets(
          `Polling Microsoft Edge ${stage} returned HTTP ${response.status}: ${rawText || response.statusText}`,
          secrets,
        ),
      );
    }

    const status = payload && typeof payload.status === "string" ? payload.status : null;
    if (status === "Succeeded") {
      logger(`Microsoft Edge ${stage} succeeded.`);
      return payload;
    }
    if (status === "Failed") {
      throw new Error(formatOperationFailure(stage, payload, secrets));
    }

    if (nowImpl() >= deadline) {
      throw new Error(
        redactSecrets(
          `Timed out after ${timeoutMs}ms waiting for Microsoft Edge ${stage} to finish (last status: ${status ?? `HTTP ${response.status}`}).`,
          secrets,
        ),
      );
    }

    await sleepImpl(pollIntervalMs);
  }
}

export async function publishEdgeAddon({
  zipPath,
  version = null,
  notes = null,
  apiBaseUrl = DEFAULT_API_BASE_URL,
  productId = process.env.EDGE_PRODUCT_ID,
  clientId = process.env.EDGE_CLIENT_ID,
  apiKey = process.env.EDGE_API_KEY,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryBaseDelayMs = 1_000,
  dryRun = false,
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  nowImpl = Date.now,
  logger = (line) => console.log(line),
}) {
  if (version !== null && !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Invalid --version "${version}"; expected semver X.Y.Z.`);
  }

  const normalizedBaseUrl = validateApiBaseUrl(apiBaseUrl);
  const zipBytes = validateZipArchive(zipPath);
  const creds = validateCredentials({ productId, clientId, apiKey, dryRun });
  const secrets = [creds.apiKey, creds.clientId].filter(Boolean);
  const submissionNotes =
    notes && notes.trim()
      ? notes.trim()
      : version
        ? `Automated release submission for Turq Wallet v${version}.`
        : "Automated release submission for Turq Wallet.";

  if (dryRun) {
    const credentialStatus =
      creds.missing.length === 0
        ? "all 3 EDGE_* credentials present"
        : `missing ${creds.missing.join(", ")} (skipped in --dry-run)`;
    logger(
      redactSecrets(
        `[dry-run] Validated Edge ZIP archive ${zipPath} (${zipBytes.length} bytes), API base ${normalizedBaseUrl}, ${credentialStatus}.`,
        secrets,
      ),
    );
    return {
      dryRun: true,
      zipPath,
      zipSizeBytes: zipBytes.length,
      version,
      notes: submissionNotes,
    };
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Global fetch is unavailable; run with Node.js 20+.");
  }

  const authHeaders = {
    Authorization: `ApiKey ${creds.apiKey}`,
    "X-ClientID": creds.clientId,
  };
  const encodedProductId = encodeURIComponent(creds.productId);

  // Step 1: Upload draft package ZIP
  logger(
    redactSecrets(
      `Uploading Edge package ${path.basename(zipPath)} (${zipBytes.length} bytes)...`,
      secrets,
    ),
  );
  const uploadUrl = `${normalizedBaseUrl}/v1/products/${encodedProductId}/submissions/draft/package`;
  const uploadRes = await fetchWithRetry({
    url: uploadUrl,
    init: {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/zip",
      },
      body: zipBytes,
    },
    fetchImpl,
    sleepImpl,
    retryBaseDelayMs,
    secrets,
    label: "Uploading Microsoft Edge draft package",
  });

  if (uploadRes.status !== 202 && uploadRes.status !== 200 && uploadRes.status !== 201) {
    const errBody = await uploadRes.text();
    throw new Error(
      redactSecrets(
        `Microsoft Edge draft package upload returned HTTP ${uploadRes.status}: ${errBody || uploadRes.statusText}`,
        secrets,
      ),
    );
  }

  const uploadOperationId = extractOperationId(uploadRes.headers.get("location"));
  logger(`Package upload accepted (operation: ${uploadOperationId}). Polling status...`);

  // Step 2: Poll draft package upload operation
  const uploadOpUrl = `${normalizedBaseUrl}/v1/products/${encodedProductId}/submissions/draft/package/operations/${encodeURIComponent(uploadOperationId)}`;
  await pollOperation({
    url: uploadOpUrl,
    headers: authHeaders,
    stage: "package upload",
    pollIntervalMs,
    timeoutMs,
    fetchImpl,
    sleepImpl,
    nowImpl,
    retryBaseDelayMs,
    secrets,
    logger,
  });

  // Step 3: Publish draft submission
  logger("Publishing draft submission to Microsoft Edge Add-ons...");
  const publishUrl = `${normalizedBaseUrl}/v1/products/${encodedProductId}/submissions`;
  const publishRes = await fetchWithRetry({
    url: publishUrl,
    init: {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notes: submissionNotes }),
    },
    fetchImpl,
    sleepImpl,
    retryBaseDelayMs,
    secrets,
    label: "Submitting Microsoft Edge draft",
  });

  if (publishRes.status !== 202 && publishRes.status !== 200 && publishRes.status !== 201) {
    const errBody = await publishRes.text();
    throw new Error(
      redactSecrets(
        `Microsoft Edge submission publish returned HTTP ${publishRes.status}: ${errBody || publishRes.statusText}`,
        secrets,
      ),
    );
  }

  const publishOperationId = extractOperationId(publishRes.headers.get("location"));
  logger(`Submission publish accepted (operation: ${publishOperationId}). Polling status...`);

  // Step 4: Poll submission publish operation
  const publishOpUrl = `${normalizedBaseUrl}/v1/products/${encodedProductId}/submissions/operations/${encodeURIComponent(publishOperationId)}`;
  await pollOperation({
    url: publishOpUrl,
    headers: authHeaders,
    stage: "submission publish",
    pollIntervalMs,
    timeoutMs,
    fetchImpl,
    sleepImpl,
    nowImpl,
    retryBaseDelayMs,
    secrets,
    logger,
  });

  return {
    dryRun: false,
    productId: creds.productId,
    uploadOperationId,
    publishOperationId,
    version,
    notes: submissionNotes,
  };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename;

if (isDirectExecution) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    await publishEdgeAddon(opts);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    console.error(redactSecrets(rawMsg, [process.env.EDGE_API_KEY, process.env.EDGE_CLIENT_ID]));
    process.exit(1);
  }
}
