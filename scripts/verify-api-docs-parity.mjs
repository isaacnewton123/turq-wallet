#!/usr/bin/env node
/**
 * Read-only REST API documentation & OpenAPI parity check for Turq Wallet.
 *
 * Uses only Node.js built-in modules so it can run in lightweight CI jobs
 * without `pnpm install` overhead.
 *
 * Verifies parity between Rust crates (`crates/turq-crypto`, `crates/turq-server`,
 * `crates/turq-types`) and Mintlify API docs (`mintlify/openapi.yaml`,
 * `mintlify/api-reference.mdx`):
 * 1. Admin proof signing constants and two-step `compute_offchain_message_digest` flow.
 * 2. `AccountInfoResponse` (`max_per_tx_stroops`) naming in docs and OpenAPI.
 * 3. Live `AppError` code coverage across 400/401/403/404/409/422 responses.
 * 4. `PollPairingResponse` omission semantics (no `nullable: true`, no `raw_token` null wording).
 * 5. `ApprovalItemResponse` required non-null `ml_dsa_pk_hex` and `network_passphrase`.
 * 6. `DappCategory` enum, `DappArgSpec`, `DappMethodSpec`, and `DappEntry` schemas and
 *    `DappsResponse` nullability/reference parity (`crates/turq-types/src/dapps.rs`).
 * 7. `StartPairingRequest` `client_type` maxLength and `requested_ttl_seconds` bounds.
 * 8. `ClassicAuditReport`, `AssetAuditEntry`, `BlockingReasonDetail`, and `AssetFlags` required keys.
 * 9. `GET /api/v1/approvals/{target}` `limit` default value.
 * 10. `ApprovalSummary` schema fields, `GET /api/v1/approvals/{target}` schema reference, and
 *     projected summary wording in `mintlify/api-reference.mdx`.
 * 11. `CLIENT_XDR_LIMITS` (depth & byte cap, HTTP 400 `INVALID_INPUT`) in `sponsorTx` and
 *     `submitApproval`.
 * 12. `sep41_amount_arg_index` and `sep41_recipient_arg_index` SEP-41 method and `allowed_recipients`
 *     coverage across MCP policy & setup docs.
 * 13. `mintlify/skill.md` frontmatter `metadata.version` parity with `apps/extension/package.json`.
 * 14. `TURQ_MCP_*` env defaults (`crates/turq-server/src/config.rs`) and `MCP_MAX_REQUEST_BODY_BYTES`
 *     (`crates/turq-server/src/mcp.rs`) parity across `.env.example`, `docs/mcp-protocol.md`,
 *     `mintlify/api-reference.mdx`, `mintlify/mcp-tools-reference.mdx`, and
 *     `mintlify/agent-mcp-setup.mdx`.
 * 15. `TURQ_PUBLIC_RPC_*` and `TURQ_HEALTH_CACHE_TTL_SECS` env defaults
 *     (`crates/turq-server/src/config.rs`), `"429"` (`#/components/responses/TooManyRequests`) on
 *     all six public RPC-proxying OpenAPI operations, and preflight/cache/test parity across
 *     `.env.example`, `mintlify/openapi.yaml`, `mintlify/api-reference.mdx`,
 *     `docs/architecture.md`, `docs/security-and-testing.md`, and `README.md`.
 * 16. `TURQ_ADMIN_AUTH_IP_HOURLY_LIMIT` and `TURQ_ADMIN_AUTH_GLOBAL_HOURLY_LIMIT` env defaults
 *     (`crates/turq-server/src/config.rs`), `"429"` (`#/components/responses/TooManyRequests`) and
 *     `check_admin_auth` rate-limit parity on all 12 admin and sponsor OpenAPI operations, and
 *     doc/test parity across `.env.example`, `mintlify/openapi.yaml`, `mintlify/api-reference.mdx`,
 *     `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, and
 *     `mintlify/post-quantum-security.mdx`.
 * 17. `TokenLifecycleStatus` enum values and `ScopedTokenSummary` fields
 *     (`crates/turq-server/src/db.rs`) parity with `mintlify/openapi.yaml`, plus expired-token and
 *     `status` coverage on `GET /api/v1/tokens/{target}` across `mintlify/openapi.yaml`,
 *     `mintlify/api-reference.mdx`, and `docs/architecture.md`.
 * 18. `ErrorBody` fields and `skip_serializing_if = "Option::is_none"` omission semantics
 *     (`crates/turq-server/src/error.rs`) parity with `mintlify/openapi.yaml`.
 * 19. `deployAccount` (`403`/`409`) and `fundAccount` (`403`) OpenAPI error responses.
 * 20. `TURQ_PREPARE_*` and `TURQ_PAIRING_*` hourly rate limits across `.env.example`,
 *     `mintlify/openapi.yaml`, `mintlify/api-reference.mdx`, and `docs/architecture.md`.
 * 21. `turq-agent-demo` CLI `--flag` match arms (`crates/turq-agent-demo/src/lib.rs`) parity
 *     across `README.md`, `AGENTS.md`, `docs/mcp-protocol.md`, and `mintlify/agent-mcp-setup.mdx`.
 * 22. `EndpointRateLimiter::check_mcp` (`crates/turq-server/src/rate_limit.rs`) and
 *     `rmcp::transport::streamable_http_server::StreamableHttpService` (`crates/turq-server/src/mcp.rs`)
 *     symbol parity across `docs/architecture.md`, `docs/mcp-protocol.md`, and
 *     `docs/security-and-testing.md`.
 *
 * Usage:
 *   node scripts/verify-api-docs-parity.mjs [--repo-root <path>] [--openapi <path>] [--api-reference <path>]
 */

import fs from "node:fs";
import path from "node:path";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_OPENAPI_REL = "mintlify/openapi.yaml";
const DEFAULT_API_REF_REL = "mintlify/api-reference.mdx";
const MINTLIFY_ARCHITECTURE_DOC_REL = "mintlify/architecture.mdx";
const POST_QUANTUM_SECURITY_DOC_REL = "mintlify/post-quantum-security.mdx";
const AGENTS_DOC_REL = "AGENTS.md";
const ARCHITECTURE_DOC_REL = "docs/architecture.md";
const SECURITY_TESTING_DOC_REL = "docs/security-and-testing.md";
const README_DOC_REL = "README.md";
const ENV_EXAMPLE_REL = ".env.example";
const EXTENSION_PACKAGE_JSON_REL = "apps/extension/package.json";
const SKILL_MD_REL = "mintlify/skill.md";
const PARITY_SCRIPT_REL = "scripts/verify-api-docs-parity.mjs";
const AGENT_DEMO_LIB_REL = "crates/turq-agent-demo/src/lib.rs";
const AGENT_DEMO_CARGO_REL = "crates/turq-agent-demo/Cargo.toml";
const AGENT_CLI_DOC_PATHS = [
  README_DOC_REL,
  AGENTS_DOC_REL,
  "docs/mcp-protocol.md",
  "mintlify/agent-mcp-setup.mdx",
];
const RATE_LIMITER_DOC_PATHS = [
  ARCHITECTURE_DOC_REL,
  "docs/mcp-protocol.md",
  SECURITY_TESTING_DOC_REL,
];
const MCP_SEP41_DOC_PATHS = [
  "docs/mcp-protocol.md",
  "mintlify/mcp-tools-reference.mdx",
  "mintlify/wallet-review-and-approvals.mdx",
  "mintlify/agent-mcp-setup.mdx",
];
const MCP_HARDENING_DOC_PATHS = [
  "docs/mcp-protocol.md",
  "mintlify/mcp-tools-reference.mdx",
  "mintlify/agent-mcp-setup.mdx",
];
const PUBLIC_RPC_OPERATIONS = [
  { path: "/api/v1/health", method: "get", operationId: "getHealth" },
  { path: "/api/v1/accounts/deploy", method: "post", operationId: "deployAccount" },
  { path: "/api/v1/accounts/{c_address}/fund", method: "post", operationId: "fundAccount" },
  { path: "/api/v1/accounts/{c_address}", method: "get", operationId: "getAccount" },
  {
    path: "/api/v1/accounts/{c_address}/activity",
    method: "get",
    operationId: "getAccountActivity",
  },
  { path: "/api/v1/audit/{g_address}", method: "get", operationId: "auditAccount" },
];
const ADMIN_AUTH_OPERATIONS = [
  { path: "/api/v1/tx/sponsor", method: "post", operationId: "sponsorTx" },
  { path: "/api/v1/pairing/{pairing_id}/approve", method: "post", operationId: "approvePairing" },
  { path: "/api/v1/pairing/{pairing_id}/reject", method: "post", operationId: "rejectPairing" },
  { path: "/api/v1/tokens", method: "post", operationId: "createToken" },
  { path: "/api/v1/tokens/{target}", method: "get", operationId: "listTokens" },
  { path: "/api/v1/tokens/{target}", method: "delete", operationId: "revokeToken" },
  { path: "/api/v1/approvals/{target}", method: "get", operationId: "listApprovals" },
  { path: "/api/v1/approvals/{target}/stream", method: "get", operationId: "streamApprovals" },
  { path: "/api/v1/approvals/item/{approval_id}", method: "get", operationId: "getApprovalItem" },
  { path: "/api/v1/approvals/{target}/submit", method: "post", operationId: "submitApproval" },
  { path: "/api/v1/approvals/{target}/reject", method: "post", operationId: "rejectApproval" },
  { path: "/api/v1/wallets/{c_address}/freeze", method: "post", operationId: "freezeWallet" },
];
export const API_DOCS_PARITY_PATHS = Object.freeze([
  ENV_EXAMPLE_REL,
  DEFAULT_OPENAPI_REL,
  DEFAULT_API_REF_REL,
  MINTLIFY_ARCHITECTURE_DOC_REL,
  POST_QUANTUM_SECURITY_DOC_REL,
  AGENTS_DOC_REL,
  ARCHITECTURE_DOC_REL,
  SECURITY_TESTING_DOC_REL,
  README_DOC_REL,
  ...MCP_SEP41_DOC_PATHS,
  EXTENSION_PACKAGE_JSON_REL,
  SKILL_MD_REL,
  PARITY_SCRIPT_REL,
  AGENT_DEMO_LIB_REL,
  AGENT_DEMO_CARGO_REL,
  "crates/turq-crypto/src/signing.rs",
  "crates/turq-server/src/*.rs",
  "crates/turq-types/src/dapps.rs",
  "crates/turq-types/src/audit.rs",
  "crates/turq-types/src/sep41.rs",
]);
const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];

function parseArgs(argv) {
  let repoRoot = REPO_ROOT;
  let openapiFile = null;
  let apiRefFile = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo-root") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --repo-root");
      }
      repoRoot = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--openapi") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --openapi");
      }
      openapiFile = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--api-reference") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --api-reference");
      }
      apiRefFile = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/verify-api-docs-parity.mjs [--repo-root <path>] [--openapi <path>] [--api-reference <path>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    repoRoot,
    openapiFile: openapiFile ?? path.join(repoRoot, DEFAULT_OPENAPI_REL),
    apiRefFile: apiRefFile ?? path.join(repoRoot, DEFAULT_API_REF_REL),
  };
}

function readRepoFile(repoRoot, relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

export function stripTestModule(rustSource) {
  const idx = rustSource.indexOf("#[cfg(test)]");
  return idx === -1 ? rustSource : rustSource.slice(0, idx);
}

/**
 * Extracts an indented YAML block starting at `<indent><key>:` until the next
 * non-empty line with indentation <= `indent`.
 */
export function extractYamlBlock(yamlText, indentSpaces, key) {
  const lines = yamlText.split(/\r?\n/);
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startRe = new RegExp(`^ {${indentSpaces}}${escapedKey}:(?:\\s|$)`);
  const startIdx = lines.findIndex((line) => startRe.test(line));
  if (startIdx === -1) return null;

  const block = [lines[startIdx]];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") {
      block.push(line);
      continue;
    }
    const leadingSpaces = line.match(/^ */)[0].length;
    if (leadingSpaces <= indentSpaces) {
      break;
    }
    block.push(line);
  }
  return block.join("\n");
}

