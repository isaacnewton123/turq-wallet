# AGENTS.md: Turq MCP Integration & Repository Engineering Guide

This guide serves two audiences:

1. **External AI Agents & MCP Client Integrators** connecting safely to a user's post-quantum Stellar wallet via **Turq MCP**.
2. **Codebase Contributors** building, testing, and auditing the Turq monorepo.

---

## Part 1: Connecting AI Agents via Turq MCP

### Security Model & Core Guarantees

Turq lets AI agents (such as Claude Desktop, Cursor, or custom autonomous agents) read Stellar account state, audit classic accounts, and propose transactions **without ever accessing a 24-word seed phrase or ML-DSA-65 private key**:

- **Zero Key Custody:** The MCP server (`turq-server`) holds zero mnemonics and zero ML-DSA signing keys.
- **Revocable Scoped Tokens (`turq_tok_...`):** Every agent receives a dedicated bearer token bound to a single `C...` Smart Account, explicit permission scopes, per-transaction and rolling 24-hour XLM/token stroop caps, optional recipient/contract allowlists, and an expiration timestamp.
- **Human-in-the-Loop ML-DSA Approval:** State-changing proposals (`turq_propose_transfer`, `turq_propose_contract_call`) never broadcast automatically. They create a `PENDING_APPROVAL` record and return an **Approval Link** (`approval_url`). Execution happens only after the human owner reviews the summary and risk flags in **Turq Wallet** and signs with **ML-DSA-65** in the browser.
- **Instant Kill Switches:** Revoking the scoped token or activating **Emergency Pause** immediately blocks all MCP proposals and cancels any pending unsigned approvals.

---

### Quick Pairing Configuration

Generate a **Scoped Agent Token** inside **Turq Wallet → Assistants**, then configure your MCP client using either **Streamable HTTP** (recommended when `turq-server` is running) or **Stdio**.

#### Option A: Streamable HTTP (Claude Desktop / Cursor / Remote-Capable MCP Clients)

Ensure `turq-server` is running (`cargo run -p turq-server`, listening on `http://127.0.0.1:4000`), then add:

```json
{
  "mcpServers": {
    "turq-wallet": {
      "url": "http://127.0.0.1:4000/mcp",
      "headers": {
        "Authorization": "Bearer turq_tok_REPLACE_WITH_SCOPED_TOKEN"
      }
    }
  }
}
```

#### Option B: Local Stdio Transport

For clients that spawn local stdio MCP processes directly:

```json
{
  "mcpServers": {
    "turq-wallet": {
      "command": "cargo",
      "args": ["run", "--quiet", "-p", "turq-server", "--", "--mcp-stdio"],
      "env": {
        "TURQ_AGENT_TOKEN": "turq_tok_REPLACE_WITH_SCOPED_TOKEN",
        "TURQ_DB_PATH": "./data/turq.db",
        "STELLAR_RPC_URL": "https://soroban-testnet.stellar.org"
      }
    }
  }
}
```

#### Option C: Headless CLI Verification (`turq-agent-demo`)

Authenticate with a pre-issued `TURQ_AGENT_TOKEN` over Streamable HTTP and run the end-to-end MCP tool sequence (`list_all_tools`, `turq_get_wallet_overview`, `turq_get_policy_status`, `turq_list_dapps`, optional `turq_audit_classic_account`, `turq_propose_transfer`, optional `turq_get_approval_status` polling, and `turq_list_recent_activity`) from any terminal without Claude Desktop:

```bash
TURQ_AGENT_TOKEN="turq_tok_REPLACE_WITH_SCOPED_TOKEN" cargo run -p turq-agent-demo -- \
  --mcp-url http://127.0.0.1:4000/mcp \
  --recipient GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF \
  --amount-stroops 10000000
```

Supported CLI flags (override environment variables where applicable):

- `--mcp-url <url>`: Streamable HTTP endpoint (overrides `TURQ_MCP_URL`, default `http://127.0.0.1:4000/mcp`).
- `--recipient <address>`: Transfer destination `G...` or `C...` (overrides `TURQ_DEMO_RECIPIENT`, default `GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF`).
- `--audit-address <g_address>`: Optional classic `G...` address for `turq_audit_classic_account` (overrides `TURQ_DEMO_AUDIT_ADDRESS`; omitted falls back to `--recipient` when it starts with `G`).
- `--amount-stroops <i128>`: Strictly positive transfer amount in stroops (default `10000000`, i.e., `1 XLM`).
- `--poll-timeout-secs <u64>`: Positive timeout in seconds when polling `turq_get_approval_status` every `2s` (default `120`).
- `--no-wait`: Skip polling `turq_get_approval_status` after queueing the proposal and proceed directly to `turq_list_recent_activity`.

---

### Turq MCP Tool Reference (8 Tools)

All amounts are denominated in **stroops** (`1 XLM = 10,000,000 stroops`, `10^7`) as base-10 integer strings to prevent floating-point precision loss. See [docs/mcp-protocol.md](./docs/mcp-protocol.md) for complete JSON input/output schemas.

