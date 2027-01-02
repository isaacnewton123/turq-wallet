# System Architecture & Monorepo Design

> **Related Docs:** [Cryptography](./cryptography.md) · [Smart Contracts](./smart-contracts.md) · [MCP Protocol](./mcp-protocol.md) · [dApp Integration](./dapp-integration.md) · [Security & Testing](./security-and-testing.md)

---

## 1. Architectural Principles

**Turq** is structured around three strict boundaries:

1. **Client-Side Key Custody:** All 24-word BIP-39 mnemonic generation, HKDF-SHA256 derivation, NIST FIPS 204 **ML-DSA-65** signing, and local IndexedDB vault encryption execute inside the user's browser via `crates/turq-crypto` compiled to WebAssembly (`wasm32-unknown-unknown`).
2. **Zero-Custody Relayer & MCP Gateway:** `crates/turq-server` coordinates Testnet fee sponsorship, classic `G...` quantum exposure auditing, policy enforcement, and the **Turq MCP** server (`rmcp`). It never handles mnemonics, raw seeds, or ML-DSA secret keys, and its Testnet Ed25519 fee-payer holds zero authorization over any `TurqAccount`.
3. **Protocol 30 On-Chain Post-Quantum Enforcement:** Every state-changing transaction targeting a user's `C...` Smart Account is verified on Stellar Testnet inside `TurqAccount::__check_auth` via `soroban-sdk` 30's `env.crypto().ml_dsa_65_verify` wrapper (invoking the `CAP-0087` `verify_sig_ml_dsa_65` VM host function).

---

## 2. System Topology & Trust Boundaries

```mermaid
flowchart TB
    subgraph ClientDevice["User Device: Trust Boundary A (Secret Custody)"]
        WebUI["apps/web (Next.js App Router)"]
        ExtUI["apps/extension (WXT, SEP-60 / window.turq)"]
        Worker["Web Worker (turq-crypto WASM)"]
        Vault[("IndexedDB (Argon2id + AES-256-GCM)")]
        WebUI <-->|"Sign / Unlock RPC"| Worker
        ExtUI <-->|"Sign / Unlock RPC"| Worker
        Worker <-->|"Encrypted Ciphertext"| Vault
    end

    subgraph ExternalActors["External Actors: Trust Boundary B (Untrusted Input)"]
        Agent["External AI Agent (Claude Desktop / Cursor / turq-agent-demo)"]
        PulseApp["apps/pulse (pulse.turqwallet.xyz)"]
        ExtDapp["External Stellar dApp (SEP-60 / window.turq / Popup / Deep Link)"]
    end

    subgraph Backend["crates/turq-server: Trust Boundary C (Policy & Sponsorship)"]
        RestAPI["Axum REST & SSE API (/api/v1/*)"]
        McpSvc["rmcp Streamable HTTP (/mcp) & Stdio"]
        PolicyEngine["Policy & Risk Engine"]
        SQLite[("SQLite (data/turq.db)")]
        Relayer["Ed25519 Fee-Payer Relayer & SAC Faucet"]
        Auditor["Classic G... Quantum Auditor"]

        RestAPI <--> PolicyEngine
        McpSvc <--> PolicyEngine
        PolicyEngine <--> SQLite
        RestAPI <--> Relayer
        RestAPI <--> Auditor
        McpSvc <--> Auditor
    end

    subgraph Network["Stellar Testnet: Trust Boundary D (On-Chain Consensus)"]
        RPC["Soroban RPC (soroban-testnet.stellar.org)"]
        Horizon["Horizon API (horizon-testnet.stellar.org)"]
        Friendbot["Friendbot Faucet"]
        Factory["TurqFactory Contract"]
        SmartAcct["TurqAccount Contract (C...)"]
        Pulse["TurqPulse & Ecosystem dApps / SACs"]

        RPC --> Factory
        RPC --> SmartAcct
        SmartAcct -->|"require_auth -> __check_auth"| Pulse
    end

    WebUI <-->|"REST / SSE"| RestAPI
    ExtDapp -.->|"postMessage / URL Deep Link"| WebUI
    Agent <-->|"Bearer turq_tok_..."| McpSvc
    Relayer <-->|"Simulate + Submit + XLM SAC Drip"| RPC
    Relayer -->|"Auto-Fund Classic G... Faucet"| Friendbot
    Auditor <-->|"Account, Tx & Asset Lookups"| Horizon
    Auditor <-->|"Ledger Entries & SAC State"| RPC
```