/**
 * Extracts required field names from a YAML block (supports inline `[a, b]` and
 * block-list `- a` forms).
 */
export function extractRequiredFields(yamlBlock) {
  const required = new Set();
  const lines = yamlBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const inlineMatch = lines[i].match(/^(\s*)required:\s*\[([^\]]*)\]\s*$/);
    if (inlineMatch) {
      for (const item of inlineMatch[2].split(",")) {
        const cleaned = item.trim().replace(/^["']|["']$/g, "");
        if (cleaned) required.add(cleaned);
      }
      continue;
    }
    const listMatch = lines[i].match(/^(\s*)required:\s*$/);
    if (listMatch) {
      const baseIndent = listMatch[1].length;
      for (let j = i + 1; j < lines.length; j += 1) {
        const line = lines[j];
        if (line.trim() === "") continue;
        const itemMatch = line.match(/^(\s*)-\s*([^\s#]+)\s*$/);
        if (!itemMatch || itemMatch[1].length <= baseIndent) break;
        required.add(itemMatch[2].replace(/^["']|["']$/g, ""));
        i = j;
      }
    }
  }
  return required;
}

/**
 * Extracts enum values from a YAML block (supports inline `[a, b]` and
 * block-list `- a` forms).
 */
export function extractYamlEnumValues(yamlBlock) {
  const values = [];
  const lines = yamlBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const inlineMatch = lines[i].match(/^(\s*)enum:\s*\[([^\]]*)\]\s*$/);
    if (inlineMatch) {
      for (const item of inlineMatch[2].split(",")) {
        const cleaned = item.trim().replace(/^["']|["']$/g, "");
        if (cleaned) values.push(cleaned);
      }
      continue;
    }
    const listMatch = lines[i].match(/^(\s*)enum:\s*$/);
    if (listMatch) {
      const baseIndent = listMatch[1].length;
      for (let j = i + 1; j < lines.length; j += 1) {
        const line = lines[j];
        if (line.trim() === "") continue;
        const itemMatch = line.match(/^(\s*)-\s*([^\s#]+)\s*$/);
        if (!itemMatch || itemMatch[1].length <= baseIndent) break;
        values.push(itemMatch[2].replace(/^["']|["']$/g, ""));
        i = j;
      }
    }
  }
  return values;
}

/**
 * Extracts serialized variant names from a Rust unit enum, honoring
 * `#[serde(rename_all = "snake_case")]` and per-variant `#[serde(rename = "...")]`.
 */
export function extractRustEnumVariants(rustSource, enumName) {
  const re = new RegExp(
    `((?:^\\s*(?:#\\[[^\\n]*\\]|//[^\\n]*)\\r?\\n)*)\\s*(?:pub\\s+)?enum\\s+${enumName}\\s*\\{([\\s\\S]*?)\\n\\}`,
    "m",
  );
  const match = rustSource.match(re);
  if (!match) return null;

  const headerAttrs = match[1] ?? "";
  const renameSnakeCase = /rename_all\s*=\s*"snake_case"/.test(headerAttrs);
  const body = match[2];

  const variants = [];
  let pendingRename = null;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;
    if (line.startsWith("#[")) {
      const renameMatch = line.match(/rename\s*=\s*"([^"]+)"/);
      if (renameMatch) pendingRename = renameMatch[1];
      continue;
    }
    const variantMatch = line.match(/^([A-Z][A-Za-z0-9_]*)\s*,?\s*$/);
    if (variantMatch) {
      const rustVariant = variantMatch[1];
      const jsonName =
        pendingRename ??
        (renameSnakeCase
          ? rustVariant.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
          : rustVariant);
      variants.push(jsonName);
      pendingRename = null;
    }
  }
  return variants;
}

/**
 * Extracts a Rust struct body between `struct <Name> {` and its matching `}`.
 */
function extractRustStructBody(rustSource, structName) {
  const re = new RegExp(`(?:pub\\s+)?struct\\s+${structName}\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const match = rustSource.match(re);
  return match ? match[1] : null;
}

/**
 * Parses fields from a Rust struct body, tracking serde renames and
 * `skip_serializing_if = "Option::is_none"`.
 */
function parseRustStructFields(structBody) {
  const fields = [];
  const lines = structBody.split(/\r?\n/);
  let pendingRename = null;
  let pendingSkipNone = false;
  let pendingFlatten = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;

    if (line.startsWith("#[")) {
      const renameMatch = line.match(/rename\s*=\s*"([^"]+)"/);
      if (renameMatch) pendingRename = renameMatch[1];
      if (line.includes('skip_serializing_if = "Option::is_none"')) {
        pendingSkipNone = true;
      }
      if (line.includes("flatten")) {
        pendingFlatten = true;
      }
      continue;
    }

    const fieldMatch = line.match(/^(?:pub\s+)?([a-zA-Z0-9_]+)\s*:\s*([^,]+),?\s*$/);
    if (fieldMatch) {
      const rustName = fieldMatch[1];
      const rustType = fieldMatch[2].trim();
      fields.push({
        rustName,
        jsonName: pendingRename ?? rustName,
        rustType,
        isOption: rustType.startsWith("Option<"),
        skipSerializingIfNone: pendingSkipNone,
        flatten: pendingFlatten,
      });
      pendingRename = null;
      pendingSkipNone = false;
      pendingFlatten = false;
    }
  }

  return fields;
}

function verifyAdminProofAndAccountSummary(signingRs, routesRs, apiRefMdx, openapiYaml, errors) {
  const contextMatch = signingRs.match(/const\s+CONTEXT_ADMIN_PROOF:\s*&\[u8\]\s*=\s*b"([^"]+)"/);
  const domainMatch = signingRs.match(/const\s+ADMIN_PROOF_DOMAIN:\s*&str\s*=\s*"([^"]+)"/);
  const prefixMatch = signingRs.match(/const\s+OFFCHAIN_MSG_PREFIX:\s*&\[u8\]\s*=\s*b"([^"]+)"/);
  const skewMatch = signingRs.match(/const\s+ADMIN_PROOF_MAX_SKEW_SECS:\s*u64\s*=\s*(\d+)/);

  if (!contextMatch || !domainMatch || !prefixMatch || !skewMatch) {
    errors.push(
      "[signing] Could not extract admin proof constants from crates/turq-crypto/src/signing.rs.",
    );
    return;
  }

  const contextStr = contextMatch[1];
  const domainStr = domainMatch[1];
  const prefixStr = prefixMatch[1];
  const skewSecs = skewMatch[1];

  const requiredMdxTokens = [
    ["CONTEXT_ADMIN_PROOF constant name", "CONTEXT_ADMIN_PROOF"],
    ["CONTEXT_ADMIN_PROOF value", contextStr],
    ["ADMIN_PROOF_DOMAIN constant name", "ADMIN_PROOF_DOMAIN"],
    ["ADMIN_PROOF_DOMAIN value", domainStr],
    ["OFFCHAIN_MSG_PREFIX constant name", "OFFCHAIN_MSG_PREFIX"],
    ["OFFCHAIN_MSG_PREFIX value", prefixStr],
    ["compute_offchain_message_digest function", "compute_offchain_message_digest"],
    ["c_address digest input", "c_address"],
    ["timestamp_unix_secs digest input", "timestamp_unix_secs"],
    ["payload length digest input", "len(payload)"],
    ["admin proof skew window", `±${skewSecs}s`],
  ];

  for (const [label, token] of requiredMdxTokens) {
    if (!apiRefMdx.includes(token)) {
      errors.push(`[api-reference.mdx] Missing ${label} (${JSON.stringify(token)}).`);
    }
  }

  if (
    /X-Turq-Signature[^\n]*over\s+`METHOD\\nPATH_AND_QUERY\\nSHA256\(BODY\)\\nNONCE`/.test(
      apiRefMdx,
    )
  ) {
    errors.push(
      "[api-reference.mdx] X-Turq-Signature still documents direct payload signing instead of compute_offchain_message_digest.",
    );
  }

  const turqSigBlock = extractYamlBlock(openapiYaml, 4, "TurqSignature");
  if (!turqSigBlock) {
    errors.push("[openapi.yaml] Missing components.securitySchemes.TurqSignature.");
  } else {
    for (const token of [contextStr, domainStr, "compute_offchain_message_digest"]) {
      if (!turqSigBlock.includes(token)) {
        errors.push(`[openapi.yaml] TurqSignature security scheme is missing "${token}".`);
      }
    }
  }

  // Verify AccountInfoResponse max_per_tx_stroops parity.
  const accountStructBody = extractRustStructBody(routesRs, "AccountInfoResponse");
  if (!accountStructBody) {
    errors.push("[routes.rs] Could not locate struct AccountInfoResponse.");
  } else {
    const accountFields = parseRustStructFields(accountStructBody);
    const hasMaxPerTxStroops = accountFields.some((f) => f.jsonName === "max_per_tx_stroops");
    if (hasMaxPerTxStroops) {
      if (!apiRefMdx.includes("`max_per_tx_stroops`")) {
        errors.push(
          "[api-reference.mdx] Missing `max_per_tx_stroops` in GET /api/v1/accounts/{c_address} summary.",
        );
      }
      if (/`max_per_tx`(?!_stroops)/.test(apiRefMdx)) {
        errors.push(
          "[api-reference.mdx] Contains stale `max_per_tx` field name (expected `max_per_tx_stroops`).",
        );
      }
      const accountSchema = extractYamlBlock(openapiYaml, 4, "AccountInfoResponse");
      if (!accountSchema || !accountSchema.includes("max_per_tx_stroops:")) {
        errors.push("[openapi.yaml] AccountInfoResponse schema is missing `max_per_tx_stroops`.");
      }
    }
  }
}

function collectServerAppErrorCodes(repoRoot = REPO_ROOT) {
  const serverSrcDir = path.join(repoRoot, "crates/turq-server/src");
  const byResponse = {
    BadRequest: new Set(["INVALID_INPUT"]),
    Unauthorized: new Set(),
    Forbidden: new Set(),
    NotFound: new Set(),
    Conflict: new Set(),
    UnprocessableEntity: new Set(),
  };

  const kindToResponse = {
    BadRequest: "BadRequest",
    invalid_input: "BadRequest",
    Unauthorized: "Unauthorized",
    unauthorized: "Unauthorized",
    Forbidden: "Forbidden",
    forbidden: "Forbidden",
    forbidden_with_detail: "Forbidden",
    NotFound: "NotFound",
    not_found: "NotFound",
    Conflict: "Conflict",
    conflict: "Conflict",
    Unprocessable: "UnprocessableEntity",
    unprocessable_with_detail: "UnprocessableEntity",
  };

  for (const entry of fs.readdirSync(serverSrcDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".rs")) continue;
    // `error.rs` defines the enum & `from_mcp` helper; live REST emissions come from handlers/modules.
    if (entry.name === "error.rs") continue;

    const src = stripTestModule(fs.readFileSync(path.join(serverSrcDir, entry.name), "utf8"));
    const re =
      /AppError::(BadRequest|Unauthorized|Forbidden|NotFound|Conflict|Unprocessable|unauthorized|forbidden_with_detail|forbidden|not_found|conflict|unprocessable_with_detail)\s*(?:\(\s*"([A-Z0-9_]+)"|\{\s*code:\s*"([A-Z0-9_]+)")/g;
    for (const match of src.matchAll(re)) {
      const respName = kindToResponse[match[1]];
      const code = match[2] || match[3];
      if (respName && code) {
        byResponse[respName].add(code);
      }
    }
  }

  return byResponse;
}

function verifyErrorCodes(openapiYaml, errors, repoRoot = REPO_ROOT) {
  const serverCodes = collectServerAppErrorCodes(repoRoot);
  let totalChecked = 0;

  for (const [responseName, codes] of Object.entries(serverCodes)) {
    const respBlock = extractYamlBlock(openapiYaml, 4, responseName);
    if (!respBlock) {
      errors.push(`[openapi.yaml] Missing components.responses.${responseName}.`);
      continue;
    }
    for (const code of [...codes].sort()) {
      totalChecked += 1;
      if (!respBlock.includes(`\`${code}\``)) {
        errors.push(
          `[openapi.yaml] components.responses.${responseName} is missing live AppError code \`${code}\`.`,
        );
      }
    }
  }

  return totalChecked;
}

function verifyPollPairingParity(routesRs, openapiYaml, errors) {
  const structBody = extractRustStructBody(routesRs, "PollPairingResponse");
  if (!structBody) {
    errors.push("[routes.rs] Could not locate struct PollPairingResponse.");
    return;
  }

  const fields = parseRustStructFields(structBody);
  const pollSchema = extractYamlBlock(openapiYaml, 4, "PollPairingResponse");
  if (!pollSchema) {
    errors.push("[openapi.yaml] Missing components.schemas.PollPairingResponse.");
    return;
  }

  for (const field of fields) {
    if (!field.skipSerializingIfNone) continue;
    const propBlock = extractYamlBlock(pollSchema, 8, field.jsonName);
    if (!propBlock) {
      errors.push(`[openapi.yaml] PollPairingResponse is missing property "${field.jsonName}".`);
      continue;
    }
    if (/^\s+nullable:\s*true\s*$/m.test(propBlock)) {
      errors.push(
        `[openapi.yaml] PollPairingResponse.${field.jsonName} must not set nullable: true (uses skip_serializing_if = "Option::is_none").`,
      );
    }
  }

  if (/`raw_token`\s+null/i.test(pollSchema)) {
    errors.push(
      "[openapi.yaml] PollPairingResponse description still states `raw_token` is null instead of omitted.",
    );
  }

  const pollPathBlock = extractYamlBlock(openapiYaml, 2, "/api/v1/pairing/{pairing_id}/poll");
  if (!pollPathBlock) {
    errors.push("[openapi.yaml] Missing path /api/v1/pairing/{pairing_id}/poll.");
  } else if (/`raw_token`\s+null/i.test(pollPathBlock)) {
    errors.push(
      "[openapi.yaml] pollPairing operation description still states `raw_token` is null instead of omitted.",
    );
  }
}

function verifyApprovalItemParity(routesRs, openapiYaml, errors) {
  const structBody = extractRustStructBody(routesRs, "ApprovalItemResponse");
  if (!structBody) {
    errors.push("[routes.rs] Could not locate struct ApprovalItemResponse.");
    return;
  }

  const fields = parseRustStructFields(structBody).filter((f) => !f.flatten && !f.isOption);
  const schemaBlock = extractYamlBlock(openapiYaml, 4, "ApprovalItemResponse");
  if (!schemaBlock) {
    errors.push("[openapi.yaml] Missing components.schemas.ApprovalItemResponse.");
    return;
  }

  const requiredFields = extractRequiredFields(schemaBlock);
  for (const field of fields) {
    if (!requiredFields.has(field.jsonName)) {
      errors.push(
        `[openapi.yaml] ApprovalItemResponse must require non-null field "${field.jsonName}".`,
      );
    }
    const propBlock = extractYamlBlock(schemaBlock, 12, field.jsonName);
    if (!propBlock) {
      errors.push(`[openapi.yaml] ApprovalItemResponse is missing property "${field.jsonName}".`);
    } else if (/^\s+nullable:\s*true\s*$/m.test(propBlock)) {
      errors.push(
        `[openapi.yaml] ApprovalItemResponse.${field.jsonName} must not set nullable: true.`,
      );
    }
  }
}

function verifyDappSchemasParity(dappsRs, openapiYaml, errors) {
  const rustCategories = extractRustEnumVariants(dappsRs, "DappCategory");
  if (!rustCategories || rustCategories.length === 0) {
    errors.push("[dapps.rs] Could not locate enum DappCategory.");
  } else {
    const categorySchema = extractYamlBlock(openapiYaml, 4, "DappCategory");
    if (!categorySchema) {
      errors.push("[openapi.yaml] Missing components.schemas.DappCategory.");
    } else {
      const yamlCategories = extractYamlEnumValues(categorySchema);
      const yamlCategorySet = new Set(yamlCategories);
      const rustCategorySet = new Set(rustCategories);
      for (const variant of rustCategories) {
        if (!yamlCategorySet.has(variant)) {
          errors.push(`[openapi.yaml] DappCategory enum is missing Rust variant "${variant}".`);
        }
      }
      for (const variant of yamlCategories) {
        if (!rustCategorySet.has(variant)) {
          errors.push(
            `[openapi.yaml] DappCategory enum contains unexpected variant "${variant}" not in dapps.rs.`,
          );
        }
      }
    }
  }

  for (const structName of ["DappArgSpec", "DappMethodSpec"]) {
    const structBody = extractRustStructBody(dappsRs, structName);
    if (!structBody) {
      errors.push(`[dapps.rs] Could not locate struct ${structName}.`);
      continue;
    }
    const fields = parseRustStructFields(structBody);
    const schemaBlock = extractYamlBlock(openapiYaml, 4, structName);
    if (!schemaBlock) {
      errors.push(`[openapi.yaml] Missing components.schemas.${structName}.`);
      continue;
    }
    const requiredFields = extractRequiredFields(schemaBlock);
    for (const field of fields) {
      const propBlock = extractYamlBlock(schemaBlock, 8, field.jsonName);
      if (!propBlock) {
        errors.push(`[openapi.yaml] ${structName} is missing property "${field.jsonName}".`);
      }
      if (!field.isOption && !requiredFields.has(field.jsonName)) {
        errors.push(`[openapi.yaml] ${structName} must require field "${field.jsonName}".`);
      }
    }
  }

  const dappsRespBlock = extractYamlBlock(openapiYaml, 4, "DappsResponse");
  if (!dappsRespBlock) {
    errors.push("[openapi.yaml] Missing components.schemas.DappsResponse.");
    return;
  }
  if (!dappsRespBlock.includes('#/components/schemas/DappMethodSpec"')) {
    errors.push(
      '[openapi.yaml] DappsResponse methods items must reference "#/components/schemas/DappMethodSpec".',
    );
  }

  const dappEntryBody = extractRustStructBody(dappsRs, "DappEntry");
  if (!dappEntryBody) {
    errors.push("[dapps.rs] Could not locate struct DappEntry.");
    return;
  }
  const dappEntryItemsBlock = extractYamlBlock(dappsRespBlock, 10, "items");
  if (!dappEntryItemsBlock) {
    errors.push("[openapi.yaml] DappsResponse.dapps is missing items schema block.");
    return;
  }
  const dappEntryFields = parseRustStructFields(dappEntryBody);
  const dappEntryRequired = extractRequiredFields(dappEntryItemsBlock);
  for (const field of dappEntryFields) {
    const propBlock = extractYamlBlock(dappEntryItemsBlock, 14, field.jsonName);
    if (!propBlock) {
      errors.push(`[openapi.yaml] DappsResponse.dapps[] is missing property "${field.jsonName}".`);
      continue;
    }
    if (!field.isOption && !dappEntryRequired.has(field.jsonName)) {
      errors.push(`[openapi.yaml] DappsResponse.dapps[] must require field "${field.jsonName}".`);
    }
    if (field.isOption && dappEntryRequired.has(field.jsonName)) {
      errors.push(
        `[openapi.yaml] DappsResponse.dapps[] must not require optional field "${field.jsonName}".`,
      );
    }
    if (
      field.rustType === "DappCategory" &&
      !propBlock.includes('$ref: "#/components/schemas/DappCategory"')
    ) {
      errors.push(
        `[openapi.yaml] DappsResponse.dapps[].${field.jsonName} must reference "#/components/schemas/DappCategory".`,
      );
    }
    if (field.skipSerializingIfNone && /^\s+nullable:\s*true\s*$/m.test(propBlock)) {
      errors.push(
        `[openapi.yaml] DappsResponse.dapps[].${field.jsonName} must not set nullable: true (uses skip_serializing_if = "Option::is_none").`,
      );
    }
    if (
      field.isOption &&
      !field.skipSerializingIfNone &&
      !/^\s+nullable:\s*true\s*$/m.test(propBlock)
    ) {
      errors.push(
        `[openapi.yaml] DappsResponse.dapps[].${field.jsonName} must set nullable: true (serializes None as JSON null).`,
      );
    }
  }
}

function verifyStartPairingBounds(routesRs, openapiYaml, errors) {
  const clientTypeMaxMatch = routesRs.match(/s\.len\(\)\s*>\s*(\d+)[\s\S]{0,120}client_type/);
  const ttlRangeMatch = routesRs.match(/\((\d+)\.\.=([0-9_]+)\)\.contains\(&token_ttl\)/);

  if (!clientTypeMaxMatch || !ttlRangeMatch) {
    errors.push(
      "[routes.rs] Could not extract StartPairingRequest client_type/requested_ttl_seconds bounds.",
    );
    return;
  }

  const expectedClientTypeMax = Number(clientTypeMaxMatch[1]);
  const expectedTtlMin = Number(ttlRangeMatch[1]);
  const expectedTtlMax = Number(ttlRangeMatch[2].replaceAll("_", ""));

  const schemaBlock = extractYamlBlock(openapiYaml, 4, "StartPairingRequest");
  if (!schemaBlock) {
    errors.push("[openapi.yaml] Missing components.schemas.StartPairingRequest.");
    return;
  }

  const clientTypeBlock = extractYamlBlock(schemaBlock, 8, "client_type");
  if (
    !clientTypeBlock ||
    !new RegExp(`maxLength:\\s*${expectedClientTypeMax}\\b`).test(clientTypeBlock)
  ) {
    errors.push(
      `[openapi.yaml] StartPairingRequest.client_type must declare maxLength: ${expectedClientTypeMax}.`,
    );
  }

  const ttlBlock = extractYamlBlock(schemaBlock, 8, "requested_ttl_seconds");
  if (!ttlBlock || !new RegExp(`minimum:\\s*${expectedTtlMin}\\b`).test(ttlBlock)) {
    errors.push(
      `[openapi.yaml] StartPairingRequest.requested_ttl_seconds must declare minimum: ${expectedTtlMin}.`,
    );
  }
  if (!ttlBlock || !new RegExp(`maximum:\\s*${expectedTtlMax}\\b`).test(ttlBlock)) {
    errors.push(
      `[openapi.yaml] StartPairingRequest.requested_ttl_seconds must declare maximum: ${expectedTtlMax}.`,
    );
  }
}

function verifyAuditFlagsAndApprovalsLimit(auditRs, routesRs, openapiYaml, errors) {
  const auditSchema = extractYamlBlock(openapiYaml, 4, "ClassicAuditReport");
  if (!auditSchema) {
    errors.push("[openapi.yaml] Missing components.schemas.ClassicAuditReport.");
  } else {
    const reportBody = extractRustStructBody(auditRs, "ClassicAuditReport");
    if (!reportBody) {
      errors.push("[audit.rs] Could not locate struct ClassicAuditReport.");
    } else {
      const reportFields = parseRustStructFields(reportBody).filter((f) => !f.isOption);
      const requiredReport = extractRequiredFields(auditSchema);
      for (const field of reportFields) {
        if (!extractYamlBlock(auditSchema, 8, field.jsonName)) {
          errors.push(`[openapi.yaml] ClassicAuditReport is missing property "${field.jsonName}".`);
        }
        if (!requiredReport.has(field.jsonName)) {
          errors.push(`[openapi.yaml] ClassicAuditReport must require "${field.jsonName}".`);
        }
      }
    }

    const assetsBlock = extractYamlBlock(auditSchema, 8, "assets");
    const assetEntryBody = extractRustStructBody(auditRs, "AssetAuditEntry");
    if (!assetEntryBody) {
      errors.push("[audit.rs] Could not locate struct AssetAuditEntry.");
    } else if (!assetsBlock) {
      errors.push("[openapi.yaml] Missing ClassicAuditReport.assets schema.");
    } else {
      const assetFields = parseRustStructFields(assetEntryBody).filter((f) => !f.isOption);
      const assetItemsBlock = extractYamlBlock(assetsBlock, 10, "items");
      if (!assetItemsBlock) {
        errors.push("[openapi.yaml] Missing ClassicAuditReport.assets.items schema.");
      } else {
        const requiredAssetFields = extractRequiredFields(assetItemsBlock);
        for (const field of assetFields) {
          if (!extractYamlBlock(assetItemsBlock, 14, field.jsonName)) {
            errors.push(
              `[openapi.yaml] ClassicAuditReport.assets[] is missing property "${field.jsonName}".`,
            );
          }
          if (!requiredAssetFields.has(field.jsonName)) {
            errors.push(
              `[openapi.yaml] ClassicAuditReport.assets[] must require "${field.jsonName}".`,
            );
          }
        }
      }
    }

    const detailBody = extractRustStructBody(auditRs, "BlockingReasonDetail");
    if (!detailBody) {
      errors.push("[audit.rs] Could not locate struct BlockingReasonDetail.");
    } else {
      const detailFields = parseRustStructFields(detailBody).filter((f) => !f.isOption);
      const detailsBlock = extractYamlBlock(auditSchema, 14, "blocking_reason_details");
      const detailItemsBlock = detailsBlock ? extractYamlBlock(detailsBlock, 16, "items") : null;
      if (!detailItemsBlock) {
        errors.push(
          "[openapi.yaml] Missing ClassicAuditReport.assets[].blocking_reason_details.items schema.",
        );
      } else {
        const requiredDetailFields = extractRequiredFields(detailItemsBlock);
        for (const field of detailFields) {
          if (!extractYamlBlock(detailItemsBlock, 20, field.jsonName)) {
            errors.push(
              `[openapi.yaml] ClassicAuditReport.assets[].blocking_reason_details[] is missing property "${field.jsonName}".`,
            );
          }
          if (!requiredDetailFields.has(field.jsonName)) {
            errors.push(
              `[openapi.yaml] ClassicAuditReport.assets[].blocking_reason_details[] must require "${field.jsonName}".`,
            );
          }
        }
      }
    }

    const flagsBody = extractRustStructBody(auditRs, "AssetFlags");
    if (!flagsBody) {
      errors.push("[audit.rs] Could not locate struct AssetFlags.");
    } else {
      const flagFields = parseRustStructFields(flagsBody).filter((f) => !f.isOption);
      const flagsBlock = extractYamlBlock(auditSchema, 14, "flags");
      if (!flagsBlock) {
        errors.push("[openapi.yaml] Missing ClassicAuditReport.assets[].flags schema.");
      } else {
        const requiredFlags = extractRequiredFields(flagsBlock);
        for (const field of flagFields) {
          if (!requiredFlags.has(field.jsonName)) {
            errors.push(
              `[openapi.yaml] ClassicAuditReport.assets[].flags must require "${field.jsonName}".`,
            );
          }
        }
      }
    }
  }

  const limitDefaultMatch = routesRs.match(
    /async fn list_approvals_handler[\s\S]*?query\.limit\.unwrap_or\((\d+)\)/,
  );
  if (!limitDefaultMatch) {
    errors.push("[routes.rs] Could not extract list_approvals_handler limit default.");
  } else {
    const expectedLimitDefault = Number(limitDefaultMatch[1]);
    const approvalsPath = extractYamlBlock(openapiYaml, 2, "/api/v1/approvals/{target}");
    if (!approvalsPath) {
      errors.push("[openapi.yaml] Missing path /api/v1/approvals/{target}.");
    } else if (
      !new RegExp(`- name: limit[\\s\\S]{0,200}default:\\s*${expectedLimitDefault}\\b`).test(
        approvalsPath,
      )
    ) {
      errors.push(
        `[openapi.yaml] GET /api/v1/approvals/{target} limit query parameter must declare default: ${expectedLimitDefault}.`,
      );
    }
  }
}

function verifyApprovalSummaryParity(dbRs, routesRs, openapiYaml, apiRefMdx, errors) {
  const structBody = extractRustStructBody(dbRs, "ApprovalSummary");
  if (!structBody) {
    errors.push("[db.rs] Could not locate struct ApprovalSummary.");
    return;
  }

  const fields = parseRustStructFields(structBody);
  const schemaBlock = extractYamlBlock(openapiYaml, 4, "ApprovalSummary");
  if (!schemaBlock) {
    errors.push("[openapi.yaml] Missing components.schemas.ApprovalSummary.");
  } else {
    const requiredFields = extractRequiredFields(schemaBlock);
    for (const field of fields) {
      const propBlock = extractYamlBlock(schemaBlock, 8, field.jsonName);
      if (!propBlock) {
        errors.push(`[openapi.yaml] ApprovalSummary is missing property "${field.jsonName}".`);
      }
      if (!field.isOption && !requiredFields.has(field.jsonName)) {
        errors.push(`[openapi.yaml] ApprovalSummary must require field "${field.jsonName}".`);
      }
      if (field.isOption && requiredFields.has(field.jsonName)) {
        errors.push(
          `[openapi.yaml] ApprovalSummary must not require optional field "${field.jsonName}".`,
        );
      }
    }

    for (const excluded of ["args_json", "unsigned_xdr"]) {
      if (requiredFields.has(excluded) || extractYamlBlock(schemaBlock, 8, excluded)) {
        errors.push(`[openapi.yaml] ApprovalSummary must omit detail-only field "${excluded}".`);
      }
    }
  }

  const listRespBody = extractRustStructBody(routesRs, "ListApprovalsResponse");
  if (!listRespBody || !/approvals:\s*Vec<ApprovalSummary>/.test(listRespBody)) {
    errors.push("[routes.rs] Expected ListApprovalsResponse.approvals to be Vec<ApprovalSummary>.");
  }

  const approvalsPath = extractYamlBlock(openapiYaml, 2, "/api/v1/approvals/{target}");
  if (!approvalsPath) {
    errors.push("[openapi.yaml] Missing path /api/v1/approvals/{target}.");
  } else {
    if (!approvalsPath.includes('#/components/schemas/ApprovalSummary"')) {
      errors.push(
        '[openapi.yaml] GET /api/v1/approvals/{target} approvals items must reference "#/components/schemas/ApprovalSummary".',
      );
    }
    if (approvalsPath.includes('#/components/schemas/ApprovalRecord"')) {
      errors.push(
        "[openapi.yaml] GET /api/v1/approvals/{target} must not reference ApprovalRecord.",
      );
    }
  }

  const apiRefLine = apiRefMdx
    .split(/\r?\n/)
    .find((line) => line.trimStart().startsWith("| `GET /api/v1/approvals/{target}` |"));
  if (!apiRefLine) {
    errors.push("[api-reference.mdx] Missing GET /api/v1/approvals/{target} summary row.");
  } else if (!apiRefLine.includes("`unsigned_xdr`") || !apiRefLine.includes("`args_json`")) {
    errors.push(
      "[api-reference.mdx] GET /api/v1/approvals/{target} row must state that projected summaries omit `unsigned_xdr` and `args_json`.",
    );
  }
}

function parseRustUintExpr(expr) {
  const parts = expr.split("*").map((part) => part.trim().replaceAll("_", ""));
  if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) {
    return null;
  }
  return parts.reduce((acc, part) => acc * Number(part), 1);
}

function verifyClientXdrLimitsParity(xdrGuardRs, openapiYaml, errors) {
  const limitsMatch = xdrGuardRs.match(
    /pub\s+const\s+CLIENT_XDR_LIMITS:\s*Limits\s*=\s*Limits\s*\{([\s\S]*?)\};/,
  );
  if (!limitsMatch) {
    errors.push("[xdr_guard.rs] Could not locate pub const CLIENT_XDR_LIMITS.");
    return;
  }

  const depthMatch = limitsMatch[1].match(/depth:\s*([0-9_]+)/);
  const lenMatch = limitsMatch[1].match(/len:\s*([0-9_]+(?:\s*\*\s*[0-9_]+)*)/);
  if (!depthMatch || !lenMatch) {
    errors.push("[xdr_guard.rs] Could not extract depth/len from CLIENT_XDR_LIMITS.");
    return;
  }

  const expectedDepth = Number(depthMatch[1].replaceAll("_", ""));
  const expectedLenBytes = parseRustUintExpr(lenMatch[1]);
  if (!expectedLenBytes || expectedLenBytes % 1024 !== 0) {
    errors.push(`[xdr_guard.rs] Unexpected CLIENT_XDR_LIMITS.len expression: ${lenMatch[1]}.`);
    return;
  }
  const expectedLenKiB = expectedLenBytes / 1024;

  const depthRe = new RegExp(`depth\\s+\`?${expectedDepth}\`?\\b`, "i");
  const lenRe = new RegExp(`\`?${expectedLenKiB}\\s*KiB\`?`, "i");

  for (const [endpointPath, opName] of [
    ["/api/v1/tx/sponsor", "sponsorTx"],
    ["/api/v1/approvals/{target}/submit", "submitApproval"],
  ]) {
    const pathBlock = extractYamlBlock(openapiYaml, 2, endpointPath);
    if (!pathBlock) {
      errors.push(`[openapi.yaml] Missing path ${endpointPath}.`);
      continue;
    }
    if (!depthRe.test(pathBlock)) {
      errors.push(
        `[openapi.yaml] ${opName} (${endpointPath}) must document CLIENT_XDR_LIMITS depth ${expectedDepth}.`,
      );
    }
    if (!lenRe.test(pathBlock)) {
      errors.push(
        `[openapi.yaml] ${opName} (${endpointPath}) must document CLIENT_XDR_LIMITS size cap ${expectedLenKiB} KiB.`,
      );
    }
    if (!/\b400\b/.test(pathBlock) || !pathBlock.includes("INVALID_INPUT")) {
      errors.push(
        `[openapi.yaml] ${opName} (${endpointPath}) must document HTTP 400 INVALID_INPUT for XDR limit violations.`,
      );
    }
  }
}

export function extractSep41Methods(stateRs, fnName = "sep41_amount_arg_index") {
  const fnRe = new RegExp(`fn\\s+${fnName}\\b[\\s\\S]*?\\{([\\s\\S]*?)\\n\\}`);
  const fnMatch = stateRs.match(fnRe);
  if (!fnMatch) return null;

  const matchBlock = fnMatch[1].match(/match\s+method\s*\{([\s\S]*?)\}/);
  if (!matchBlock) return null;

  const methods = [];
  const seen = new Set();
  const armRe = /([\s\S]*?)=>\s*([^,\n]+),?/g;
  for (const arm of matchBlock[1].matchAll(armRe)) {
    const pattern = arm[1];
    const rhs = arm[2].trim();
    if (!rhs.startsWith("Some(")) continue;
    for (const lit of pattern.matchAll(/"([a-z0-9_]+)"/g)) {
      if (!seen.has(lit[1])) {
        seen.add(lit[1]);
        methods.push(lit[1]);
      }
    }
  }

  return methods.length > 0 ? methods : null;
}

function verifySep41DocsParity(sep41Rs, errors, repoRoot = REPO_ROOT) {
  const amountMethods = extractSep41Methods(sep41Rs, "sep41_amount_arg_index");
  if (!amountMethods) {
    errors.push(
      "[sep41.rs] Could not extract SEP-41 methods from sep41_amount_arg_index in crates/turq-types/src/sep41.rs.",
    );
  }

  const recipientMethods = extractSep41Methods(sep41Rs, "sep41_recipient_arg_index");
  if (!recipientMethods) {
    errors.push(
      "[sep41.rs] Could not extract SEP-41 recipient methods from sep41_recipient_arg_index in crates/turq-types/src/sep41.rs.",
    );
  }

  if (!amountMethods || !recipientMethods) {
    return {
      amountMethods: amountMethods ?? [],
      recipientMethods: recipientMethods ?? [],
    };
  }

  const expectedAmountCountWord =
    NUMBER_WORDS[amountMethods.length] ?? String(amountMethods.length);
  const expectedAmountCountLabels = new Set([
    expectedAmountCountWord,
    String(amountMethods.length),
  ]);
  const expectedRecipientCountWord =
    NUMBER_WORDS[recipientMethods.length] ?? String(recipientMethods.length);
  const expectedRecipientCountLabels = new Set([
    expectedRecipientCountWord,
    String(recipientMethods.length),
  ]);

  for (const relPath of MCP_SEP41_DOC_PATHS) {
    const content = readRepoFile(repoRoot, relPath);

    const hasStaleSix = /\bsix\s+SEP-41\s+methods\b/i.test(content);
    if (hasStaleSix) {
      errors.push(
        `[${relPath}] Still states "six SEP-41 methods" (expected ${expectedAmountCountWord} SEP-41 methods matching sep41_amount_arg_index).`,
      );
    }

    const listMatch = content.match(/\b([a-z0-9]+)\s+SEP-41\s+methods\s*\(([^)]+)\)/i);
    if (!listMatch) {
      errors.push(
        `[${relPath}] Missing "<count> SEP-41 methods (...)" summary listing sep41_amount_arg_index methods.`,
      );
    } else {
      const documentedCount = listMatch[1].toLowerCase();
      if (
        !expectedAmountCountLabels.has(documentedCount) &&
        !(hasStaleSix && documentedCount === "six")
      ) {
        errors.push(
          `[${relPath}] States "${listMatch[1]} SEP-41 methods" (expected "${expectedAmountCountWord}" or "${amountMethods.length}" matching sep41_amount_arg_index).`,
        );
      }

      const listText = listMatch[2];
      for (const method of amountMethods) {
        if (!listText.includes(`\`${method}\``)) {
          errors.push(
            `[${relPath}] SEP-41 methods list is missing \`${method}\` from sep41_amount_arg_index.`,
          );
        }
      }
    }

    const recipientListMatch = content.match(
      /\b([a-z0-9]+)\s+SEP-41\s+recipient(?:\/spender)?\s+methods\s*\(([^)]+)\)/i,
    );
    if (!recipientListMatch) {
      errors.push(
        `[${relPath}] Missing "<count> SEP-41 recipient methods (...)" summary listing sep41_recipient_arg_index methods.`,
      );
    } else {
      const documentedRecipientCount = recipientListMatch[1].toLowerCase();
      if (!expectedRecipientCountLabels.has(documentedRecipientCount)) {
        errors.push(
          `[${relPath}] States "${recipientListMatch[1]} SEP-41 recipient methods" (expected "${expectedRecipientCountWord}" or "${recipientMethods.length}" matching sep41_recipient_arg_index).`,
        );
      }

      const recipientListText = recipientListMatch[2];
      for (const method of recipientMethods) {
        if (!recipientListText.includes(`\`${method}\``)) {
          errors.push(
            `[${relPath}] SEP-41 recipient methods list is missing \`${method}\` from sep41_recipient_arg_index.`,
          );
        }
      }

      const matchIndex = recipientListMatch.index ?? 0;
      const contextWindow = content.slice(
        Math.max(0, matchIndex - 500),
        Math.min(content.length, matchIndex + recipientListMatch[0].length + 500),
      );
      if (
        !contextWindow.includes("allowed_recipients") ||
        !contextWindow.includes("RECIPIENT_NOT_ALLOWLISTED")
      ) {
        errors.push(
          `[${relPath}] Must document allowed_recipients and RECIPIENT_NOT_ALLOWLISTED enforcement alongside turq_propose_contract_call SEP-41 recipient methods.`,
        );
      }
    }

    if (!content.includes("turq_propose_contract_call")) {
      errors.push(
        `[${relPath}] Missing turq_propose_contract_call reference for SEP-41 policy enforcement.`,
      );
    }
  }

  return { amountMethods, recipientMethods };
}

function verifySkillVersionParity(errors, repoRoot = REPO_ROOT) {
  const extensionPkg = JSON.parse(readRepoFile(repoRoot, EXTENSION_PACKAGE_JSON_REL));
  const expectedVersion =
    typeof extensionPkg.version === "string" ? extensionPkg.version.trim() : "";
  if (!expectedVersion) {
    errors.push("[apps/extension/package.json] Missing non-empty version field.");
    return null;
  }

  const skillMd = readRepoFile(repoRoot, SKILL_MD_REL);
  const frontmatterMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatterMatch) {
    errors.push("[mintlify/skill.md] Missing YAML frontmatter block.");
    return null;
  }

  const metadataBlock = extractYamlBlock(frontmatterMatch[1], 0, "metadata");
  if (!metadataBlock) {
    errors.push("[mintlify/skill.md] Frontmatter is missing metadata block.");
    return null;
  }

  const versionMatch = metadataBlock.match(/^\s+version:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))/m);
  const actualVersion = versionMatch
    ? (versionMatch[1] ?? versionMatch[2] ?? versionMatch[3])
    : null;
  if (!actualVersion) {
    errors.push("[mintlify/skill.md] Frontmatter metadata is missing version.");
    return null;
  }

  if (actualVersion !== expectedVersion) {
    errors.push(
      `[mintlify/skill.md] Frontmatter metadata.version (${JSON.stringify(actualVersion)}) does not match apps/extension/package.json version (${JSON.stringify(expectedVersion)}).`,
    );
  }

  return actualVersion;
}

function extractServerConfigDefaults(
  configRs,
  { envNamePattern, expectedFields, bindingLabel },
  errors,
) {
  const defaultImplMatch = configRs.match(
    /impl\s+Default\s+for\s+ServerConfig\s*\{[\s\S]*?Self\s*\{([\s\S]*?)\n\s{8}\}/m,
  );
  if (!defaultImplMatch) {
    errors.push(
      "[config.rs] Could not locate impl Default for ServerConfig in crates/turq-server/src/config.rs.",
    );
    return null;
  }
  const defaultBody = defaultImplMatch[1];

  const envBindings = [];
  const envParseRe = new RegExp(
    `(\\w+)\\s*:\\s*env_parse\\(\\s*"(${envNamePattern})"\\s*,\\s*defaults\\.(\\w+)\\s*,?\\s*\\)`,
    "g",
  );
  for (const match of configRs.matchAll(envParseRe)) {
    const [, fieldName, envName, defaultField] = match;
    const defaultValMatch = defaultBody.match(
      new RegExp(`\\b${defaultField}\\s*:\\s*([0-9_]+)\\s*,`),
    );
    if (!defaultValMatch) {
      errors.push(
        `[config.rs] Could not extract default value for ${defaultField} (${envName}) in ServerConfig::default().`,
      );
      continue;
    }
    const defaultValue = parseRustUintExpr(defaultValMatch[1]);
    if (defaultValue === null || Number.isNaN(defaultValue)) {
      errors.push(
        `[config.rs] Could not parse integer default "${defaultValMatch[1]}" for ${envName}.`,
      );
      continue;
    }
    envBindings.push({ fieldName, envName, defaultValue });
  }

  const byField = new Map(envBindings.map((item) => [item.fieldName, item]));
  for (const field of expectedFields) {
    if (!byField.has(field)) {
      errors.push(
        `[config.rs] Missing ${bindingLabel} env_parse binding for ${field} in crates/turq-server/src/config.rs.`,
      );
    }
  }
  if (byField.size < expectedFields.length) {
    return null;
  }

  return {
    envBindings,
    byField,
  };
}

function extractMcpMaxRequestBodyBytes(mcpRs, errors) {
  const match = mcpRs.match(/pub\s+const\s+MCP_MAX_REQUEST_BODY_BYTES\s*:\s*usize\s*=\s*([^;]+);/);
  if (!match) {
    errors.push(
      "[mcp.rs] Could not extract MCP_MAX_REQUEST_BODY_BYTES from crates/turq-server/src/mcp.rs.",
    );
    return null;
  }
  const bytes = parseRustUintExpr(match[1]);
  if (bytes === null || Number.isNaN(bytes) || bytes <= 0 || bytes % 1024 !== 0) {
    errors.push(
      `[mcp.rs] Could not parse MCP_MAX_REQUEST_BODY_BYTES expression "${match[1].trim()}" as a positive KiB multiple.`,
    );
    return null;
  }
  return { bytes, kib: bytes / 1024 };
}

export function parseEnvFile(content) {
  const values = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key) {
      values.set(key, val);
    }
  }
  return values;
}