| Tool Name                    | Mode            | Required Scope          | Purpose                                                                                                                                                                            |
| :--------------------------- | :-------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turq_get_wallet_overview`   | Read-only       | `read:balances`         | Returns the bound `C...` Smart Account address, deployment state, XLM/SAC balances, and frozen status.                                                                             |
| `turq_get_policy_status`     | Read-only       | `read:policy`           | Returns token scopes, per-tx cap, 24h rolling spent/remaining budget, allowlists, and token expiry.                                                                                |
| `turq_audit_classic_account` | Read-only       | `read:audit`            | Audits any classic `G...` address for Ed25519 exposure, signers/thresholds, asset compliance flags (`clawback`, `auth_required`), and migration readiness.                         |
| `turq_list_dapps`            | Read-only       | `read:dapps`            | Lists curated Stellar ecosystem and live Testnet Soroban dApps (`TurqPulse`, SACs, DeFi, Oracles) with contract IDs and method specs.                                              |
| `turq_propose_transfer`      | State-proposing | `propose:transfer`      | Validates policy limits, simulates on Stellar RPC, attaches risk flags, queues an approval request, and returns `approval_id` + `approval_url`.                                    |
| `turq_propose_contract_call` | State-proposing | `propose:contract_call` | Validates contract allowlist and budget, simulates an external Soroban invocation, and queues it for human ML-DSA-65 approval.                                                     |
| `turq_get_approval_status`   | Read-only       | `read:activity`         | Polls an `approval_id` for state transitions (`PENDING_APPROVAL`, `SUBMITTING`, `APPROVED_SETTLED`, `REJECTED`, `EXPIRED`, `FAILED_ONCHAIN`, `CANCELLED_BY_FREEZE`) and `tx_hash`. |
| `turq_list_recent_activity`  | Read-only       | `read:activity`         | Returns recent agent proposals, approvals, rejections, and settled Testnet transaction hashes.                                                                                     |

---

### Agent Interaction Playbook

Follow this behavioral loop when operating on a user's Turq Wallet:

1. **Preflight Before Acting:** Call `turq_get_wallet_overview` and `turq_get_policy_status` first to confirm the wallet is not frozen (`is_frozen == false`) and verify remaining 24h budget and allowlists.
2. **Audit Before Migrating:** Before proposing transfers from or interacting with a classic `G...` account, call `turq_audit_classic_account` and report any `AUTH_CLAWBACK_ENABLED`, `AUTH_REQUIRED`, or `AUTH_REVOCABLE` asset flags to the user.
3. **Never Claim Settlement Prematurely:** `turq_propose_transfer` and `turq_propose_contract_call` only **queue** an action. Always present the user with:
   - Exact recipient / target contract, method, and human-readable amount (`stroops` converted to asset units),
   - Any returned `risk_flags` (e.g., `NEW_RECIPIENT`, `UNVERIFIED_CONTRACT`, `LARGE_AMOUNT`), and
   - The clickable `approval_url` so the user can approve and sign with **ML-DSA-65** in Turq Wallet.
4. **Poll & Verify On-Chain:** Poll `turq_get_approval_status` (with backoff, e.g., every 2–3 seconds) until terminal status — both `PENDING_APPROVAL` and `SUBMITTING` are non-terminal. Report the final Stellar Testnet `tx_hash` and explorer URL (`stellar_lab_url`, pointing to StellarExpert Testnet) only after `status == "APPROVED_SETTLED"`.
5. **Respect Policy & Freeze Rejections Cleanly:** Never attempt to split a blocked transfer into multiple smaller proposals to evade `per_tx_limit` or `daily_limit`. If `POLICY_LIMIT_EXCEEDED`, `RECIPIENT_NOT_ALLOWLISTED`, `TOKEN_REVOKED`, or `WALLET_FROZEN` is returned, explain the exact constraint to the user and stop.

---

## Part 2: Repository Engineering & Contributor Guidelines

### Monorepo Boundaries

| Workspace Path           | Language / Runtime                       | Responsibility                                                                                                                                                                                                                                                                                                                                                    |
| :----------------------- | :--------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/turq-account` | Rust (`#![no_std]`, `wasm32v1-none`)     | Post-quantum `CustomAccountInterface` verifying ML-DSA-65 via Protocol 30 (`CAP-0087`)                                                                                                                                                                                                                                                                            |
| `contracts/turq-factory` | Rust (`#![no_std]`, `wasm32v1-none`)     | Deterministic `C...` deployment from `SHA-256("turq:account:v1" \|\| pk)`                                                                                                                                                                                                                                                                                         |
| `contracts/turq-pulse`   | Rust (`#![no_std]`, `wasm32v1-none`)     | On-chain savings vault and post-quantum attestation contract                                                                                                                                                                                                                                                                                                      |
| `crates/turq-crypto`     | Rust (native + `wasm32-unknown-unknown`) | BIP-39, HKDF-SHA256, ML-DSA-65, Argon2id/AES-256-GCM vault, `zeroize`                                                                                                                                                                                                                                                                                             |
| `crates/turq-types`      | Rust                                     | Shared policy, audit, error, and approval domain models                                                                                                                                                                                                                                                                                                           |
| `crates/turq-server`     | Rust (`tokio`, `axum`, `rmcp`, `sqlx`)   | Relayer, classic auditor, SQLite approval queue, REST/SSE API, and MCP server                                                                                                                                                                                                                                                                                     |
| `crates/turq-agent-demo` | Rust                                     | Standalone terminal MCP client exercising full agent flow                                                                                                                                                                                                                                                                                                         |
| `packages/eslint-config` | JavaScript / ESM (`@turq/eslint-config`) | Shared flat ESLint configuration presets (`@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals`) for workspace packages, apps, and scripts                                                                                                                                                                                                    |
| `packages/wallet-core`   | TypeScript (`@turq/wallet-core`)         | Shared types, stroop helpers, XDR/API client, IndexedDB vault, crypto worker, and `turq-crypto` WASM bindings                                                                                                                                                                                                                                                     |
| `packages/wallet-ui`     | TypeScript (React, `@turq/wallet-ui`)    | Shared wallet views, review components, `WalletProvider`, `PlatformAdapterProvider` (for `apps/web` and `apps/extension`), shared primitives (`BrandLogoPicture`), theme toggle, stylesheets (`base.css`, `a11y.css`, `fonts.css`), `@turq/wallet-ui/asset-manifest`, and canonical assets (`packages/wallet-ui/assets/`) consumed across all three frontend apps |
| `apps/web`               | TypeScript (Next.js App Router)          | Standalone consumer Web Wallet (dark & light themes), `turq-crypto` WASM UI, and dynamic cross-origin `preconnect` hints (`RootLayout` / `getPreconnectOrigins`) for valid non-loopback HTTP(S) `NEXT_PUBLIC_TURQ_API_URL` and `NEXT_PUBLIC_STELLAR_RPC_URL` origins                                                                                              |
| `apps/extension`         | TypeScript (WXT + React + Vite)          | Multi-browser wallet extension (Chrome, Brave, Edge, Opera, Firefox) with SEP-60 (`xyz.turqwallet`) + SEP-43 and legacy `window.turq` providers                                                                                                                                                                                                                   |
| `apps/pulse`             | TypeScript (React + Vite)                | Standalone TurqPulse XLM and USDC savings vault dApp (`https://pulse.turqwallet.xyz`) consuming `@turq/wallet-core` and `@turq/wallet-ui` primitives, theme toggle, stylesheets (`base.css`, `fonts.css`), `@turq/wallet-ui/asset-manifest`, and canonical assets                                                                                                 |