---

## 3. Monorepo Crate & App Responsibilities

| Path                     | Kind                                            | Primary Dependencies                                                                           | Responsibilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :----------------------- | :---------------------------------------------- | :--------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/turq-account` | Soroban Contract (`no_std`)                     | `soroban-sdk = "30"`                                                                           | Implements `CustomAccountInterface::__check_auth` via `env.crypto().ml_dsa_65_verify` (`CAP-0087` `verify_sig_ml_dsa_65`), on-chain freeze lock, per-tx spend cap, signer rotation, and gated WASM upgrades.                                                                                                                                                                                                                                                                                          |
| `contracts/turq-factory` | Soroban Contract (`no_std`)                     | `soroban-sdk = "30"`                                                                           | Deterministic account deployer computing `salt = SHA-256("turq:account:v1" \|\| pk)` so every 24-word phrase maps to a unique `C...` address.                                                                                                                                                                                                                                                                                                                                                         |
| `contracts/turq-pulse`   | Soroban Contract (`no_std`)                     | `soroban-sdk = "30"`                                                                           | On-chain Soroban contract implementing a SEP-41 savings vault (`deposit` / `withdraw` / `balance_of`) and attestation registry (`attest` / `get_attestation`). The `apps/pulse` UI exposes the XLM and USDC savings vault.                                                                                                                                                                                                                                                                            |
| `crates/turq-crypto`     | Rust Library + `cdylib` WASM                    | `bip39`, `hkdf`, `sha2`, `ml-dsa`, `argon2`, `aes-gcm`, `zeroize`, `wasm-bindgen`              | Deterministic key derivation, FIPS 204 signing/verification, domain-bound message hashing, and encrypted browser vault serialization.                                                                                                                                                                                                                                                                                                                                                                 |
| `crates/turq-types`      | Rust Shared Types                               | `serde`, `schemars`, `thiserror`                                                               | Shared structs for wallet status, scoped tokens, policy limits, risk flags, approval states, and quantum audit reports.                                                                                                                                                                                                                                                                                                                                                                               |
| `crates/turq-server`     | Rust Async Service                              | `tokio`, `axum`, `rmcp`, `sqlx` (SQLite), `reqwest`, `ed25519-dalek`                           | Hosts REST/SSE endpoints, `/mcp` Streamable HTTP & `--mcp-stdio`, SQLite persistence, classic `G...` auditor, and Testnet fee-payer relayer.                                                                                                                                                                                                                                                                                                                                                          |
| `crates/turq-agent-demo` | Rust CLI Binary                                 | `rmcp` (client + `transport-streamable-http-client-reqwest`), `tokio`, `turq-types`, `zeroize` | Command-line MCP client authenticating with `TURQ_AGENT_TOKEN` over Streamable HTTP to list tools, inspect wallet overview, policy, and dApps, run an optional classic `G...` audit, propose a transfer, optionally poll approval status, and fetch recent activity.                                                                                                                                                                                                                                  |
| `packages/eslint-config` | Shared ESLint Config (`@turq/eslint-config`)    | `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals`                      | Shared flat ESLint configuration presets for TypeScript, React, and Node.js workspace scripts consumed across packages and apps.                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/wallet-core`   | Shared TypeScript Package (`@turq/wallet-core`) | `@stellar/stellar-sdk`, `qrcode`                                                               | Shared domain types, stroop formatting, XDR/API client, IndexedDB vault, Web Worker crypto handler (`@turq/wallet-core/crypto/worker`), and `turq-crypto` WASM bindings.                                                                                                                                                                                                                                                                                                                              |
| `packages/wallet-ui`     | Shared React UI Package (`@turq/wallet-ui`)     | `@turq/wallet-core`, `react`, `lucide-react`                                                   | Shared wallet views (`PortfolioView`, `SendSignView`, `ExploreView`, `AuditView`, `AgentsView`, `SettingsView`, approval/onboarding flows), `WalletProvider`, `PlatformAdapterProvider`, accessibility primitives (`@turq/wallet-ui/primitives`, `@turq/wallet-ui/theme-toggle`), `BrandLogoPicture` (`@turq/wallet-ui/brand-logo`), shared stylesheets (`base.css`, `a11y.css`, `fonts.css`), `@turq/wallet-ui/asset-manifest`, and canonical brand/icon/font assets (`packages/wallet-ui/assets/`). |
| `apps/web`               | Next.js App Router (TS)                         | `next`, `react`, `@turq/wallet-core`, `@turq/wallet-ui`, Tailwind CSS                          | Standalone consumer Web Wallet (dark & light themes) hosting the WASM signer, Explore/dApps hub, Safety Check & Upgrade, Agent Approval Queue, and dynamic cross-origin `preconnect` hints for configured API/RPC origins.                                                                                                                                                                                                                                                                            |
| `apps/extension`         | WXT Extension (TS)                              | `wxt`, `react`, `@turq/wallet-core`, `@turq/wallet-ui`, Tailwind CSS                           | Multi-browser wallet extension (Chrome, Brave, Edge, Opera, Firefox) exposing SEP-60 (`xyz.turqwallet`) + SEP-43 and legacy `window.turq` providers, with popup, side panel/sidebar, full-tab, and `confirm.html` views.                                                                                                                                                                                                                                                                              |
| `apps/pulse`             | React + Vite (TS)                               | `vite`, `react`, `@turq/wallet-core`, `@turq/wallet-ui`, `@stellar/stellar-sdk`, Tailwind CSS  | Standalone TurqPulse XLM and USDC savings vault app (`https://pulse.turqwallet.xyz`) consuming `@turq/wallet-ui` primitives (`BrandLogoPicture`, etc.), theme toggle, stylesheets (`base.css`, `fonts.css`), `@turq/wallet-ui/asset-manifest`, and canonical assets (`packages/wallet-ui/assets/`).                                                                                                                                                                                                   |