function verifyEnvExampleDefaults(envBindings, envMap, errors) {
  for (const { envName, defaultValue } of envBindings) {
    const actual = envMap.get(envName);
    const expected = String(defaultValue);
    if (actual === undefined) {
      errors.push(`[${ENV_EXAMPLE_REL}] Missing ${envName}=${expected} from config.rs.`);
    } else if (actual !== expected) {
      errors.push(
        `[${ENV_EXAMPLE_REL}] ${envName} is "${actual}", expected "${expected}" to match crates/turq-server/src/config.rs.`,
      );
    }
  }
}

function hasIntegerToken(text, value) {
  const plain = String(value);
  const formatted = value.toLocaleString("en-US");
  const pattern = plain === formatted ? `\\b${plain}\\b` : `\\b(?:${plain}|${formatted})\\b`;
  return new RegExp(pattern).test(text);
}

function verifyMcpHardeningParity(
  configRs,
  mcpRs,
  apiRefMdx,
  envMap,
  errors,
  repoRoot = REPO_ROOT,
) {
  const configDefaults = extractServerConfigDefaults(
    configRs,
    {
      envNamePattern: "TURQ_MCP_[A-Z0-9_]+",
      expectedFields: [
        "mcp_ip_hourly_limit",
        "mcp_global_hourly_limit",
        "mcp_max_sessions_global",
        "mcp_max_sessions_per_token",
        "mcp_session_keep_alive_secs",
      ],
      bindingLabel: "TURQ_MCP_*",
    },
    errors,
  );
  const bodyLimit = extractMcpMaxRequestBodyBytes(mcpRs, errors);
  if (!configDefaults || !bodyLimit) {
    return { envVarsChecked: 0, bodyLimitKiB: bodyLimit?.kib ?? null };
  }

  verifyEnvExampleDefaults(configDefaults.envBindings, envMap, errors);

  const ipHourly = configDefaults.byField.get("mcp_ip_hourly_limit").defaultValue;
  const globalHourly = configDefaults.byField.get("mcp_global_hourly_limit").defaultValue;
  const maxGlobal = configDefaults.byField.get("mcp_max_sessions_global").defaultValue;
  const maxPerToken = configDefaults.byField.get("mcp_max_sessions_per_token").defaultValue;
  const keepAliveSecs = configDefaults.byField.get("mcp_session_keep_alive_secs").defaultValue;

  const docsToCheck = [
    ...MCP_HARDENING_DOC_PATHS.map((relPath) => ({
      relPath,
      content: readRepoFile(repoRoot, relPath),
    })),
    { relPath: DEFAULT_API_REF_REL, content: apiRefMdx },
  ];

  const requiredTokens = [
    `${bodyLimit.kib} KiB`,
    "401",
    "413",
    "429",
    "RATE_LIMITED",
    "503",
    "MCP_SESSION_CAPACITY_EXCEEDED",
    "Retry-After",
    "mcp-session-id",
    "DELETE /mcp",
  ];

  for (const { relPath, content } of docsToCheck) {
    for (const token of requiredTokens) {
      if (!content.includes(token)) {
        errors.push(`[${relPath}] Missing /mcp transport guard token "${token}".`);
      }
    }

    if (!new RegExp(`\\b${ipHourly}/h\\b`).test(content)) {
      errors.push(
        `[${relPath}] Missing per-IP /mcp hourly rate limit "${ipHourly}/h" (TURQ_MCP_IP_HOURLY_LIMIT).`,
      );
    }

    const globalFormatted = globalHourly.toLocaleString("en-US");
    const globalRatePattern =
      String(globalHourly) === globalFormatted
        ? `\\b${globalHourly}/h\\b`
        : `\\b(?:${globalHourly}|${globalFormatted})/h\\b`;
    if (!new RegExp(globalRatePattern).test(content)) {
      errors.push(
        `[${relPath}] Missing global /mcp hourly rate limit "${globalHourly}/h" (TURQ_MCP_GLOBAL_HOURLY_LIMIT).`,
      );
    }

    if (!hasIntegerToken(content, maxPerToken)) {
      errors.push(
        `[${relPath}] Missing per-token concurrent /mcp session cap "${maxPerToken}" (TURQ_MCP_MAX_SESSIONS_PER_TOKEN).`,
      );
    }

    if (!hasIntegerToken(content, maxGlobal)) {
      errors.push(
        `[${relPath}] Missing global concurrent /mcp session cap "${maxGlobal}" (TURQ_MCP_MAX_SESSIONS_GLOBAL).`,
      );
    }

    if (!new RegExp(`\\b${keepAliveSecs}s\\b`).test(content)) {
      errors.push(
        `[${relPath}] Missing /mcp idle keep-alive timeout "${keepAliveSecs}s" (TURQ_MCP_SESSION_KEEP_ALIVE_SECS).`,
      );
    }
  }

  return {
    envVarsChecked: configDefaults.envBindings.length,
    bodyLimitKiB: bodyLimit.kib,
  };
}