### Non-Negotiable Cryptographic & Security Invariants

1. **Zero Server Custody:** Never accept, log, transmit, or store a 24-word mnemonic, BIP-39 seed, HKDF output, or ML-DSA-65 secret key in `crates/turq-server`, SQLite, URLs, or server logs.
2. **Strict FIPS 204 Context Separation:**
   - Soroban on-chain `__check_auth` MUST use `b"turq:soroban-auth:v1"` (`20` bytes) over the 32-byte host `signature_payload`.
   - Off-chain personal/dApp message signing MUST use `b"turq:message:v1"` (`15` bytes) over the domain-bound `Turq Signed Message` digest and MUST reject reserved `turq-admin:` domains.
   - Browser-to-server administrative proofs MUST use `b"turq:admin-proof:v1"` (`19` bytes) over the domain-bound `Turq Signed Message` digest (`domain = "turq-admin:v1"`).
   - Never pass an empty context or share a context string across protocols.
3. **Two-Pass Soroban Simulation:** Always run **Recording Mode** simulation first to extract `SorobanAuthorizationEntry` preimages, sign with ML-DSA-65 (`3,309` bytes) in the browser, and then run **Enforcing Mode** simulation before submission so CPU instructions (~2.74M) and footprint bytes (~5.3 KB) are accurately metered.
4. **Secret Zeroization:** Wrap all mnemonic buffers, HKDF seeds, expanded signing keys (`4,032` bytes), and Argon2id wrapping keys in `Zeroize` / `ZeroizeOnDrop` types in `crates/turq-crypto`.
5. **Relayer XDR Hardening:** Before sponsoring fees, `crates/turq-server` MUST parse incoming XDR and verify that:
   - The transaction contains exactly one `InvokeHostFunction` (or `ExtendFootprintTtl` / `RestoreFootprint`) operation,
   - Neither the operation `source` nor any `SorobanAuthorizationEntry` references the relayer's `G...` fee-payer address, and
   - Resource fees and inclusion fees do not exceed configured per-transaction ceilings.
6. **Integer Stroop Accounting:** Represent all balances, spending caps, and rolling 24h totals as `i128` stroops (never IEEE-754 floats).
7. **Deterministic Contract Hygiene:** Keep `#![no_std]` contracts within the 128 KB WASM limit, use a single `#[contracttype] enum DataKey`, avoid unbounded loops in `__check_auth`, and extend persistent/instance TTLs explicitly on state writes.

### Pre-Commit Verification Gate