All three frontend apps (`apps/web`, `apps/extension`, and `apps/pulse`) consume `packages/wallet-ui` (`@turq/wallet-ui`). `apps/web` and `apps/extension` share full wallet screens through the `PlatformAdapterProvider` boundary exported from `packages/wallet-ui/src/index.ts`, where each host supplies a concrete `PlatformAdapter` implementing navigation, static assets, surface layout (`web` vs. extension popup/side panel/full-tab), API/crypto-worker/XDR/stroops services, and optional extension-specific hooks so shared views stay host-agnostic. `apps/pulse` consumes the lightweight `@turq/wallet-ui/primitives` barrel (including `BrandLogoPicture`), `@turq/wallet-ui/theme-toggle`, `@turq/wallet-ui/styles/base.css`, `@turq/wallet-ui/styles/fonts.css`, and canonical assets from `@turq/wallet-ui/asset-manifest` (`packages/wallet-ui/assets/`) via `turqWalletUiAssetsPlugin` in `apps/pulse/vite.config.ts`.

In `apps/web`, `RootLayout` (`apps/web/src/app/layout.tsx`) also calls `resolveRequestOrigin` and `getPreconnectOrigins` (`apps/web/src/lib/runtime-config.ts`) to emit deduplicated `<link rel="preconnect" href={origin} crossOrigin="anonymous" />` hints for valid, cross-origin, non-loopback HTTP(S) origins derived from `NEXT_PUBLIC_TURQ_API_URL` and `NEXT_PUBLIC_STELLAR_RPC_URL`.

---

## 4. Core Lifecycle Sequences

### 4.1 Deterministic Wallet Creation & Deployment