function hasRatePerHourToken(text, value) {
  const plain = String(value);
  const formatted = value.toLocaleString("en-US");
  const pattern = plain === formatted ? `\\b${plain}/h\\b` : `\\b(?:${plain}|${formatted})/h\\b`;
  return new RegExp(pattern).test(text);
}

function verifyOpenApiRateLimitOperations(
  openapiYaml,
  { operations, missingPathLabel, rateLimitLabel, ipHourly, globalHourly, verifyOperation },
  errors,
) {
  let operationsChecked = 0;
  for (const op of operations) {
    const pathBlock = extractYamlBlock(openapiYaml, 2, op.path);
    if (!pathBlock) {
      errors.push(`[openapi.yaml] Missing ${missingPathLabel} path ${op.path}.`);
      continue;
    }
    const methodBlock = extractYamlBlock(pathBlock, 4, op.method);
    if (!methodBlock) {
      errors.push(`[openapi.yaml] Missing ${op.method.toUpperCase()} operation on ${op.path}.`);
      continue;
    }
    const responsesBlock = extractYamlBlock(methodBlock, 6, "responses");
    if (!responsesBlock) {
      errors.push(
        `[openapi.yaml] Missing responses block on ${op.method.toUpperCase()} ${op.path}.`,
      );
      continue;
    }
    const tooManyBlock = extractYamlBlock(responsesBlock, 8, '"429"');
    if (!tooManyBlock || !tooManyBlock.includes('$ref: "#/components/responses/TooManyRequests"')) {
      errors.push(
        `[openapi.yaml] ${op.operationId} (${op.method.toUpperCase()} ${op.path}) must declare "429": $ref: "#/components/responses/TooManyRequests".`,
      );
    }
    if (!hasRatePerHourToken(methodBlock, ipHourly)) {
      errors.push(
        `[openapi.yaml] ${op.operationId} (${op.method.toUpperCase()} ${op.path}) must document per-IP ${rateLimitLabel} rate limit "${ipHourly}/h".`,
      );
    }
    if (!hasRatePerHourToken(methodBlock, globalHourly)) {
      errors.push(
        `[openapi.yaml] ${op.operationId} (${op.method.toUpperCase()} ${op.path}) must document global ${rateLimitLabel} rate limit "${globalHourly}/h".`,
      );
    }
    verifyOperation?.(op, methodBlock);
    operationsChecked += 1;
  }
  return operationsChecked;
}