Running `pnpm install` automatically configures the repository's Lefthook `pre-commit` hook (`lefthook.yml`) via the root `prepare` script—no global `lefthook` binary is required. Before every commit, the hook runs `cargo fmt --all -- --check` for staged Rust files, `pnpm exec prettier --check` (`frontend-fmt`) for staged `.ts`, `.tsx`, `.mts`, `.mjs`, `.js`, `.json`, `.css`, `.html`, `.yml`, `.yaml`, `.md`, and `.mdx` files, `actionlint` (`workflow-lint`, with `shellcheck` integration when installed) across all workflows for staged `.github/workflows/*.{yml,yaml}` and `.github/actions/**` changes, `node scripts/verify-ci-path-filters.mjs` (`ci-path-filters`) for staged CI workflow (including `.github/workflows/release-governance-check.yml`), release governance config (`.github/release-governance.json`), composite action (`.github/actions/**`), `lefthook.yml`, parity script (`scripts/verify-ci-path-filters.mjs`, `scripts/verify-api-docs-parity.mjs`, `scripts/verify-security-docs-parity.mjs`), contributor guide (`AGENTS.md`, `CONTRIBUTING.md`), UX docs parity reference doc (`docs/security-and-testing.md`, `.github/PULL_REQUEST_TEMPLATE.md`), workspace manifest, app script (`apps/*/scripts/**`), app test (`apps/*/tests/**`), or package guardrail test (`packages/*/src/**/__tests__/*.{ts,tsx}`) changes, `node scripts/verify-api-docs-parity.mjs` (`api-docs-parity`) for staged `.env.example`, Mintlify API/MCP/architecture/security/skill docs (`mintlify/openapi.yaml`, `mintlify/api-reference.mdx`, `mintlify/architecture.mdx`, `mintlify/post-quantum-security.mdx`, `mintlify/mcp-tools-reference.mdx`, `mintlify/wallet-review-and-approvals.mdx`, `mintlify/agent-mcp-setup.mdx`, `mintlify/skill.md`), `AGENTS.md`, `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, `docs/mcp-protocol.md`, `apps/extension/package.json`, `scripts/verify-api-docs-parity.mjs`, or checked Rust source changes, `node scripts/verify-security-docs-parity.mjs` (`security-docs-parity`) for staged security-header, extension session-sealing/config, CSP report endpoint, `scripts/verify-security-docs-parity.mjs`, or security doc (`apps/extension/README.md`, `docs/cryptography.md`, `docs/security-and-testing.md`, `mintlify/post-quantum-security.mdx`) changes, `pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts` (`ux-docs-parity`) for staged `docs/ux-and-design-system.md`, `docs/dapp-integration.md`, `mintlify/dapp-integration.mdx`, `mintlify/quickstart.mdx`, `mintlify/architecture.mdx`, `mintlify/smart-accounts-and-recovery.mdx`, `apps/pulse/src/App.tsx`, `apps/pulse/src/index.css`, `packages/wallet-ui/src/styles/base.css`, `packages/wallet-ui/src/styles/a11y.css`, `packages/wallet-ui/package.json`, `packages/wallet-ui/src/components/__tests__/semantic-html.test.tsx`, `packages/wallet-ui/src/components/fluid-button.tsx`, `packages/wallet-ui/src/components/full-approval-screen.tsx`, `packages/wallet-ui/src/components/recovery-phrase-modal.tsx`, `packages/wallet-ui/src/components/segmented-control.tsx`, `packages/wallet-ui/src/components/wallet-tour.tsx`, `packages/wallet-ui/src/primitives.ts`, or `packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts` changes, and strict ESLint checks for staged `.ts`, `.tsx`, `.js`, and `.mjs` files (plus `.mts` in `apps/web`) across `packages/wallet-core`, `packages/wallet-ui`, `apps/web`, `apps/extension`, `apps/pulse`, and root scripts (`scripts/`, `packages/eslint-config`, and `eslint.config.mjs`), plus `pnpm scripts:test` (`scripts-test`) for staged `.github/release-governance.json`, `scripts/publish-edge-addon.mjs`, `scripts/sync-release-governance.mjs`, `scripts/verify-api-docs-parity.mjs`, `scripts/verify-bundle-guardrails.mjs`, `scripts/verify-ci-path-filters.mjs`, `scripts/verify-security-docs-parity.mjs`, or `scripts/*.test.mjs` changes:

```bash
pnpm install
```