```mermaid
sequenceDiagram
    actor User
    participant Browser as Turq Wallet + WASM
    participant Server as turq-server
    participant RPC as Stellar Testnet RPC
    participant Factory as TurqFactory (C...)

    User->>Browser: Click "Create Quantum Wallet" & set local passphrase
    Browser->>Browser: Generate 256-bit entropy -> 24 BIP-39 words
    Browser->>Browser: HKDF-SHA256 -> 32B ML-DSA seed -> 1952B pk (sk zeroized after vault encrypt)
    Browser->>Server: POST /api/v1/accounts/deploy { ml_dsa_public_key_hex }
    Server->>Server: Derive deterministic C... address from TurqFactory + pk
    Server->>RPC: Batched getLedgerEntries preflight (factory, optional pulse, C... instance)
    alt Account already deployed (restore flow)
        RPC-->>Server: ContractInstance found (decode on-chain OwnerPk & short-circuit)
    else Fresh account
        Server->>RPC: Submit fee-sponsored TurqFactory.deploy_account(pk) tx (Ed25519 fee-payer)
        RPC-->>Server: Confirmed C... Contract ID + tx_hash
    end
    Server-->>Browser: { c_address, deployed, already_deployed, tx_hash, factory_contract_id }
    Browser->>Browser: Encrypt mnemonic in IndexedDB (Argon2id + AES-256-GCM)
```