function verifyPublicRpcLimitsParity(
  configRs,
  openapiYaml,
  apiRefMdx,
  envMap,
  errors,
  repoRoot = REPO_ROOT,
) {
  const configDefaults = extractServerConfigDefaults(
    configRs,
    {
      envNamePattern: "TURQ_PUBLIC_RPC_[A-Z0-9_]+|TURQ_HEALTH_CACHE_TTL_SECS",
      expectedFields: [
        "public_rpc_ip_hourly_limit",
        "public_rpc_global_hourly_limit",
        "health_cache_ttl_secs",
      ],
      bindingLabel: "TURQ_PUBLIC_RPC_* / TURQ_HEALTH_CACHE_TTL_SECS",
    },
    errors,
  );
  if (!configDefaults) {
    return { envVarsChecked: 0, operationsChecked: 0 };
  }

  verifyEnvExampleDefaults(configDefaults.envBindings, envMap, errors);

  const ipHourly = configDefaults.byField.get("public_rpc_ip_hourly_limit").defaultValue;
  const globalHourly = configDefaults.byField.get("public_rpc_global_hourly_limit").defaultValue;
  const healthCacheTtlSecs = configDefaults.byField.get("health_cache_ttl_secs").defaultValue;
  const cacheTtlRe = new RegExp(`\\b${healthCacheTtlSecs}s\\b`);

  const operationsChecked = verifyOpenApiRateLimitOperations(
    openapiYaml,
    {
      operations: PUBLIC_RPC_OPERATIONS,
      missingPathLabel: "public RPC",
      rateLimitLabel: "public RPC",
      ipHourly,
      globalHourly,
      verifyOperation: (op, methodBlock) => {
        if (op.path === "/api/v1/health" && !cacheTtlRe.test(methodBlock)) {
          errors.push(
            `[openapi.yaml] ${op.operationId} (GET /api/v1/health) must document "${healthCacheTtlSecs}s" upstream health cache TTL.`,
          );
        }
        if (op.path === "/api/v1/accounts/deploy") {
          for (const token of ["check_public_rpc", "peek_deploy"]) {
            if (!methodBlock.includes(token)) {
              errors.push(
                `[openapi.yaml] ${op.operationId} (POST /api/v1/accounts/deploy) must document pre-RPC guard "${token}".`,
              );
            }
          }
        }
        if (op.path === "/api/v1/accounts/{c_address}/fund") {
          for (const token of ["check_public_rpc", "peek_fund"]) {
            if (!methodBlock.includes(token)) {
              errors.push(
                `[openapi.yaml] ${op.operationId} (POST /api/v1/accounts/{c_address}/fund) must document pre-RPC guard "${token}".`,
              );
            }
          }
        }
      },
    },
    errors,
  );

  const architectureMd = readRepoFile(repoRoot, ARCHITECTURE_DOC_REL);
  const securityTestingMd = readRepoFile(repoRoot, SECURITY_TESTING_DOC_REL);
  const readmeMd = readRepoFile(repoRoot, README_DOC_REL);

  for (const { relPath, content } of [
    { relPath: DEFAULT_API_REF_REL, content: apiRefMdx },
    { relPath: ARCHITECTURE_DOC_REL, content: architectureMd },
  ]) {
    if (!hasRatePerHourToken(content, ipHourly)) {
      errors.push(
        `[${relPath}] Missing per-IP public RPC hourly rate limit "${ipHourly}/h" (TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT).`,
      );
    }
    if (!hasRatePerHourToken(content, globalHourly)) {
      errors.push(
        `[${relPath}] Missing global public RPC hourly rate limit "${globalHourly}/h" (TURQ_PUBLIC_RPC_GLOBAL_HOURLY_LIMIT).`,
      );
    }
    if (!cacheTtlRe.test(content)) {
      errors.push(
        `[${relPath}] Missing GET /api/v1/health cache TTL "${healthCacheTtlSecs}s" (TURQ_HEALTH_CACHE_TTL_SECS).`,
      );
    }
    for (const token of ["check_public_rpc", "peek_deploy", "peek_fund"]) {
      if (!content.includes(token)) {
        errors.push(`[${relPath}] Missing pre-RPC guard token "${token}".`);
      }
    }
  }

  if (!architectureMd.includes("is_account_locally_registered")) {
    errors.push(
      `[${ARCHITECTURE_DOC_REL}] Missing local SQLite short-circuit reference "is_account_locally_registered".`,
    );
  }

  const envAssignmentTokens = [
    `TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT=${ipHourly}`,
    `TURQ_PUBLIC_RPC_GLOBAL_HOURLY_LIMIT=${globalHourly}`,
    `TURQ_HEALTH_CACHE_TTL_SECS=${healthCacheTtlSecs}`,
  ];

  for (const token of [
    ...envAssignmentTokens,
    "check_public_rpc",
    "peek_deploy",
    "peek_fund",
    "crates/turq-server/tests/public_rpc_rate_limiting.rs",
  ]) {
    if (!securityTestingMd.includes(token)) {
      errors.push(
        `[${SECURITY_TESTING_DOC_REL}] Missing public RPC security/test token "${token}".`,
      );
    }
  }

  for (const token of envAssignmentTokens) {
    if (!readmeMd.includes(token)) {
      errors.push(`[${README_DOC_REL}] Missing public RPC / health cache env default "${token}".`);
    }
  }

  return {
    envVarsChecked: configDefaults.envBindings.length,
    operationsChecked,
  };
}

