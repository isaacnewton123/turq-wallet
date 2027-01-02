# Turq MCP Specification, Policy Engine & Approval Queue

> **Related Docs:** [AGENTS.md](../AGENTS.md) · [Architecture](./architecture.md) · [Security & Testing](./security-and-testing.md)

---

## 1. Overview & Design Goals

**Turq MCP** enables external AI agents (Claude Desktop, Cursor, autonomous payment/research agents, and `crates/turq-agent-demo`) to read Stellar wallet state, audit classic accounts, and propose transactions through a standardized **Model Context Protocol (MCP)** interface while enforcing two invariants:

1. **No Secret Exposure:** Agents never receive a 24-word mnemonic, HKDF seed, or ML-DSA-65 private key.
2. **No Autonomous Fund Movement:** Agents cannot sign or broadcast transactions on their own. Every state-changing action (`turq_propose_transfer`, `turq_propose_contract_call`) passes through a deterministic **Policy & Risk Engine** and enters the **Agent Approval Queue**, returning an `approval_url` that requires human **ML-DSA-65** signing inside Turq Wallet.

Turq MCP is implemented in Rust inside `crates/turq-server` using the official **`rmcp`** SDK (`modelcontextprotocol/rust-sdk`) with `schemars` JSON schema generation.

---

## 2. Transports & Authentication

| Transport           | Endpoint / Invocation                                                                 | Authentication                               | Primary Use Case                                                               |
| :------------------ | :------------------------------------------------------------------------------------ | :------------------------------------------- | :----------------------------------------------------------------------------- |
| **Streamable HTTP** | `POST/GET/DELETE https://api.turqwallet.xyz/mcp` (local: `http://127.0.0.1:4000/mcp`) | `Authorization: Bearer turq_tok_<secret>`    | Desktop clients, web agents, `turq-agent-demo`, and live SSE approval updates. |
| **Stdio**           | `turq-server --mcp-stdio`                                                             | `TURQ_AGENT_TOKEN=turq_tok_<secret>` env var | Local MCP clients that manage child processes directly over stdin/stdout.      |

### Scoped Agent Token Format & Storage

- **Token Format:** `turq_tok_` followed by `32` cryptographically random bytes encoded as `64` lowercase hexadecimal characters (`256` bits of entropy).
- **Zero Plaintext Storage:** The full token is displayed **once** in the Turq Wallet UI when created. `turq-server` persists only `token_id` (`tok_...`) and `SHA-256(raw_token)` in SQLite `scoped_tokens`, comparing hashes in constant time (`subtle::ConstantTimeEq`).
- **Scopes:**
  - `read:balances`
  - `read:policy`
  - `read:audit`
  - `read:dapps`
  - `read:activity`
  - `propose:transfer`
  - `propose:contract_call`
- **Instant Kill Switches:**
  - **Revoke Token:** Sets `revoked_at` on `scoped_tokens`; subsequent MCP calls immediately fail with `TOKEN_REVOKED` (and on Streamable HTTP `/mcp`, automatically close any owned `mcp-session-id`).
  - **Emergency Pause:** Sets `is_frozen = 1` on `wallets` (and can be paired with on-chain `TurqAccount.set_frozen(true)`). Immediately blocks all MCP proposals (`WALLET_FROZEN`) and transitions any active `PENDING_APPROVAL` items for that wallet to `CANCELLED_BY_FREEZE`.

### Streamable HTTP `/mcp` Transport Hardening

All Streamable HTTP requests to `/mcp` pass through `mcp_http_guard_middleware`, `RequestBodyLimitLayer`, `DefaultBodyLimit`, and `BoundedSessionManager` before reaching `rmcp`'s `StreamableHttpService`:

- **Rate Limiting (`EndpointRateLimiter::check_mcp`):** Enforces per-IP (`TURQ_MCP_IP_HOURLY_LIMIT`, default `600/h`) and global (`TURQ_MCP_GLOBAL_HOURLY_LIMIT`, default `3000/h`) sliding-window hourly limits. Exceeding either ceiling returns HTTP `429 Too Many Requests` with error code `RATE_LIMITED` and a `Retry-After` header (seconds).
- **Request Body Cap (`MCP_MAX_REQUEST_BODY_BYTES`):** Enforces a `256 KiB` (`262,144` bytes) maximum HTTP `POST` body size via `RequestBodyLimitLayer`, `DefaultBodyLimit`, and `StreamableHttpServerConfig::with_max_request_body_bytes`. Payloads exceeding `256 KiB` are rejected with HTTP `413 Payload Too Large`.
- **Concurrent Session Caps (`BoundedSessionManager` / `McpSessionTracker`):** Caps concurrent sessions at `32` per scoped agent token (`TURQ_MCP_MAX_SESSIONS_PER_TOKEN=32`) and `128` globally across all tokens (`TURQ_MCP_MAX_SESSIONS_GLOBAL=128`). Exceeding the per-token cap returns HTTP `429 Too Many Requests` (`RATE_LIMITED`) with `Retry-After`; exceeding the global cap returns HTTP `503 Service Unavailable` (`MCP_SESSION_CAPACITY_EXCEEDED`) with `Retry-After`.
- **Idle Keep-Alive & Initialization Timeout:** Idle sessions expire after `keep_alive` (`TURQ_MCP_SESSION_KEEP_ALIVE_SECS`, default `60s`, clamped to at least `1s`), and uninitialized sessions time out after `init_timeout = keep_alive.min(30s)`.
- **HTTP-Layer Auth, `mcp-session-id` Ownership & Teardown:** Missing, malformed, or unrecognized `Authorization: Bearer turq_tok_...` headers are rejected with HTTP `401 Unauthorized` (`UNAUTHORIZED`) before session creation. Each created `mcp-session-id` is bound to its owning `token_id`; presenting another token's `mcp-session-id` fails with HTTP `401` (`UNAUTHORIZED`). Presenting an owned `mcp-session-id` with a revoked or expired token automatically closes the session and returns HTTP `401` (`TOKEN_REVOKED` or `TOKEN_EXPIRED`).
- **Explicit Session Cleanup (`DELETE /mcp`):** Clients should send `DELETE /mcp` with their `Authorization` and `mcp-session-id` headers when shutting down to immediately close the session and release its global and per-token slots.

---

## 3. MCP Tool Catalog & JSON Schemas

All monetary quantities use integer **stroops** (`1 XLM = 10,000,000 stroops`) serialized as decimal strings (e.g., `"25000000"` = `2.5 XLM`).