_(Note: Stellar Friendbot only funds classic `G...` addresses, not Soroban `C...` contracts. Once deployed, the user can fund their `C...` Smart Account via `POST /api/v1/accounts/{c_address}/fund`, which transfers Testnet XLM through the Native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` from the server's Friendbot-funded `G...` faucet/relayer account.)_

### 4.2 Sponsored ML-DSA-65 Transfer or dApp Call

```mermaid
sequenceDiagram
    actor User
    participant Browser as Turq Wallet + WASM
    participant Server as turq-server Relayer
    participant RPC as Stellar Testnet RPC
    participant Acct as TurqAccount (C...)

    User->>Browser: Initiate XLM/USDC transfer or Soroban dApp call
    Browser->>RPC: Build InvokeHostFunction tx & simulate (Recording Mode)
    RPC-->>Browser: SorobanAuthorizationEntry preimages + latestLedger
    Browser->>Browser: Compute 32B signature_payload = SHA-256(HashIdPreimage)
    User->>Browser: Confirm on full-screen approval view
    Browser->>Browser: WASM signs signature_payload with ML-DSA-65 (ctx = "turq:soroban-auth:v1") -> 3309B sig
    Browser->>RPC: Re-simulate with signed auth entry (Enforcing Mode)
    RPC-->>Browser: Validated __check_auth CPU/footprint/resource fee
    Browser->>Server: POST /api/v1/tx/sponsor { signed_tx_xdr }
    Server->>Server: Validate single InvokeHostFunction & zero fee-payer auth spoofing
    Server->>RPC: Rebuild with relayer G... source, re-simulate Enforcing Mode, sign Ed25519 & send
    RPC->>Acct: Host calls __check_auth -> env.crypto().ml_dsa_65_verify (verify_sig_ml_dsa_65)
    Acct-->>RPC: Ok(()) -> Execute target transfer or dApp call
    Server-->>Browser: { tx_hash, status: "SUCCESS", ledger, fee_stroops, stellar_lab_url }
```

### 4.3 AI Agent Proposal & Human-in-the-Loop Approval

See [MCP Protocol Specification](./mcp-protocol.md#approval-queue-state-machine) for the full state transition diagram covering `turq_propose_transfer` and `turq_propose_contract_call`.

---

## 5. SQLite Persistence Schema (`data/turq.db`)

`crates/turq-server` stores only public account metadata, hashed agent tokens, policy rules, pending XDR proposals, pairing sessions, server metadata, and activity logs. It never stores secret keys:

```sql
CREATE TABLE IF NOT EXISTS wallets (
    c_address       TEXT PRIMARY KEY,          -- StrKey C... smart account address
    ml_dsa_pk_hex   TEXT NOT NULL,             -- 1952-byte ML-DSA-65 public key (3904 hex chars)
    is_frozen       INTEGER NOT NULL DEFAULT 0,-- Mirror of emergency freeze lock (0 or 1)
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scoped_tokens (
    token_id            TEXT PRIMARY KEY,      -- Public identifier (e.g. tok_01J...)
    c_address           TEXT NOT NULL REFERENCES wallets(c_address),
    label               TEXT NOT NULL,         -- e.g. "Claude Desktop"
    token_hash          TEXT NOT NULL UNIQUE,  -- SHA-256(raw turq_tok_... bearer secret)
    scopes_json         TEXT NOT NULL,         -- JSON array of granted scopes
    per_tx_limit_stroop TEXT NOT NULL,         -- i128 encoded as decimal string
    daily_limit_stroop  TEXT NOT NULL,         -- i128 encoded as decimal string
    allowed_recipients  TEXT NOT NULL,         -- JSON array of allowed G.../C... (empty = any with risk flag)
    allowed_contracts   TEXT NOT NULL,         -- JSON array of allowed C... contract IDs
    expires_at          TEXT NOT NULL,
    revoked_at          TEXT,
    created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
    approval_id         TEXT PRIMARY KEY,      -- e.g. apr_01J...
    c_address           TEXT NOT NULL REFERENCES wallets(c_address),
    token_id            TEXT NOT NULL REFERENCES scoped_tokens(token_id),
    kind                TEXT NOT NULL,         -- 'transfer' | 'contract_call'
    status              TEXT NOT NULL,         -- 'PENDING_APPROVAL' | 'SUBMITTING' | 'APPROVED_SETTLED' | 'REJECTED' | 'EXPIRED' | 'FAILED_ONCHAIN' | 'CANCELLED_BY_FREEZE'
    asset_or_contract   TEXT NOT NULL,         -- SAC address or target dApp C... address
    method              TEXT NOT NULL,         -- 'transfer' or Soroban function symbol
    recipient           TEXT,                  -- Destination G.../C... if transfer or single-recipient SEP-41 contract call
    amount_stroops      TEXT NOT NULL DEFAULT '0',
    args_json           TEXT NOT NULL,         -- Human-readable + ScVal JSON arguments
    unsigned_xdr        TEXT NOT NULL,         -- Recording-mode assembled tx awaiting ML-DSA auth sig
    risk_flags_json     TEXT NOT NULL,         -- JSON array e.g. ["NEW_RECIPIENT"]
    summary             TEXT NOT NULL,
    tx_hash             TEXT,
    error_message       TEXT,
    expires_at          TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    c_address       TEXT NOT NULL REFERENCES wallets(c_address),
    actor           TEXT NOT NULL,             -- 'owner' | token_id
    action          TEXT NOT NULL,
    tx_hash         TEXT,
    amount_stroops  TEXT,
    metadata_json   TEXT NOT NULL,
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_nonces (
    c_address   TEXT NOT NULL REFERENCES wallets(c_address),
    nonce       TEXT NOT NULL,                 -- 128-bit random single-use nonce (UUIDv4 / 32-hex)
    expires_at  INTEGER NOT NULL,              -- Unix epoch seconds (timestamp + 60s)
    PRIMARY KEY (c_address, nonce)
);

CREATE TABLE IF NOT EXISTS server_meta (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pairing_sessions (
    pairing_id                      TEXT PRIMARY KEY,
    user_code                       TEXT NOT NULL,
    poll_secret_hash                TEXT NOT NULL,
    client_name                     TEXT NOT NULL,
    client_type                     TEXT,
    requested_scopes_json           TEXT NOT NULL,
    requested_per_tx_limit_stroop   TEXT NOT NULL,
    requested_daily_limit_stroop    TEXT NOT NULL,
    requested_ttl_seconds           INTEGER NOT NULL,
    status                          TEXT NOT NULL,
    c_address                       TEXT REFERENCES wallets(c_address),
    token_id                        TEXT REFERENCES scoped_tokens(token_id),
    rejection_reason                TEXT,
    expires_at                      TEXT NOT NULL,
    created_at                      TEXT NOT NULL,
    updated_at                      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_log_wallet
    ON activity_log (c_address, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_status
    ON approval_requests (c_address, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_created
    ON approval_requests (c_address, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_pending_expires
    ON approval_requests (c_address, expires_at)
    WHERE status = 'PENDING_APPROVAL';

CREATE INDEX IF NOT EXISTS idx_approvals_wallet_recipient_settled
    ON approval_requests (c_address, recipient)
    WHERE status = 'APPROVED_SETTLED';

CREATE INDEX IF NOT EXISTS idx_approval_requests_token_status_created
    ON approval_requests (token_id, status, created_at, amount_stroops);

CREATE INDEX IF NOT EXISTS idx_tokens_wallet_active
    ON scoped_tokens (c_address, revoked_at);

CREATE INDEX IF NOT EXISTS idx_admin_nonces_expires
    ON admin_nonces (expires_at);

CREATE INDEX IF NOT EXISTS idx_pairing_sessions_expires
    ON pairing_sessions (expires_at);
```

---

## 6. Backend REST & SSE API Surface (`turq-server`)

All browser-privileged endpoints (`POST /api/v1/tokens`, `GET /api/v1/tokens/{c_address}`, `DELETE /api/v1/tokens/{id}`, `GET /api/v1/approvals/{c_address}`, `GET /api/v1/approvals/{c_address}/stream`, `GET /api/v1/approvals/item/{approval_id}`, `POST /api/v1/approvals/{id}/reject`, `POST /api/v1/wallets/{c_address}/freeze`, `POST /api/v1/pairing/{pairing_id}/approve`, `POST /api/v1/pairing/{pairing_id}/reject`, and `POST /api/v1/tx/sponsor` when sponsoring footprint-only `ExtendFootprintTtl` or `RestoreFootprint` operations) require a short-lived, single-use ML-DSA-65 administrative proof signed in the browser under `b"turq:admin-proof:v1"` (`X-Turq-Address`, `X-Turq-Timestamp`, `X-Turq-Nonce`, `X-Turq-Signature`) binding `HTTP method + path + body SHA-256 + unique nonce`, verified against the live on-chain `OwnerPk` resolved via leader-follower coalesced RPC lookups (`resolve_active_wallet_pk` in `crates/turq-server/src/auth.rs`, deduplicating concurrent lookups per `c_address` and syncing rotated keys into SQLite) with post-verification replay rejection inside the `60s` validity window (see [Cryptography: Browser-to-Server Administrative Proofs](./cryptography.md#browser-to-server-administrative-proofs-replay-protected)). Before any `resolve_active_wallet_pk` or outbound Soroban RPC lookup, all 10 admin endpoints plus `POST /api/v1/tx/sponsor` and `POST /api/v1/approvals/{approval_id}/submit` enforce pre-authentication `check_admin_auth` sliding-window rate limits (`300/h` per IP, `3000/h` global; HTTP `429 RATE_LIMITED` with `Retry-After`).

| Method & Path                                 | Auth                                                                                                                                              | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :-------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health`                          | Public (rate-limited: `300/h` per IP, `3000/h` global)                                                                                            | Returns server readiness, Soroban RPC protocol version, and Testnet relayer `G...` balance status (caches upstream RPC probes for `5s` via `TURQ_HEALTH_CACHE_TTL_SECS`, `0` disables caching).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/accounts/deploy`                | Public (idempotent, pre-RPC & deploy rate-limited)                                                                                                | Enforces pre-RPC `check_public_rpc` (`300/h` per IP, `3000/h` global) and `peek_deploy` before outbound Soroban RPC preflight, short-circuiting via local SQLite (`is_account_locally_registered`) to preserve idempotent retries when deploy limits are exhausted; otherwise deploys `TurqAccount` via `TurqFactory` under per-IP and global hourly deploy rate limits to prevent fee-payer rent drain.                                                                                                                                                                                                                                                                                           |
| `POST /api/v1/accounts/{c_address}/fund`      | Public (pre-RPC, per-IP, per-wallet & global rate-limited)                                                                                        | Enforces pre-RPC `check_public_rpc` (`300/h` per IP, `3000/h` global), verifies local SQLite wallet presence, and runs `peek_fund` before `is_contract_deployed` RPC lookup; transfers Testnet XLM (e.g., 100 XLM) to a deployed `TurqAccount` `C...` address via Native XLM SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) from the Friendbot-funded server faucet `G...` account.                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/accounts/{c_address}`            | Public (rate-limited: `300/h` per IP, `3000/h` global)                                                                                            | Queries on-chain deployment status, `OwnerPk`, and `TurqAccount` policy (`Frozen`, optional `MaxPerTx`) in a single `getLedgerEntries` `ContractInstance` read (`inspect_contract_instance` / `decode_contract_instance_from_ledger_entry` in `crates/turq-server/src/stellar_rpc.rs`) alongside XLM/SAC balances.                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/v1/accounts/{c_address}/activity`   | Public (rate-limited: `300/h` per IP, `3000/h` global)                                                                                            | Returns recent wallet activity items (optional `?limit=` clamped to `1..=100`, default `50`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/v1/tx/prepare`                     | Public (rate-limited: `60/h` per IP, `300/h` global)                                                                                              | Runs Recording Mode simulation for a single Soroban contract call and returns validated `unsigned_tx_xdr` and `latest_ledger`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/tx/sponsor`                     | Validated XDR + ML-DSA auth (or Owner ML-DSA proof for footprint ops; pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global + sponsor cap) | Enforces pre-auth `check_admin_auth` (`300/h` per IP, `3000/h` global) before `resolve_active_wallet_pk` / Soroban RPC lookups; validates `InvokeContract`, `ExtendFootprintTtl`, or `RestoreFootprint` XDR (footprint-only operations require the four `turq:admin-proof:v1` headers and fail with `WALLET_FROZEN` if Emergency Freeze is active), Enforcing-mode simulates, signs outer envelope with Testnet fee-payer, submits to Soroban RPC, and returns `stellar_lab_url` pointing to StellarExpert Testnet.                                                                                                                                                                                |
| `GET /api/v1/audit/{g_address}`               | Public (rate-limited: `300/h` per IP, `3000/h` global)                                                                                            | Runs classic `G...` quantum exposure and asset compliance audit (see [Quantum Audit & Migration](./quantum-audit-and-migration.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /api/v1/dapps`                           | Public                                                                                                                                            | Serves curated Explore / dApps metadata and live Testnet `TurqPulse` deployment IDs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/v1/tokens`                         | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Issues a new `turq_tok_...` scoped agent token and persists its SHA-256 hash and policy limits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/v1/tokens/{c_address}`              | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Lists active, expired, and revoked scoped agent tokens with server-computed `status` and 24h budget consumption.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `DELETE /api/v1/tokens/{token_id}`            | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Immediately revokes a scoped agent token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/v1/approvals/{c_address}`           | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Lists pending and historical approval summaries (including `risk_flags` and scalar metadata, omitting `unsigned_xdr` and `args_json`) for a Smart Account.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/approvals/{c_address}/stream`    | Owner ML-DSA proof (SSE; pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                            | Real-time Server-Sent Events feed pushing new agent proposals and status transitions to the browser UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/approvals/item/{approval_id}`    | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Fetches the full approval record including `unsigned_xdr`, `args_json`, and `risk_flags` for the `/approve/[id]` full-screen review view (verified against authenticated owner).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/approvals/{approval_id}/submit` | Signed ML-DSA auth entry (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global + sponsor cap)                                             | Enforces pre-auth `check_admin_auth` (`300/h` per IP, `3000/h` global) before `resolve_active_wallet_pk` / Soroban RPC lookups; accepts browser-signed ML-DSA-65 auth XDR, sponsors on Testnet, and marks `APPROVED_SETTLED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/v1/approvals/{approval_id}/reject` | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Marks request `REJECTED` with optional reason.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/wallets/{c_address}/freeze`     | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Toggles off-chain MCP lock immediately (complemented by on-chain `TurqAccount.set_frozen` tx).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/pairing/start`                  | Public (rate-limited: `30/h` per IP, `300/h` global)                                                                                              | Starts a short-lived browser pairing session (`pair_...`, `TRQ-XXXX`, `poll_secret`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/pairing/{pairing_id}`            | Public                                                                                                                                            | Returns public pairing session metadata for `/pair/[pairingId]` (`poll_secret` is never returned).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/pairing/{pairing_id}/approve`   | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Approves a pairing session and mints a scoped `turq_tok_...` token bound to the owner's `C...` wallet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/v1/pairing/{pairing_id}/reject`    | Owner ML-DSA proof (pre-auth `check_admin_auth`: `300/h` per IP, `3000/h` global)                                                                 | Declines a pending pairing session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/pairing/{pairing_id}/poll`      | `poll_secret`                                                                                                                                     | Polls pairing status, claims the single-use `raw_token` once upon `APPROVED`, and scrubs it from memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST / GET / DELETE /mcp`                    | `Bearer turq_tok_...` (rate-limited & session-bounded)                                                                                            | Streamable HTTP endpoint for **Turq MCP** (`rmcp::transport::streamable_http_server::StreamableHttpService`) wrapped by `mcp_http_guard_middleware`, `EndpointRateLimiter::check_mcp` (`600/h` per IP, `3000/h` global), `MCP_MAX_REQUEST_BODY_BYTES` (`256 KiB` body cap via `RequestBodyLimitLayer` + `DefaultBodyLimit`, `413`), and `BoundedSessionManager` / `McpSessionTracker` (`32` per-token and `128` global concurrent session caps, `60s` idle `keep_alive` clamped to `>= 1s`, `mcp-session-id` ownership isolation, automatic teardown on token revocation/expiry, `DELETE /mcp` slot release, and `401`/`429 RATE_LIMITED`/`503 MCP_SESSION_CAPACITY_EXCEEDED` with `Retry-After`). |

---

## 7. Frontend Wallet Shell & Lazy-Loaded Modals (`wallet-shell.tsx`)

The shared wallet shell (`packages/wallet-ui/src/components/wallet-shell.tsx`) used by `apps/web` and `apps/extension` gates workspace rendering before unlock and defers heavy modal/onboarding bundles until needed:

- **Pre-Unlock Gating:**
  - `status === "loading"`: renders a lightweight loading placeholder inside `#main-workspace`.
  - `status === "no_vault"` or `onboardingCompletePending`: renders the lazy-loaded `OnboardingStudio` before mounting the main navigation shell.
  - `status === "locked"`: renders `UnlockScreen` so protected workspace views remain unmounted until the vault is unlocked in the crypto Web Worker.
  - Full-screen confirmation routes (`isFullScreenRoute`, such as `/approve/[id]`, `/connect`, and `/sign`) bypass standard navigation chrome and mount only the active full-screen approval views when triggered.
- **Lazy-Loaded Modals & Views (`React.lazy` + `Suspense`):** `FullPauseApprovalView`, `FullTxApprovalView`, `OnboardingStudio`, `ReceiveModal`, and `WalletTour` are lazily imported on demand (and can be overridden via `WalletShellLazyComponents`) so initial wallet boot stays lightweight while live approval updates stream in over `GET /api/v1/approvals/{c_address}/stream`.
- **Overlay Focus Handoff & Escape Delegation:** `FullActionHidingContainer` hides the underlying shell with `hidden` and `aria-hidden` while a full-screen action (`FullTxApprovalView` or `FullPauseApprovalView`) is active, and restores focus to the triggering control (`consumeFullActionTrigger` → `restoreFocus`) when the overlay closes. `FullReviewScaffold` (`packages/wallet-ui/src/components/full-approval-screen.tsx`) moves focus into the review screen on mount (`moveFocusToDialog`) and handles `Escape` to navigate back while yielding to open top-layer dismissible overlays (`hasOpenTopLayerDismissibleOverlay`).