function verifyAdminAuthLimitsParity(
  configRs,
  openapiYaml,
  apiRefMdx,
  envMap,
  errors,
  repoRoot = REPO_ROOT,
) {
  const configDefaults = extractServerConfigDefaults(
    configRs,
    {
      envNamePattern: "TURQ_ADMIN_AUTH_[A-Z0-9_]+",
      expectedFields: ["admin_auth_ip_hourly_limit", "admin_auth_global_hourly_limit"],
      bindingLabel: "TURQ_ADMIN_AUTH_*",
    },
    errors,
  );
  if (!configDefaults) {
    return { envVarsChecked: 0, operationsChecked: 0 };
  }

  verifyEnvExampleDefaults(configDefaults.envBindings, envMap, errors);

  const ipHourly = configDefaults.byField.get("admin_auth_ip_hourly_limit").defaultValue;
  const globalHourly = configDefaults.byField.get("admin_auth_global_hourly_limit").defaultValue;

  const operationsChecked = verifyOpenApiRateLimitOperations(
    openapiYaml,
    {
      operations: ADMIN_AUTH_OPERATIONS,
      missingPathLabel: "admin/sponsor",
      rateLimitLabel: "admin auth",
      ipHourly,
      globalHourly,
      verifyOperation: (op, methodBlock) => {
        if (!methodBlock.includes("check_admin_auth")) {
          errors.push(
            `[openapi.yaml] ${op.operationId} (${op.method.toUpperCase()} ${op.path}) must document pre-auth guard "check_admin_auth".`,
          );
        }
      },
    },
    errors,
  );

  const architectureMd = readRepoFile(repoRoot, ARCHITECTURE_DOC_REL);
  const securityTestingMd = readRepoFile(repoRoot, SECURITY_TESTING_DOC_REL);
  const readmeMd = readRepoFile(repoRoot, README_DOC_REL);
  const postQuantumSecurityMdx = readRepoFile(repoRoot, POST_QUANTUM_SECURITY_DOC_REL);

  for (const { relPath, content } of [
    { relPath: DEFAULT_API_REF_REL, content: apiRefMdx },
    { relPath: ARCHITECTURE_DOC_REL, content: architectureMd },
    { relPath: POST_QUANTUM_SECURITY_DOC_REL, content: postQuantumSecurityMdx },
  ]) {
    if (!content.includes("check_admin_auth")) {
      errors.push(`[${relPath}] Missing pre-auth admin rate-limit guard token "check_admin_auth".`);
    }
    if (!hasRatePerHourToken(content, ipHourly)) {
      errors.push(
        `[${relPath}] Missing per-IP admin auth hourly rate limit "${ipHourly}/h" (TURQ_ADMIN_AUTH_IP_HOURLY_LIMIT).`,
      );
    }
    if (!hasRatePerHourToken(content, globalHourly)) {
      errors.push(
        `[${relPath}] Missing global admin auth hourly rate limit "${globalHourly}/h" (TURQ_ADMIN_AUTH_GLOBAL_HOURLY_LIMIT).`,
      );
    }
  }

  for (const { relPath, content } of [
    { relPath: ARCHITECTURE_DOC_REL, content: architectureMd },
    { relPath: POST_QUANTUM_SECURITY_DOC_REL, content: postQuantumSecurityMdx },
  ]) {
    if (!content.includes("resolve_active_wallet_pk")) {
      errors.push(
        `[${relPath}] Missing live OwnerPk RPC lookup reference "resolve_active_wallet_pk".`,
      );
    }
  }

  const envAssignmentTokens = [
    `TURQ_ADMIN_AUTH_IP_HOURLY_LIMIT=${ipHourly}`,
    `TURQ_ADMIN_AUTH_GLOBAL_HOURLY_LIMIT=${globalHourly}`,
  ];

  for (const token of [
    ...envAssignmentTokens,
    "check_admin_auth",
    "crates/turq-server/tests/admin_auth_rate_limiting.rs",
  ]) {
    if (!securityTestingMd.includes(token)) {
      errors.push(
        `[${SECURITY_TESTING_DOC_REL}] Missing admin auth rate-limit security/test token "${token}".`,
      );
    }
  }

  for (const token of envAssignmentTokens) {
    if (!readmeMd.includes(token)) {
      errors.push(`[${README_DOC_REL}] Missing admin auth rate-limit env default "${token}".`);
    }
  }

  return {
    envVarsChecked: configDefaults.envBindings.length,
    operationsChecked,
  };
}