### 3.1 `turq_get_wallet_overview`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`
- **Scope:** `read:balances`
- **Input:** `{}` (bound automatically to the token's `c_address`)
- **Output:**
  ```json
  {
    "c_address": "C...",
    "network": "stellar:testnet",
    "deployed": true,
    "is_frozen": false,
    "balances": [
      {
        "asset": "XLM",
        "sac_address": "CDLZ...",
        "amount_stroops": "1000000000",
        "display": "100.0000000"
      }
    ]
  }
  ```

### 3.2 `turq_get_policy_status`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`
- **Scope:** `read:policy`
- **Input:** `{}`
- **Output:**
  ```json
  {
    "token_id": "tok_01J...",
    "label": "Claude Desktop",
    "scopes": ["read:balances", "read:policy", "read:audit", "propose:transfer"],
    "per_tx_limit_stroops": "500000000",
    "daily_limit_stroops": "2000000000",
    "daily_spent_or_pending_stroops": "150000000",
    "daily_remaining_stroops": "1850000000",
    "allowed_recipients": [],
    "allowed_contracts": ["C..."],
    "is_frozen": false,
    "expires_at": "2027-01-01T00:00:00Z"
  }
  ```

### 3.3 `turq_audit_classic_account`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`
- **Scope:** `read:audit`
- **Input:**
  ```json
  {
    "g_address": "G..."
  }
  ```
- **Output:** Full quantum exposure tier (`EXPOSED_ACTIVE_ED25519`, `EXPOSED_MULTISIG_ED25519`, `DORMANT_STRKEY_PUBLIC`, `LOCKED_ISSUER_OR_CONTRACT_MANAGED`, `UNFUNDED`), signer weights/thresholds, asset flags (`auth_required`, `auth_revocable`, `auth_clawback_enabled`), blocking liabilities, and migration guidance.

### 3.4 `turq_list_dapps`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`
- **Scope:** `read:dapps`
- **Input:**
  ```json
  {
    "category": "all"
  }
  ```
  (`category` optional: `"all" | "defi" | "payments" | "oracles" | "rwa" | "agentic"`)
- **Output:** `{ "dapps": [...] }`, wrapping an array of directory entries with `id`, `name`, `category`, `tagline`, optional `technical_details`, `network`, `contract_id`, `live_on_testnet`, `verified`, `methods`, `explorer_url`, and optional `app_url` (for example `https://pulse.turqwallet.xyz`). `turq_list_dapps` exposes `deposit` and `withdraw` for TurqPulse; direct contract bytecode also retains `attest`.

### 3.5 `turq_propose_transfer`

- **Annotations:** `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`
- **Scope:** `propose:transfer`
- **Input:**
  ```json
  {
    "recipient": "G... or C...",
    "asset_sac": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "amount_stroops": "25000000",
    "memo": "Agent invoice #42"
  }
  ```
- **Server Pre-Flight:**
  1. Verifies token active/unexpired, `is_frozen == false`, scope `propose:transfer`, and blocks self-calls targeting the bound Smart Account (`asset_sac == token.c_address`, returning `CONTRACT_NOT_ALLOWLISTED`).
  2. Checks `allowed_contracts` on `asset_sac` (if non-empty, rejects unlisted contracts with `CONTRACT_NOT_ALLOWLISTED`) and `allowed_recipients` (if non-empty, rejects unlisted recipients with `RECIPIENT_NOT_ALLOWLISTED`).
  3. Verifies `amount_stroops > 0`, `amount_stroops <= per_tx_limit_stroops`, and `daily_spent_or_pending + amount_stroops <= daily_limit_stroops` (`POLICY_LIMIT_EXCEEDED`).
  4. Builds SEP-41 `transfer(from: c_address, to: recipient, amount)` transaction, runs Recording Mode simulation on Stellar Testnet RPC, and enforces strict leaf-SAC validation via `validate_recorded_transfer_auth_entries`—requiring exactly one direct address `SorobanAuthorizationEntry` for `wallet_c_address`, zero `sub_invocations`, matching `asset_sac`, method `transfer`, and exact `(wallet, recipient, amount)` arguments (rejecting nested/unlisted/mismatched contracts with `CONTRACT_NOT_ALLOWLISTED` and extra or malformed entries with `INVALID_INPUT`).
  5. Evaluates **Risk Flags** (including `UNVERIFIED_CONTRACT` when `asset_sac` is not in Turq's verified contract directory) and inserts a `PENDING_APPROVAL` row.
- **Output:**
  ```json
  {
    "approval_id": "apr_01J...",
    "status": "PENDING_APPROVAL",
    "approval_url": "https://app.turqwallet.xyz/approve/apr_01J...",
    "risk_flags": ["NEW_RECIPIENT"],
    "expires_at": "2026-12-17T06:40:00Z",
    "summary": "Transfer 2.5000000 XLM from C... to G..."
  }
  ```
  (`approval_url` uses `TURQ_WALLET_WEB_URL`, defaulting to `http://localhost:3000` in local runs and `https://app.turqwallet.xyz` in production.)

### 3.6 `turq_propose_contract_call`

- **Annotations:** `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`
- **Scope:** `propose:contract_call`
- **Input:**
  ```json
  {
    "contract_id": "C...",
    "method": "deposit",
    "args": [
      { "type": "address", "value": "C..." },
      { "type": "address", "value": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" },
      { "type": "i128", "value": "10000000" }
    ],
    "estimated_value_stroops": "10000000",
    "reason": "Deposit 1.0 XLM into TurqPulse savings vault"
  }
  ```
- **Server Pre-Flight & Policy Enforcement:**
  1. Verifies token active/unexpired, `is_frozen == false`, scope `propose:contract_call`, and blocks self-calls targeting the bound `wallet_c_address` (`CONTRACT_NOT_ALLOWLISTED`).
  2. Checks `allowed_contracts` (if non-empty, rejects unlisted contracts with `CONTRACT_NOT_ALLOWLISTED`).
  3. Extracts `i128` amounts from seven SEP-41 methods (`transfer`, `transfer_muxed`, `approve`, `deposit`, `burn_from`, `transfer_from`, `burn`), rejecting missing or negative amounts with `INVALID_INPUT`, and extracts recipient/spender addresses from four SEP-41 recipient methods (`transfer`, `transfer_muxed`, `approve`, `transfer_from`), normalizing `ScAddress::MuxedAccount` to `G...` and `ScAddress::MuxedContract` to `C...`, rejecting missing or invalid recipient addresses with `INVALID_INPUT`, enforcing `allowed_recipients` (`RECIPIENT_NOT_ALLOWLISTED`), and checking preliminary caps against `max(estimated_value_stroops, top_level_sep41_amount)`.
  4. Runs Recording Mode simulation on Stellar Testnet RPC and walks all `SorobanAuthorizationEntry` trees (`root_invocation` and nested `sub_invocations`) referencing `wallet_c_address` up to depth `16`, blocking self-calls to `wallet_c_address` or unlisted nested contracts (`CONTRACT_NOT_ALLOWLISTED`), extracting nested SEP-41 recipients/spenders and enforcing `allowed_recipients` (`RECIPIENT_NOT_ALLOWLISTED`), and rejecting deeper nesting or malformed entries/recipient arguments (`INVALID_INPUT`).
  5. Enforces `per_tx_limit_stroops` and rolling 24h `daily_limit_stroops` (summing `APPROVED_SETTLED`, `PENDING_APPROVAL`, and `SUBMITTING` rows) against `max(estimated_value_stroops, top_level_sep41_amount, recorded_auth_total)` (`POLICY_LIMIT_EXCEEDED`), evaluates **Risk Flags** (including `NEW_RECIPIENT` across extracted top-level and nested SEP-41 recipients and `REGULATED_ASSET_FLAG` across non-native top-level and nested value-moving SEP-41 contracts: `transfer`, `transfer_muxed`, `transfer_from`, `approve`, `burn`, `burn_from`), and inserts a `PENDING_APPROVAL` row (persisting `recipient` when a single unique SEP-41 recipient is extracted).
- **Output:** Same structured approval response (`approval_id`, `status`, `approval_url`, `risk_flags`, `expires_at`, `summary`).

### 3.7 `turq_get_approval_status`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`
- **Scope:** `read:activity`
- **Input:** `{ "approval_id": "apr_01J..." }`
- **Output:** `{ "approval_id": "apr_01J...", "status": "APPROVED_SETTLED", "tx_hash": "...", "stellar_lab_url": "https://stellar.expert/explorer/testnet/tx/...", "error_message": null }` (the JSON field name `stellar_lab_url` is kept for compatibility and returns a StellarExpert Testnet URL.)

### 3.8 `turq_list_recent_activity`

- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`
- **Scope:** `read:activity`
- **Input:** `{ "limit": 20 }`
- **Output:** `{ "items": [...] }`, ordered from newest to oldest across proposals, approvals, rejections, and settled transactions.

---

## 4. Risk Engine & Approval Queue State Machine

### Deterministic Risk Flags

| Flag                     | Trigger Condition                                                                                                                                                                                                                                                               |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEW_RECIPIENT`          | Transfer destination, or any extracted top-level or nested SEP-41 recipient/spender (`transfer`, `transfer_muxed`, `approve`, `transfer_from`, normalized from muxed addresses to `G...`/`C...`), has never received a settled approval from this `c_address`.                  |
| `UNVERIFIED_CONTRACT`    | Target `asset_sac` (transfers) or `contract_id` (contract calls) is not in Turq's curated directory (`turq_list_dapps`).                                                                                                                                                        |
| `LARGE_AMOUNT`           | `amount_stroops >= 50%` of `per_tx_limit_stroops`.                                                                                                                                                                                                                              |
| `HIGH_DAILY_UTILIZATION` | Rolling 24h usage (including this proposal) exceeds `80%` of `daily_limit_stroops`.                                                                                                                                                                                             |
| `REGULATED_ASSET_FLAG`   | Target SAC (transfers) or any non-native top-level or nested value-moving SEP-41 contract (`transfer`, `transfer_muxed`, `transfer_from`, `approve`, `burn`, `burn_from`) wraps a classic asset whose issuer has `AUTH_REQUIRED`, `AUTH_REVOCABLE`, or `AUTH_CLAWBACK_ENABLED`. |

### Approval Queue State Machine

```mermaid
stateDiagram-v2
    [*] --> PENDING_APPROVAL: Agent calls turq_propose_*
    PENDING_APPROVAL --> SUBMITTING: Owner signs ML-DSA-65 & server claims under wallet_lock (emits SSE)
    SUBMITTING --> APPROVED_SETTLED: Relayer confirms SUCCESS (or startup RPC reconciliation)
    SUBMITTING --> FAILED_ONCHAIN: Simulation, ledger, or post-broadcast error
    SUBMITTING --> PENDING_APPROVAL: Retryable pre-broadcast error rollback (or pre-broadcast restart)
    PENDING_APPROVAL --> REJECTED: Owner clicks Reject in Turq Wallet
    PENDING_APPROVAL --> EXPIRED: TTL elapsed (default 10 min) without signature
    PENDING_APPROVAL --> CANCELLED_BY_FREEZE: Owner activates Emergency Pause or revokes token (including after rollback)
```

### Standard MCP Error Codes

| Code                            | Meaning & Agent Recovery Action                                                                                                                                                                                              |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHORIZED`                  | HTTP `401`: Missing/malformed `turq_tok_...` bearer token, or cross-token reuse of another token's `mcp-session-id`. Prompt user to verify MCP configuration and never share session IDs across tokens.                      |
| `TOKEN_REVOKED`                 | HTTP `401`: User revoked this agent token (automatically closes any owned `/mcp` session). Stop immediately and inform the user.                                                                                             |
| `TOKEN_EXPIRED`                 | HTTP `401`: Token TTL elapsed (automatically closes any owned `/mcp` session). Request a fresh token from Turq Wallet.                                                                                                       |
| `RATE_LIMITED`                  | HTTP `429`: Per-IP (`600/h`) or global (`3000/h`) `/mcp` hourly request limit or per-token concurrent session cap (`32`) exceeded. Wait for the `Retry-After` header duration and close idle sessions via `DELETE /mcp`.     |
| `MCP_SESSION_CAPACITY_EXCEEDED` | HTTP `503`: Global concurrent `/mcp` session cap (`128`) reached. Wait for the `Retry-After` header duration before opening a new session.                                                                                   |
| `INSUFFICIENT_SCOPE`            | Token lacks the required scope (e.g., `propose:contract_call`).                                                                                                                                                              |
| `WALLET_FROZEN`                 | Emergency Pause is active. All proposals are blocked until the owner unpauses.                                                                                                                                               |
| `POLICY_LIMIT_EXCEEDED`         | Exceeds `per_tx_limit_stroops` or rolling `daily_limit_stroops`. Do **not** split into smaller txs.                                                                                                                          |
| `RECIPIENT_NOT_ALLOWLISTED`     | Transfer recipient or extracted top-level/nested SEP-41 recipient/spender (`transfer`, `transfer_muxed`, `approve`, `transfer_from`, normalized to canonical `G...`/`C...`) is missing from configured `allowed_recipients`. |
| `CONTRACT_NOT_ALLOWLISTED`      | Target `asset_sac`, `contract_id`, or nested contract is missing from `allowed_contracts`, mismatches the requested `asset_sac`, or targets the bound `wallet_c_address` (self-call).                                        |
| `SIMULATION_FAILED`             | Stellar RPC Recording Mode simulation failed (includes RPC error diagnostic).                                                                                                                                                |
| `ADMIN_PROOF_REPLAYED`          | Duplicate `(c_address, nonce)` administrative proof detected inside the 60s replay window.                                                                                                                                   |
| `INVALID_INPUT`                 | Malformed address, argument type, or request parameter.                                                                                                                                                                      |
| `NOT_FOUND`                     | Unknown `approval_id` or unowned resource.                                                                                                                                                                                   |

---

## 5. End-to-End CLI Verification (`crates/turq-agent-demo`)

`turq-agent-demo` uses the `rmcp` Rust client SDK (`transport-streamable-http-client-reqwest`) over Streamable HTTP against `TURQ_MCP_URL` (default `http://127.0.0.1:4000/mcp`):

1. Authenticates with `TURQ_AGENT_TOKEN`, calls `list_all_tools`, and prints the bound `C...` Smart Account and remaining 24h budget (`turq_get_wallet_overview`, `turq_get_policy_status`).
2. Lists curated dApps (`turq_list_dapps` with `category: "all"`).
3. When `--audit-address` / `TURQ_DEMO_AUDIT_ADDRESS` is set (or `--recipient` starts with `G`), audits the classic `G...` address (`turq_audit_classic_account`) and prints its exposure tier and asset count.
4. Proposes a Testnet XLM transfer (`turq_propose_transfer`), prints the returned `risk_flags` and `approval_url`, and—unless `--no-wait` is passed—polls `turq_get_approval_status` every `2s` until terminal status or `--poll-timeout-secs` elapses.
5. Calls `turq_list_recent_activity` (limit `10`) and cancels the MCP client session cleanly.

Supported CLI flags:

- `--mcp-url <url>`: Streamable HTTP endpoint (overrides `TURQ_MCP_URL`, default `http://127.0.0.1:4000/mcp`).
- `--recipient <address>`: Transfer destination `G...` or `C...` (overrides `TURQ_DEMO_RECIPIENT`, default `GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF`).
- `--audit-address <g_address>`: Classic `G...` address to audit (overrides `TURQ_DEMO_AUDIT_ADDRESS`; omitted falls back to `--recipient` if it starts with `G`).
- `--amount-stroops <i128>`: Strictly positive transfer amount in stroops (default `10000000`, i.e., `1 XLM`).
- `--poll-timeout-secs <u64>`: Positive polling timeout in seconds (default `120`).
- `--no-wait`: Stop polling `turq_get_approval_status` after queueing the proposal and proceed directly to `turq_list_recent_activity`.