Install `actionlint` and `shellcheck` locally (for example, `brew install actionlint shellcheck` on macOS, or install `shellcheck` via your OS package manager and `actionlint` from [rhysd/actionlint releases](https://github.com/rhysd/actionlint/releases)) so the `workflow-lint` pre-commit hook validates both GitHub Actions expressions and embedded `run:` bash scripts.

Contributors MUST run and pass all checks below with zero warnings or failures before creating any commit:

```bash
# 1. Build Soroban contracts (requires stellar-cli 30.0.0+ and wasm32v1-none)
stellar contract build

# 2. Run all Rust unit, crypto KAT, Soroban contract, SQLite, and concurrency/stress tests
cargo test --workspace

# 3. Build and test browser WASM crypto crate
wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
wasm-pack test --headless --chrome crates/turq-crypto

# 4. Formatting and strict static analysis (zero warnings)
cargo fmt --all -- --check
pnpm format:check # auto-format with: pnpm format
pnpm scripts:lint
pnpm scripts:test
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p turq-crypto --target wasm32-unknown-unknown --all-targets -- -D warnings

# 5. Frontend lint, typecheck, unit tests, build, bundle guardrails, packaging, and E2E
pnpm --filter @turq/wallet-core lint && pnpm --filter @turq/wallet-core typecheck && pnpm --filter @turq/wallet-core test
pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test
cd apps/web && pnpm lint && pnpm typecheck && pnpm test:unit && pnpm build && pnpm test:e2e
cd apps/extension && pnpm lint && pnpm compile && pnpm test && pnpm build:all && pnpm zip:all && pnpm test:e2e
cd apps/pulse && pnpm lint && pnpm typecheck && pnpm test && pnpm build
# Post-build startup bundle guardrails (run per target after building a single app, or `pnpm verify:bundles` for all three):
node scripts/verify-bundle-guardrails.mjs --target web
node scripts/verify-bundle-guardrails.mjs --target extension
node scripts/verify-bundle-guardrails.mjs --target pulse
pnpm verify:bundles # defaults to --target all; requires fresh builds for web, extension, and pulse

# 6. Mintlify documentation validation, API docs / OpenAPI parity & security docs parity (or without global install: npx --yes mint@4.3.206 validate && npx --yes mint@4.3.206 broken-links)
pnpm verify:api-docs # runs node scripts/verify-api-docs-parity.mjs
pnpm verify:security-docs # runs node scripts/verify-security-docs-parity.mjs
cd mintlify && mint validate && mint broken-links

# 7. GitHub Actions workflow, inline shell linting & CI path-filter parity (requires actionlint and shellcheck in PATH)
actionlint -shellcheck "$(command -v shellcheck)"
pnpm verify:ci-filters

# 8. Rust and JavaScript dependency security & license audits (requires cargo-deny in PATH)
cargo deny check advisories licenses bans sources
pnpm audit:js # runs pnpm audit --audit-level=high
```

#### Path-Scoped CI Job Matrix

`.github/workflows/ci.yml` triggers on `push` (to `main`), `pull_request`, `merge_group` (for GitHub Merge Queue), and `workflow_dispatch` (for on-demand full CI runs via GitHub Actions or `gh workflow run ci.yml`). Concurrency cancellation (`cancel-in-progress`) applies only to `pull_request` events; `push`, `merge_group`, and `workflow_dispatch` runs execute in isolated per-run concurrency groups (`github.run_id`) and never cancel each other.

The workflow always runs the lightweight `changes` job, the standalone `frontend-format` (`pnpm format:check`, `pnpm scripts:lint`, and `pnpm scripts:test` covering all six `scripts/*.test.mjs` suites) job, and the final `ci-status` aggregator gate (`CI Status`, `if: always()`), and scopes the heavy CI jobs to the monorepo areas touched by each `pull_request`, `main` `push`, or `merge_group` (diffing `github.event.merge_group.base_sha` against `HEAD`, failing open to full CI if the base commit is missing or the diff fails). Manual `workflow_dispatch` runs always enable the full CI matrix (`fallback=true`). Rust tool versions and build artifact handling are centralized in shared composite actions and manifests: `.github/actions/load-rust-tool-versions`, `.github/actions/rust-artifacts-manifest.txt`, `.github/actions/load-rust-artifact-paths`, `.github/actions/save-rust-artifacts`, and `.github/actions/restore-rust-artifacts`. In `changes`, the workflow loads pinned `STELLAR_CLI_VERSION` and `WASM_PACK_VERSION` via `.github/actions/load-rust-tool-versions`, computes a content-addressed `rust_artifacts_cache_key` from `runner.os`, those tool versions, and hashes of `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `contracts/**`, `crates/**`, `.github/actions/rust-artifacts-manifest.txt`, and `.github/workflows/reusable-rust-build.yml`, resolves artifact paths via `.github/actions/load-rust-artifact-paths` (backed by `.github/actions/rust-artifacts-manifest.txt`), and checks `actions/cache/restore` (`lookup-only: true`) to expose `rust_artifacts_cached`. On JavaScript-only runs with a warm cache (`rust_artifacts_cached == 'true'`), `rust-build-artifacts` is **skipped** and `shared-packages` / `web-wallet` / `extension-e2e` start immediately after `changes`, restoring the prebuilt Soroban WASMs, `packages/wallet-core/wasm/`, and `target/debug/turq-server` from cache via `.github/actions/restore-rust-artifacts`; on Rust changes, CI config changes, `workflow_dispatch`, or a cache miss, `rust-build-artifacts` compiles fresh outputs, enforces the 128 KB Soroban limit, populates the cache and uploads `turq-build-artifacts` via `.github/actions/save-rust-artifacts` for downstream jobs:

| Changed Paths (`changes` output)                                                                                                                                                                                                                                                                                      | CI Jobs Triggered                                                                                                                                                                                                          | Matching Local Verification Steps                                                                                                                                                                                                                                                                       |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `contracts/**`, `crates/**`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` (`rust`)                                                                                                                                                                                                                               | `dependency-audit`, `rust-build-artifacts`, `rust-lint-and-test`, `shared-packages`, `web-wallet`, `extension-e2e`, `api-docs-parity`                                                                                      | Steps 1–4 (Rust, Soroban, WASM), `packages/wallet-core`, `apps/web`, & `apps/extension` checks in Step 5, `pnpm verify:api-docs` in Step 6, plus `cargo deny check` in Step 8                                                                                                                           |
| `packages/wallet-core/**` (`wallet_core`)                                                                                                                                                                                                                                                                             | `rust-build-artifacts` (only on cache miss), `shared-packages`, `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`, `security-docs-parity`                                                                                | Steps 1–4 (for `turq-crypto` WASM / `turq-server` artifacts), all Step 5 workspace checks, plus `pnpm verify:security-docs` in Step 6                                                                                                                                                                   |
| `packages/wallet-ui/**` (`wallet_ui`)                                                                                                                                                                                                                                                                                 | `rust-build-artifacts` (only on cache miss), `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`                                                                                                                           | `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test`, plus `apps/web`, `apps/extension`, and `apps/pulse` checks in Step 5 (with fresh WASM/server artifacts from Steps 1 & 3)                                                         |
| `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `packages/eslint-config/*`, `scripts/verify-bundle-guardrails.mjs` (`workspace_js`)                                                                                                                                                    | `dependency-audit`, `rust-build-artifacts` (only on cache miss), `shared-packages`, `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`                                                                                    | All Step 5 frontend workspace checks plus `pnpm audit:js` in Step 8                                                                                                                                                                                                                                     |
| `apps/web/scripts/mock-stellar-testnet.mjs`, `apps/web/scripts/mock-stellar-testnet.d.ts` (`shared_e2e_mock`, `web`), `scripts/turq-server-harness.mjs`, `scripts/turq-server-harness.d.ts` (`shared_e2e_mock`)                                                                                                       | `rust-build-artifacts` (only on cache miss), `wallet-ui` (for `web`), `web-wallet`, `extension-e2e`, `security-docs-parity` (for `web`)                                                                                    | `packages/wallet-ui`, `apps/web`, and `apps/extension` checks in Step 5 (with fresh WASM/server artifacts from Steps 1 & 3)                                                                                                                                                                             |
| `apps/web/**` (`web`)                                                                                                                                                                                                                                                                                                 | `rust-build-artifacts` (only on cache miss), `wallet-ui`, `web-wallet`, `security-docs-parity`                                                                                                                             | `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test`, `apps/web` lint, typecheck, unit, build, bundle guardrails (`--target web`), and E2E commands in Step 5, plus `pnpm verify:security-docs` in Step 6                              |
| `apps/extension/package.json` (`extension`, `api_docs_parity`)                                                                                                                                                                                                                                                        | `rust-build-artifacts` (only on cache miss), `wallet-ui`, `extension-e2e`, `api-docs-parity`, `security-docs-parity`                                                                                                       | `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test`, `apps/extension` commands in Step 5 (including `--target extension` bundle guardrails), plus `pnpm verify:api-docs` and `pnpm verify:security-docs` in Step 6                    |
| `apps/extension/**` (`extension`)                                                                                                                                                                                                                                                                                     | `rust-build-artifacts` (only on cache miss), `wallet-ui`, `extension-e2e`, `security-docs-parity`                                                                                                                          | `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test`, `apps/extension` commands in Step 5 (including `--target extension` bundle guardrails), plus `pnpm verify:security-docs` in Step 6                                               |
| `apps/pulse/**` (`pulse`)                                                                                                                                                                                                                                                                                             | `wallet-ui`, `pulse`, `security-docs-parity`                                                                                                                                                                               | `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test`, `cd apps/pulse && pnpm lint && pnpm typecheck && pnpm test && pnpm build`, `node scripts/verify-bundle-guardrails.mjs --target pulse`, and `pnpm verify:security-docs` in Step 6 |
| `AGENTS.md`, `docs/mcp-protocol.md`, `docs/architecture.md`, `README.md`, `.env.example` (`api_docs_parity`)                                                                                                                                                                                                          | `api-docs-parity`                                                                                                                                                                                                          | `pnpm verify:api-docs` in Step 6                                                                                                                                                                                                                                                                        |
| `docs/security-and-testing.md` (`api_docs_parity`, `security_docs_parity`)                                                                                                                                                                                                                                            | `api-docs-parity`, `security-docs-parity`                                                                                                                                                                                  | `pnpm verify:api-docs` and `pnpm verify:security-docs` in Step 6                                                                                                                                                                                                                                        |
| `docs/cryptography.md`, `scripts/verify-security-docs-parity.mjs` (`security_docs_parity`)                                                                                                                                                                                                                            | `security-docs-parity`                                                                                                                                                                                                     | `pnpm verify:security-docs` in Step 6                                                                                                                                                                                                                                                                   |
| `docs/ux-and-design-system.md`, `docs/dapp-integration.md` (`ux_docs_parity`)                                                                                                                                                                                                                                         | `wallet-ui`                                                                                                                                                                                                                | `pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts` (or `pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test` in Step 5)                                                                           |
| `mintlify/dapp-integration.mdx`, `mintlify/quickstart.mdx`, `mintlify/architecture.mdx`, `mintlify/smart-accounts-and-recovery.mdx` (`docs`, `ux_docs_parity`)                                                                                                                                                        | `docs`, `api-docs-parity`, `security-docs-parity`, `wallet-ui`                                                                                                                                                             | Step 6 (`pnpm verify:api-docs`, `pnpm verify:security-docs`, and `cd mintlify && mint validate && mint broken-links`) plus `pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts` (or `@turq/wallet-ui` checks in Step 5)                                             |
| `mintlify/**` (other files), `scripts/verify-api-docs-parity.mjs` (`docs`)                                                                                                                                                                                                                                            | `docs`, `api-docs-parity`, `security-docs-parity`                                                                                                                                                                          | Step 6 (`pnpm verify:api-docs`, `pnpm verify:security-docs`, and `cd mintlify && mint validate && mint broken-links`)                                                                                                                                                                                   |
| `deny.toml` (`dependency_audit`)                                                                                                                                                                                                                                                                                      | `dependency-audit`                                                                                                                                                                                                         | Step 8 (`cargo deny check advisories licenses bans sources` and `pnpm audit:js`)                                                                                                                                                                                                                        |
| `.github/workflows/*` (excluding `ci.yml` and `reusable-*.yml`), `lefthook.yml` (`workflow_files`)                                                                                                                                                                                                                    | `workflow-lint`                                                                                                                                                                                                            | Step 7 (`actionlint -shellcheck "$(command -v shellcheck)"` and `pnpm verify:ci-filters`)                                                                                                                                                                                                               |
| `.github/workflows/ci.yml`, `.github/workflows/reusable-*.yml`, `.github/actions/*`, `scripts/verify-ci-path-filters.mjs` (`ci_config`, `workflow_files`), `workflow_dispatch`, or missing base diff history                                                                                                          | All 12 jobs (`workflow-lint`, `dependency-audit`, `rust-build-artifacts`, `rust-lint-and-test`, `shared-packages`, `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`, `docs`, `api-docs-parity`, `security-docs-parity`) | Full Pre-Commit Verification Gate (Steps 1–8), including `actionlint -shellcheck "$(command -v shellcheck)"` and `pnpm verify:ci-filters`                                                                                                                                                               |
| Other non-code/non-Mintlify files (e.g., `docs/` except `docs/architecture.md`, `docs/mcp-protocol.md`, `docs/cryptography.md`, `docs/security-and-testing.md`, `docs/ux-and-design-system.md`, and `docs/dapp-integration.md`, root Markdown except `README.md` and `AGENTS.md`, `.github/PULL_REQUEST_TEMPLATE.md`) | `frontend-format`, `changes`, and `ci-status` only (heavy jobs skipped)                                                                                                                                                    | `pnpm format:check` (plus verify Markdown/links as appropriate)                                                                                                                                                                                                                                         |

The `changes` job also runs `node scripts/verify-ci-path-filters.mjs` (`pnpm verify:ci-filters`) on every `pull_request`, `main` `push`, `merge_group`, and `workflow_dispatch` run to verify that `.github/workflows/ci.yml` covers every `workspace:*` dependency, cross-app script import, cross-workspace package guardrail test (`packages/*/src/**/__tests__/*.{ts,tsx}`), generated Rust WASM binding export, every `api-docs-parity`, `security-docs-parity`, and `ux-docs-parity` target path (in both `.github/workflows/ci.yml` and `lefthook.yml`), and contributor and governance documentation parity in `AGENTS.md`, `CONTRIBUTING.md`, `docs/security-and-testing.md`, and `.github/PULL_REQUEST_TEMPLATE.md`.

`ci-status` (`CI Status`) reports on all four trigger types (`push`, `pull_request`, `merge_group`, and `workflow_dispatch`), passes only when all 14 upstream jobs (`frontend-format`, `changes`, `workflow-lint`, `dependency-audit`, `rust-build-artifacts`, `rust-lint-and-test`, `shared-packages`, `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`, `docs`, `api-docs-parity`, `security-docs-parity`) finish with `success` or `skipped`, and fails on any `failure` or `cancelled` result. The `main` branch GitHub Ruleset (`Protect main branch` — enforcing pull requests, strict required status checks so branches must be up to date with `main` before merging, `CI Status` pinned to GitHub Actions app ID `15368`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`) and reconciled via `pnpm release:governance:apply` so pull requests are verified against the latest `main` before merging.

### Extension Release Flow & Artifact Verification

Extension releases are managed by `.github/workflows/release.yml`, which shares its Rust build, dependency-audit, Rust, shared-package, and extension verification gates with `.github/workflows/ci.yml` via reusable workflows (`.github/workflows/reusable-rust-build.yml`, `.github/workflows/reusable-dependency-audit.yml`, `.github/workflows/reusable-rust-verify.yml`, `.github/workflows/reusable-shared-packages.yml`, and `.github/workflows/reusable-extension-verify.yml`) and supports both pre-release dry-runs and tagged release publication. Weekly scheduled workflows also audit `main` proactively: `.github/workflows/dependency-audit-schedule.yml` runs `reusable-dependency-audit.yml` to surface newly disclosed advisories even when no lockfiles change, and `.github/workflows/release-governance-check.yml` runs `node scripts/sync-release-governance.mjs --check` with read-only permissions (`contents: read` + `RELEASE_GOVERNANCE_TOKEN`) to detect live GitHub settings drift or token expiry (trigger manually via `gh workflow run release-governance-check.yml`):

- **Dry-run (`workflow_dispatch`, `dry_run: true` by default):** Trigger `Release Extension` manually on any branch to validate the semver version in `apps/extension/package.json` without requiring a git tag or `origin/main` ancestry (skipping the release governance drift check in `validate-tag` with a warning when `RELEASE_GOVERNANCE_TOKEN` is unset so contributors without admin secrets can still run dry-runs), build the Soroban contract WASMs (with 128 KB size checks), `crates/turq-crypto` web WASM, and `turq-server`, run all four reusable verification workflows in parallel before packaging (dependency security and license audits via `cargo deny check advisories licenses bans sources` and `pnpm audit --audit-level=high`; full Rust verification with `cargo fmt --all -- --check`, Soroban contract builds, native and `wasm32-unknown-unknown` Clippy with `-D warnings`, `cargo test --workspace --locked`, and headless Chrome `wasm-pack test` for `crates/turq-crypto`; shared package verification with `@turq/wallet-core` lint, typecheck, & `pnpm --filter @turq/wallet-core test` and `@turq/wallet-ui` lint, typecheck, & `pnpm --filter @turq/wallet-ui test` (using the freshly built WASM artifacts from `build-wasm`); and extension verification with `apps/extension` `pnpm lint`, `pnpm compile`, `pnpm test`, `pnpm build:all`, `node scripts/verify-bundle-guardrails.mjs --target extension`, and `pnpm test:e2e`), package all 5 browser ZIPs (`chrome`, `brave`, `edge`, `opera`, `firefox`) plus the Firefox `sources` ZIP in a single job via `pnpm zip:all`, verify all 6 archives and `SHA256SUMS.txt`, run `scripts/publish-edge-addon.mjs --dry-run` on the packaged Edge ZIP in `package-extension` without store credentials, and upload the `release-bundle` artifact while skipping SLSA attestation, GitHub Release creation, and `publish-edge-addon`.
- **Tagged release (`push` of `vX.Y.Z`):** Pushing a semver tag matching `apps/extension/package.json` `"version"` first verifies in `validate-tag` that `HEAD` is an ancestor of `origin/main` (`git merge-base --is-ancestor HEAD origin/main`, blocking tags pushed from unmerged branches before any build or attestation job starts), that no GitHub Release already exists for `vX.Y.Z` (`gh release view "$TAG_NAME"`, failing fast so published tags remain immutable—cut a new patch tag instead of reusing an existing tag), and that live GitHub governance settings match `.github/release-governance.json` (`node scripts/sync-release-governance.mjs --check`, using the read-only `RELEASE_GOVERNANCE_TOKEN` Actions secret scoped exclusively to `Administration: read`). After the build, reusable dependency-audit/Rust/shared-package/extension verification, single-job packaging, checksum verification, and `scripts/publish-edge-addon.mjs --dry-run` validation in `package-extension` (without store credentials) succeed, `publish-release` runs inside the protected `release` GitHub deployment environment (declared in `.github/release-governance.json` with required reviewers, `canAdminsBypass: false` so repository admins cannot bypass required reviewers, and a `v*` custom tag deployment policy, alongside an active `refs/tags/v*` tag ruleset blocking deletion and non-fast-forward updates and an active `main` branch ruleset enforcing pull requests, strict `CI Status` checks pinned to GitHub Actions app ID `15368`, deletion protection, and non-fast-forward protection), pausing for explicit reviewer approval before write permissions are granted. Once approved, `publish-release` re-checks that no GitHub Release exists for `vX.Y.Z` before signing SLSA build provenance attestations (`actions/attest-build-provenance`) and creating the immutable GitHub Release via `gh release create ... --verify-tag` (never overwriting published assets). Downstream of `publish-release`, the isolated `publish-edge-addon` job also runs inside the protected `release` environment (`environment: release`), pausing for a second required reviewer approval before submitting `turq-wallet-X.Y.Z-edge.zip` to Microsoft Edge Add-ons via Publish API v1.1 (`scripts/publish-edge-addon.mjs`, consuming `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY` stored exclusively as `release` environment secrets—never as repository-level secrets—so unapproved jobs like `validate-tag` cannot access live store credentials).

Audit or reconcile live GitHub release and `main` branch governance settings locally against `.github/release-governance.json` (requires an authenticated `gh` CLI session or `RELEASE_GOVERNANCE_TOKEN`; `--apply` requires repository admin permissions and leaves unrelated environments such as `staging - mintlify` and unrelated rulesets untouched), or validate/submit an Edge extension ZIP locally via `scripts/publish-edge-addon.mjs` (supports `--dry-run`, `--zip`, `--version`, and `--notes`; live submission without `--dry-run` requires `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY`):

```bash
pnpm release:governance:check
pnpm release:governance:apply
pnpm release:edge:publish --dry-run --zip apps/extension/.output/turq-wallet-<version>-edge.zip --version <version>
```

#### Admin Bootstrap Runbook (One-Time Setup / Drift Recovery)

1. Authenticate as a repository administrator (`gh auth login` / `gh auth status`) and reconcile the `release` environment, `Protect release tags (v*)` tag ruleset, and `Protect main branch` ruleset in one idempotent command:
   ```bash
   pnpm release:governance:apply
   pnpm release:governance:check
   ```
2. Create a fine-grained GitHub Personal Access Token scoped **only** to `isaacnewton123/turq-wallet` with **Repository permissions → Administration: Read-only** (never grant `Administration: write` to GitHub Actions or store write-scoped admin tokens as repository secrets).
3. Save that read-only token as the `RELEASE_GOVERNANCE_TOKEN` repository Actions secret (`gh secret set RELEASE_GOVERNANCE_TOKEN --repo isaacnewton123/turq-wallet` or via **Settings → Secrets and variables → Actions**).
4. Store the Microsoft Edge Add-ons Publish API v1.1 credentials from Microsoft Partner Center (`EDGE_PRODUCT_ID` from **Microsoft Edge → Overview**, and `EDGE_CLIENT_ID` and `EDGE_API_KEY` from **Microsoft Edge → Publish API**) **only** as `release` environment secrets (`gh secret set <NAME> --env release --repo isaacnewton123/turq-wallet` or via **Settings → Environments → `release` → Environment secrets**), and delete any legacy repository-level copies (`gh secret delete <NAME> --repo isaacnewton123/turq-wallet` or **Settings → Secrets and variables → Actions → Repository secrets**).
5. Trigger the scheduled governance drift check (`gh workflow run release-governance-check.yml`) and a manual dry-run of `.github/workflows/release.yml` (`gh workflow run release.yml -f dry_run=true`), and confirm the `Verify GitHub release governance settings` step passes without warnings before cutting a `vX.Y.Z` tag.

Verify published release artifacts locally with:

```bash
sha256sum -c SHA256SUMS.txt
gh attestation verify turq-wallet-<version>-chrome.zip --repo isaacnewton123/turq-wallet
gh attestation verify SHA256SUMS.txt --repo isaacnewton123/turq-wallet
```

For full architectural, cryptographic, contract, protocol, UX, and testing details, consult the documents in [`docs/`](./docs/architecture.md).

End-to-end tests are configured in [`apps/web/e2e.config.ts`](./apps/web/e2e.config.ts) with web E2E specs in [`apps/web/tests/`](./apps/web/tests/) and extension MV3 E2E verification in [`apps/extension/scripts/verify-extension-e2e.mjs`](./apps/extension/scripts/verify-extension-e2e.mjs). Running `cd apps/web && pnpm test:e2e` (or `pnpm test:e2e --reporter list,junit` as in CI) executes [`apps/web/scripts/run-e2e.mjs`](./apps/web/scripts/run-e2e.mjs) in two passes: the non-`recovery` stateless suites in `apps/web/tests/` in parallel across 2 workers (`apps/web/.e2e/parallel`) followed by the `recovery`-tagged `ledger-recovery.e2e.ts` suite in an isolated single-worker pass (`apps/web/.e2e/recovery`) so `resetLedger()` cannot disrupt concurrent tests.