function verifyScopedTokenSummaryParity(dbRs, openapiYaml, apiRefMdx, architectureMd, errors) {
  const rustStatuses = extractRustEnumVariants(dbRs, "TokenLifecycleStatus");
  if (!rustStatuses || rustStatuses.length === 0) {
    errors.push("[db.rs] Could not locate enum TokenLifecycleStatus.");
  } else {
    const statusSchema = extractYamlBlock(openapiYaml, 4, "TokenLifecycleStatus");
    if (!statusSchema) {
      errors.push("[openapi.yaml] Missing components.schemas.TokenLifecycleStatus.");
    } else {
      const yamlStatuses = extractYamlEnumValues(statusSchema);
      const yamlStatusSet = new Set(yamlStatuses);
      const rustStatusSet = new Set(rustStatuses);
      for (const status of rustStatuses) {
        if (!yamlStatusSet.has(status)) {
          errors.push(
            `[openapi.yaml] TokenLifecycleStatus enum is missing Rust variant "${status}".`,
          );
        }
      }
      for (const status of yamlStatuses) {
        if (!rustStatusSet.has(status)) {
          errors.push(
            `[openapi.yaml] TokenLifecycleStatus enum contains unexpected variant "${status}" not in db.rs.`,
          );
        }
      }
    }
  }

  const structBody = extractRustStructBody(dbRs, "ScopedTokenSummary");
  if (!structBody) {
    errors.push("[db.rs] Could not locate struct ScopedTokenSummary.");
  } else {
    const fields = parseRustStructFields(structBody);
    const schemaBlock = extractYamlBlock(openapiYaml, 4, "ScopedTokenSummary");
    if (!schemaBlock) {
      errors.push("[openapi.yaml] Missing components.schemas.ScopedTokenSummary.");
    } else {
      const requiredFields = extractRequiredFields(schemaBlock);
      for (const field of fields) {
        const propBlock = extractYamlBlock(schemaBlock, 8, field.jsonName);
        if (!propBlock) {
          errors.push(`[openapi.yaml] ScopedTokenSummary is missing property "${field.jsonName}".`);
        }
        if (!field.isOption && !requiredFields.has(field.jsonName)) {
          errors.push(`[openapi.yaml] ScopedTokenSummary must require field "${field.jsonName}".`);
        }
        if (field.isOption && requiredFields.has(field.jsonName)) {
          errors.push(
            `[openapi.yaml] ScopedTokenSummary must not require optional field "${field.jsonName}".`,
          );
        }
        if (
          field.skipSerializingIfNone &&
          propBlock &&
          /^\s+nullable:\s*true\s*$/m.test(propBlock)
        ) {
          errors.push(
            `[openapi.yaml] ScopedTokenSummary.${field.jsonName} must not set nullable: true (uses skip_serializing_if = "Option::is_none").`,
          );
        }
        if (
          field.rustType === "TokenLifecycleStatus" &&
          propBlock &&
          !propBlock.includes('$ref: "#/components/schemas/TokenLifecycleStatus"')
        ) {
          errors.push(
            `[openapi.yaml] ScopedTokenSummary.${field.jsonName} must reference "#/components/schemas/TokenLifecycleStatus".`,
          );
        }
      }
    }
  }

  const tokensPathBlock = extractYamlBlock(openapiYaml, 2, "/api/v1/tokens/{target}");
  const listTokensBlock = tokensPathBlock ? extractYamlBlock(tokensPathBlock, 4, "get") : null;
  if (!listTokensBlock) {
    errors.push("[openapi.yaml] Missing GET operation on /api/v1/tokens/{target}.");
  } else {
    if (!/\bexpired\b/i.test(listTokensBlock)) {
      errors.push(
        "[openapi.yaml] listTokens (GET /api/v1/tokens/{target}) description must mention expired tokens.",
      );
    }
    if (!listTokensBlock.includes("`status`")) {
      errors.push(
        "[openapi.yaml] listTokens (GET /api/v1/tokens/{target}) description must mention the `status` field.",
      );
    }
  }

  const apiRefLine = apiRefMdx
    .split(/\r?\n/)
    .find((line) => line.trimStart().startsWith("| `GET /api/v1/tokens/{target}` |"));
  if (!apiRefLine) {
    errors.push("[api-reference.mdx] Missing GET /api/v1/tokens/{target} summary row.");
  } else {
    if (!/\bexpired\b/i.test(apiRefLine)) {
      errors.push(
        "[api-reference.mdx] GET /api/v1/tokens/{target} row must document expired tokens.",
      );
    }
    if (!apiRefLine.includes("`status`")) {
      errors.push(
        "[api-reference.mdx] GET /api/v1/tokens/{target} row must document the `status` field.",
      );
    }
  }

  const archLine = architectureMd
    .split(/\r?\n/)
    .find((line) => line.trimStart().startsWith("| `GET /api/v1/tokens/{c_address}`"));
  if (!archLine) {
    errors.push(`[${ARCHITECTURE_DOC_REL}] Missing GET /api/v1/tokens/{c_address} summary row.`);
  } else {
    if (!/\bexpired\b/i.test(archLine)) {
      errors.push(
        `[${ARCHITECTURE_DOC_REL}] GET /api/v1/tokens/{c_address} row must document expired tokens.`,
      );
    }
    if (!archLine.includes("`status`")) {
      errors.push(
        `[${ARCHITECTURE_DOC_REL}] GET /api/v1/tokens/{c_address} row must document the \`status\` field.`,
      );
    }
  }
}

function verifyErrorBodyParity(errorRs, openapiYaml, errors) {
  const structBody = extractRustStructBody(errorRs, "ErrorBody");
  if (!structBody) {
    errors.push("[error.rs] Could not locate struct ErrorBody.");
    return;
  }

  const fields = parseRustStructFields(structBody);
  const schemaBlock = extractYamlBlock(openapiYaml, 4, "ErrorBody");
  if (!schemaBlock) {
    errors.push("[openapi.yaml] Missing components.schemas.ErrorBody.");
    return;
  }

  const requiredFields = extractRequiredFields(schemaBlock);
  for (const field of fields) {
    const propBlock = extractYamlBlock(schemaBlock, 8, field.jsonName);
    if (!propBlock) {
      errors.push(`[openapi.yaml] ErrorBody is missing property "${field.jsonName}".`);
      continue;
    }
    if (!field.isOption && !requiredFields.has(field.jsonName)) {
      errors.push(`[openapi.yaml] ErrorBody must require field "${field.jsonName}".`);
    }
    if (field.isOption && requiredFields.has(field.jsonName)) {
      errors.push(`[openapi.yaml] ErrorBody must not require optional field "${field.jsonName}".`);
    }
    if (field.skipSerializingIfNone) {
      if (/^\s+nullable:\s*true\s*$/m.test(propBlock)) {
        errors.push(
          `[openapi.yaml] ErrorBody.${field.jsonName} must not set nullable: true (uses skip_serializing_if = "Option::is_none").`,
        );
      }
      if (!/omit/i.test(propBlock)) {
        errors.push(
          `[openapi.yaml] ErrorBody.${field.jsonName} description must note that the field is omitted when absent.`,
        );
      }
      if (field.jsonName === "technical_detail") {
        for (const omittedCode of ["INTERNAL_ERROR", "RATE_LIMITED"]) {
          if (!propBlock.includes(omittedCode)) {
            errors.push(
              `[openapi.yaml] ErrorBody.technical_detail description must note that \`${omittedCode}\` omits it.`,
            );
          }
        }
      }
    }
  }
}

function verifyAccountErrorResponsesParity(openapiYaml, errors) {
  const expectedResponses = [
    {
      path: "/api/v1/accounts/deploy",
      method: "post",
      operationId: "deployAccount",
      statuses: [
        { code: "403", ref: "#/components/responses/Forbidden" },
        { code: "409", ref: "#/components/responses/Conflict" },
      ],
    },
    {
      path: "/api/v1/accounts/{c_address}/fund",
      method: "post",
      operationId: "fundAccount",
      statuses: [{ code: "403", ref: "#/components/responses/Forbidden" }],
    },
  ];

  for (const op of expectedResponses) {
    const pathBlock = extractYamlBlock(openapiYaml, 2, op.path);
    const methodBlock = pathBlock ? extractYamlBlock(pathBlock, 4, op.method) : null;
    const responsesBlock = methodBlock ? extractYamlBlock(methodBlock, 6, "responses") : null;
    if (!responsesBlock) {
      errors.push(
        `[openapi.yaml] Missing responses block on ${op.operationId} (${op.method.toUpperCase()} ${op.path}).`,
      );
      continue;
    }
    for (const status of op.statuses) {
      const statusBlock = extractYamlBlock(responsesBlock, 8, `"${status.code}"`);
      if (!statusBlock || !statusBlock.includes(`$ref: "${status.ref}"`)) {
        errors.push(
          `[openapi.yaml] ${op.operationId} (${op.method.toUpperCase()} ${op.path}) must declare "${status.code}": $ref: "${status.ref}".`,
        );
      }
    }
  }
}

function verifyPrepareAndPairingLimitsParity(
  configRs,
  openapiYaml,
  apiRefMdx,
  architectureMd,
  envMap,
  errors,
) {
  const configDefaults = extractServerConfigDefaults(
    configRs,
    {
      envNamePattern: "TURQ_(?:PREPARE|PAIRING)_[A-Z0-9_]+",
      expectedFields: [
        "prepare_ip_hourly_limit",
        "prepare_global_hourly_limit",
        "pairing_ip_hourly_limit",
        "pairing_global_hourly_limit",
      ],
      bindingLabel: "TURQ_PREPARE_* / TURQ_PAIRING_*",
    },
    errors,
  );
  if (!configDefaults) return;

  verifyEnvExampleDefaults(configDefaults.envBindings, envMap, errors);

  const prepareIpHourly = configDefaults.byField.get("prepare_ip_hourly_limit").defaultValue;
  const prepareGlobalHourly = configDefaults.byField.get(
    "prepare_global_hourly_limit",
  ).defaultValue;
  const pairingIpHourly = configDefaults.byField.get("pairing_ip_hourly_limit").defaultValue;
  const pairingGlobalHourly = configDefaults.byField.get(
    "pairing_global_hourly_limit",
  ).defaultValue;

  verifyOpenApiRateLimitOperations(
    openapiYaml,
    {
      operations: [{ path: "/api/v1/tx/prepare", method: "post", operationId: "prepareTx" }],
      missingPathLabel: "prepare",
      rateLimitLabel: "prepare",
      ipHourly: prepareIpHourly,
      globalHourly: prepareGlobalHourly,
    },
    errors,
  );

  verifyOpenApiRateLimitOperations(
    openapiYaml,
    {
      operations: [{ path: "/api/v1/pairing/start", method: "post", operationId: "startPairing" }],
      missingPathLabel: "pairing",
      rateLimitLabel: "pairing",
      ipHourly: pairingIpHourly,
      globalHourly: pairingGlobalHourly,
    },
    errors,
  );

  const endpointRows = [
    {
      route: "POST /api/v1/tx/prepare",
      ipHourly: prepareIpHourly,
      globalHourly: prepareGlobalHourly,
      forbidStateless: true,
    },
    {
      route: "POST /api/v1/pairing/start",
      ipHourly: pairingIpHourly,
      globalHourly: pairingGlobalHourly,
      forbidStateless: false,
    },
  ];

  for (const { relPath, content } of [
    { relPath: DEFAULT_API_REF_REL, content: apiRefMdx },
    { relPath: ARCHITECTURE_DOC_REL, content: architectureMd },
  ]) {
    const lines = content.split(/\r?\n/);
    for (const ep of endpointRows) {
      const row = lines.find((line) => line.trimStart().startsWith(`| \`${ep.route}\``));
      if (!row) {
        errors.push(`[${relPath}] Missing ${ep.route} summary row.`);
        continue;
      }
      if (ep.forbidStateless && /Public\s*\(stateless\)/i.test(row)) {
        errors.push(
          `[${relPath}] ${ep.route} row must not label endpoint as "Public (stateless)".`,
        );
      }
      if (!hasRatePerHourToken(row, ep.ipHourly)) {
        errors.push(
          `[${relPath}] ${ep.route} row must document per-IP hourly rate limit "${ep.ipHourly}/h".`,
        );
      }
      if (!hasRatePerHourToken(row, ep.globalHourly)) {
        errors.push(
          `[${relPath}] ${ep.route} row must document global hourly rate limit "${ep.globalHourly}/h".`,
        );
      }
    }
  }
}

function extractBraceBlock(source, openBraceIndex) {
  if (openBraceIndex < 0 || source[openBraceIndex] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex + 1, i);
      }
    }
  }
  return null;
}

export function extractAgentDemoCliFlags(agentDemoLibRs) {
  const fnMatch = agentDemoLibRs.match(/\bfn\s+from_args_and_env\b[\s\S]*?\{/);
  if (!fnMatch || fnMatch.index === undefined) return null;
  const fnBody = extractBraceBlock(agentDemoLibRs, fnMatch.index + fnMatch[0].length - 1);
  if (!fnBody) return null;

  const matchHeader = fnBody.match(/\bmatch\s+flag\.as_str\(\)\s*\{/);
  if (!matchHeader || matchHeader.index === undefined) return null;
  const matchBody = extractBraceBlock(fnBody, matchHeader.index + matchHeader[0].length - 1);
  if (!matchBody) return null;

  const flags = [];
  const seen = new Set();
  let depth = 0;
  let inString = false;
  let escaped = false;
  let topLevel = "";
  for (let i = 0; i < matchBody.length; i += 1) {
    const ch = matchBody[i];
    if (inString) {
      if (depth === 0) topLevel += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      if (depth === 0) topLevel += ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      topLevel += ch;
    }
  }

  for (const arm of topLevel.matchAll(/((?:"--[a-z0-9-]+"(?:\s*\|\s*"--[a-z0-9-]+")*))\s*=>/g)) {
    for (const lit of arm[1].matchAll(/"(--[a-z0-9-]+)"/g)) {
      if (!seen.has(lit[1])) {
        seen.add(lit[1]);
        flags.push(lit[1]);
      }
    }
  }

  return flags.length > 0 ? flags : null;
}

function verifyAgentDemoCliFlagsParity(agentDemoLibRs, errors, repoRoot = REPO_ROOT) {
  const cliFlags = extractAgentDemoCliFlags(agentDemoLibRs);
  if (!cliFlags) {
    errors.push(
      `[${AGENT_DEMO_LIB_REL}] Could not extract CLI --flag match arms from DemoConfig::from_args_and_env.`,
    );
    return [];
  }

  for (const relPath of AGENT_CLI_DOC_PATHS) {
    const content = readRepoFile(repoRoot, relPath);
    for (const flag of cliFlags) {
      if (!content.includes(flag)) {
        errors.push(
          `[${relPath}] Missing live turq-agent-demo CLI flag "${flag}" (defined in ${AGENT_DEMO_LIB_REL}).`,
        );
      }
    }
  }

  return cliFlags;
}

function verifyMcpSymbolParity(rateLimitRs, mcpRs, architectureMd, errors, repoRoot = REPO_ROOT) {
  const verifiedSymbols = [];
  const hasEndpointRateLimiter = /\bpub\s+struct\s+EndpointRateLimiter\b/.test(rateLimitRs);
  const hasCheckMcp = /\bpub\s+fn\s+check_mcp\s*\(/.test(rateLimitRs);

  if (!hasEndpointRateLimiter || !hasCheckMcp) {
    errors.push(
      "[rate_limit.rs] Expected pub struct EndpointRateLimiter and pub fn check_mcp in crates/turq-server/src/rate_limit.rs.",
    );
  } else {
    verifiedSymbols.push("EndpointRateLimiter::check_mcp");
    for (const relPath of RATE_LIMITER_DOC_PATHS) {
      const content =
        relPath === ARCHITECTURE_DOC_REL ? architectureMd : readRepoFile(repoRoot, relPath);
      if (/(?<![A-Za-z0-9_])RateLimiter::check_mcp\b/.test(content)) {
        errors.push(
          `[${relPath}] Contains stale symbol "RateLimiter::check_mcp"; use "EndpointRateLimiter::check_mcp".`,
        );
      }
      if (!content.includes("EndpointRateLimiter::check_mcp")) {
        errors.push(
          `[${relPath}] Missing live rate limiter symbol "EndpointRateLimiter::check_mcp".`,
        );
      }
    }
  }

  const importsStreamableHttpServiceDirect =
    /transport::streamable_http_server::[\s\S]*?\bStreamableHttpService\b/.test(mcpRs) &&
    !/streamable_http_server::tower::StreamableHttpService\b/.test(mcpRs);
  if (!importsStreamableHttpServiceDirect) {
    errors.push(
      "[mcp.rs] Expected rmcp::transport::streamable_http_server::StreamableHttpService import in crates/turq-server/src/mcp.rs.",
    );
  } else {
    verifiedSymbols.push("rmcp::transport::streamable_http_server::StreamableHttpService");
    if (architectureMd.includes("streamable_http_server::tower::StreamableHttpService")) {
      errors.push(
        `[${ARCHITECTURE_DOC_REL}] Contains stale path "streamable_http_server::tower::StreamableHttpService"; use "rmcp::transport::streamable_http_server::StreamableHttpService".`,
      );
    }
    if (
      !architectureMd.includes("rmcp::transport::streamable_http_server::StreamableHttpService")
    ) {
      errors.push(
        `[${ARCHITECTURE_DOC_REL}] Missing live MCP service path "rmcp::transport::streamable_http_server::StreamableHttpService".`,
      );
    }
  }

  return verifiedSymbols;
}

export function verifyApiDocsParity(repoRoot = REPO_ROOT, options = {}) {
  const openapiFile = options.openapiFile ?? path.join(repoRoot, DEFAULT_OPENAPI_REL);
  const apiRefFile = options.apiRefFile ?? path.join(repoRoot, DEFAULT_API_REF_REL);
  const openapiYaml = fs.readFileSync(openapiFile, "utf8");
  const apiRefMdx = fs.readFileSync(apiRefFile, "utf8");

  const signingRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-crypto/src/signing.rs"));
  const configRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/config.rs"));
  const mcpRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/mcp.rs"));
  const rateLimitRs = readRepoFile(repoRoot, "crates/turq-server/src/rate_limit.rs").split(
    /^#\[cfg\(test\)\]\s*\nmod tests\b/m,
  )[0];
  const routesRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/routes.rs"));
  const dbRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/db.rs"));
  const errorRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/error.rs"));
  const xdrGuardRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-server/src/xdr_guard.rs"));
  const agentDemoLibRs = stripTestModule(readRepoFile(repoRoot, AGENT_DEMO_LIB_REL));
  const dappsRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-types/src/dapps.rs"));
  const auditRs = stripTestModule(readRepoFile(repoRoot, "crates/turq-types/src/audit.rs"));
  const sep41Rs = stripTestModule(readRepoFile(repoRoot, "crates/turq-types/src/sep41.rs"));
  const architectureMd = readRepoFile(repoRoot, ARCHITECTURE_DOC_REL);
  const envMap = parseEnvFile(readRepoFile(repoRoot, ENV_EXAMPLE_REL));

  const errors = [];

  verifyAdminProofAndAccountSummary(signingRs, routesRs, apiRefMdx, openapiYaml, errors);
  const errorCodesChecked = verifyErrorCodes(openapiYaml, errors, repoRoot);
  verifyPollPairingParity(routesRs, openapiYaml, errors);
  verifyApprovalItemParity(routesRs, openapiYaml, errors);
  verifyDappSchemasParity(dappsRs, openapiYaml, errors);
  verifyStartPairingBounds(routesRs, openapiYaml, errors);
  verifyAuditFlagsAndApprovalsLimit(auditRs, routesRs, openapiYaml, errors);
  verifyApprovalSummaryParity(dbRs, routesRs, openapiYaml, apiRefMdx, errors);
  verifyClientXdrLimitsParity(xdrGuardRs, openapiYaml, errors);
  const { amountMethods: sep41Methods, recipientMethods: sep41RecipientMethods } =
    verifySep41DocsParity(sep41Rs, errors, repoRoot);
  const skillVersion = verifySkillVersionParity(errors, repoRoot);
  const { envVarsChecked: mcpEnvVarsChecked, bodyLimitKiB: mcpBodyLimitKiB } =
    verifyMcpHardeningParity(configRs, mcpRs, apiRefMdx, envMap, errors, repoRoot);
  const { envVarsChecked: publicRpcEnvVarsChecked, operationsChecked: publicRpcOperationsChecked } =
    verifyPublicRpcLimitsParity(configRs, openapiYaml, apiRefMdx, envMap, errors, repoRoot);
  const { envVarsChecked: adminAuthEnvVarsChecked, operationsChecked: adminAuthOperationsChecked } =
    verifyAdminAuthLimitsParity(configRs, openapiYaml, apiRefMdx, envMap, errors, repoRoot);
  verifyScopedTokenSummaryParity(dbRs, openapiYaml, apiRefMdx, architectureMd, errors);
  verifyErrorBodyParity(errorRs, openapiYaml, errors);
  verifyAccountErrorResponsesParity(openapiYaml, errors);
  verifyPrepareAndPairingLimitsParity(
    configRs,
    openapiYaml,
    apiRefMdx,
    architectureMd,
    envMap,
    errors,
  );
  const agentDemoCliFlags = verifyAgentDemoCliFlagsParity(agentDemoLibRs, errors, repoRoot);
  const mcpSymbolsVerified = verifyMcpSymbolParity(
    rateLimitRs,
    mcpRs,
    architectureMd,
    errors,
    repoRoot,
  );

  return {
    errors,
    summary: {
      errorCodesChecked,
      sep41Methods,
      sep41RecipientMethods,
      mcpEnvVarsChecked,
      mcpBodyLimitKiB,
      publicRpcEnvVarsChecked,
      publicRpcOperationsChecked,
      adminAuthEnvVarsChecked,
      adminAuthOperationsChecked,
      skillVersion,
      agentDemoCliFlags,
      mcpSymbolsVerified,
    },
  };
}

function verify() {
  const { repoRoot, openapiFile, apiRefFile } = parseArgs(process.argv.slice(2));
  const { errors, summary } = verifyApiDocsParity(repoRoot, { openapiFile, apiRefFile });

  if (errors.length > 0) {
    console.error("API docs / OpenAPI parity check FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `API docs / OpenAPI parity check passed (${summary.errorCodesChecked} live AppError codes, signing constants, response/request schemas, ${summary.sep41Methods.length} SEP-41 amount methods [${summary.sep41Methods.join(", ")}], ${summary.sep41RecipientMethods.length} SEP-41 recipient methods [${summary.sep41RecipientMethods.join(", ")}], ${summary.mcpEnvVarsChecked} TURQ_MCP_* env defaults, ${summary.mcpBodyLimitKiB} KiB /mcp body limit, ${summary.publicRpcEnvVarsChecked} public RPC/health env defaults across ${summary.publicRpcOperationsChecked} public OpenAPI operations, ${summary.adminAuthEnvVarsChecked} admin auth env defaults across ${summary.adminAuthOperationsChecked} admin/sponsor OpenAPI operations, ${summary.agentDemoCliFlags.length} turq-agent-demo CLI flags [${summary.agentDemoCliFlags.join(", ")}], ${summary.mcpSymbolsVerified.length} MCP symbols [${summary.mcpSymbolsVerified.join(", ")}], and skill version ${summary.skillVersion} verified).`,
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
  verify();
}
