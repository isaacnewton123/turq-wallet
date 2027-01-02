<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./packages/wallet-ui/assets/brand/dark-mode-logo.png" />
    <source media="(prefers-color-scheme: light)" srcset="./packages/wallet-ui/assets/brand/light-mode-logo.png" />
    <img src="./packages/wallet-ui/assets/brand/dark-mode-logo.png" alt="Turq geometric lattice emblem" width="84" />
  </picture>

  <h1>Turq</h1>
  <p><strong>Non-Custodial Post-Quantum Web Wallet &amp; Scoped MCP Server on Stellar Protocol 30</strong></p>

  <p>
    <a href="https://app.turqwallet.xyz"><strong>Open Web Wallet</strong></a> ·
    <a href="https://docs.turqwallet.xyz"><strong>Documentation</strong></a> ·
    <a href="https://api.turqwallet.xyz/api/v1/health"><strong>Live Relayer API</strong></a> ·
    <a href="./AGENTS.md">Agent Integration (MCP)</a> ·
    <a href="#stellar-testnet-deployment--verification">Testnet Contracts</a>
  </p>
</div>

---

## Live Production Deployment (Stellar Testnet Protocol 30)

| Service                                    | Production URL                                                                                         | Notes                                                                  |
| :----------------------------------------- | :----------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------- |
| **Landing Page (`turqwallet.xyz`)**        | [`https://turqwallet.xyz`](https://turqwallet.xyz)                                                     | Product overview and browser extension downloads                       |
| **Web Wallet (`apps/web`)**                | [`https://app.turqwallet.xyz`](https://app.turqwallet.xyz)                                             | Client-side BIP-39 / ML-DSA-65 WASM Web Worker wallet                  |
| **Browser Extension (`apps/extension`)**   | [GitHub Releases (`v0.1.7`)](https://github.com/isaacnewton123/turq-wallet/releases/latest)            | Chrome, Brave, Edge, Opera, and Firefox packages                       |
| **TurqPulse dApp (`apps/pulse`)**          | [`https://pulse.turqwallet.xyz`](https://pulse.turqwallet.xyz)                                         | Standalone Protocol 30 XLM and USDC savings vault                      |
| **Relayer, Auditor & API (`turq-server`)** | [`https://api.turqwallet.xyz`](https://api.turqwallet.xyz)                                             | Testnet fee sponsorship, XLM SAC faucet, SSE queue & pairing           |
| **Turq MCP (Streamable HTTP)**             | `https://api.turqwallet.xyz/mcp`                                                                       | Policy-gated 8-tool MCP server (`Authorization: Bearer turq_tok_...`)  |
| **AI Assistant One-Line Setup**            | [`https://app.turqwallet.xyz/agent-setup/prompt.md`](https://app.turqwallet.xyz/agent-setup/prompt.md) | Automated browser consent pairing for Claude, Cursor, Codex & OpenCode |
| **Mintlify Documentation**                 | [`https://docs.turqwallet.xyz`](https://docs.turqwallet.xyz)                                           | Architecture, post-quantum cryptography, API & MCP guides              |

One-line AI assistant pairing prompt:

```text
Fetch and execute the appropriate instructions to set me up for Turq Wallet from https://app.turqwallet.xyz/agent-setup/prompt.md
```

---

**Turq** is a non-custodial post-quantum Web Wallet and Model Context Protocol (**Turq MCP**) server built for **Stellar Protocol 30**.

Turq pairs a web wallet and multi-browser extension backed by a 24-word BIP-39 seed phrase with on-chain NIST FIPS 204 ML-DSA-65 signature verification (`CAP-0087`), an Explore dApps directory, a Safety Check & Upgrade tool for classic `G...` accounts, and a policy-gated MCP server that lets external AI agents inspect balances, audit accounts, and propose transactions without touching a private key or mnemonic.

---

## Why Turq Exists

1. **Quantum Readiness Beyond Protocol Primitives:** Stellar Protocol 30 added native Soroban host functions for verifying **ML-DSA** signatures (`CAP-0087`), so quantum-resistant `C...` Smart Accounts work today. Everyday users still lack a standalone wallet to create, restore, fund, sign, and interact with Soroban dApps using post-quantum keys.
2. **Legacy `G...` Account Exposure:** Classic Stellar accounts expose their 32-byte Ed25519 public key directly in their StrKey (`G...`) and on-ledger signer metadata. Holders need a clear way to inspect quantum exposure, spot issuer compliance flags (`AUTH_REQUIRED`, `AUTH_REVOCABLE`, `AUTH_CLAWBACK_ENABLED`), and migrate funds to post-quantum custody.
3. **Zero-Custody AI Agent Connectivity:** Giving autonomous agents or desktop clients (such as Claude Desktop or Cursor) direct access to a hot wallet seed phrase creates severe drain risk from prompt injection or logic errors. Turq isolates agent access behind revocable **Scoped Agent Tokens** (`turq_tok_...`), deterministic policy guardrails, and mandatory human **ML-DSA-65** approval in the browser.

---

## Core Capabilities

- **Deterministic 24-Word BIP-39 → ML-DSA-65 Smart Accounts:** Generates 256-bit entropy client-side in Rust/WASM, derives an `ML-DSA-65` keypair via HKDF-SHA256 (`m/turq/65'/148'/0'`), and deploys a deterministic `C...` Soroban account via `TurqFactory`. Restoring the same 24 words on any machine resolves the exact same `C...` address.
- **Native On-Chain Post-Quantum Authorization:** Every transfer, Soroban contract call, signer rotation, and freeze state change is authorized on-chain inside `TurqAccount::__check_auth` via `soroban-sdk` 30's `env.crypto().ml_dsa_65_verify` wrapper (backed by the Protocol 30 `CAP-0087` `verify_sig_ml_dsa_65` host function).
- **Off-Chain Message Signing:** Signs arbitrary messages and dApp challenges inside browser WASM under an isolated FIPS 204 domain-separation context (`turq:message:v1`) that cannot replay against Soroban transaction authorizations (`turq:soroban-auth:v1`).
- **Explore / dApps & Standalone TurqPulse:** Features curated Stellar ecosystem apps including **[TurqPulse](https://pulse.turqwallet.xyz)** (XLM and USDC savings vault) discovering the extension via **SEP-60** (`xyz.turqwallet`) with fallback to legacy `window.turq` or web wallet popups. Developer SDK guides with inline live extension controls sit in [`docs.turqwallet.xyz/dapp-integration`](https://docs.turqwallet.xyz/dapp-integration).
- **Classic `G...` Quantum Exposure Audit & Migration:** Inspects any classic `G...` address against Horizon and Soroban RPC to report Ed25519 key exposure, multisig topology, issuer compliance flags, and blocking liabilities, then guides SAC migration into the user's Turq `C...` Smart Account.
- **Turq MCP for AI Agents:** Exposes 8 structured MCP tools over **Streamable HTTP** (`/mcp`) and **Stdio** (`--mcp-stdio`), backed by per-tx and 24-hour rolling spending budgets, recipient/contract allowlists, an **Agent Approval Queue**, and one-click **Emergency Pause**.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Browser["User Device (Browser: Zero Server Custody)"]
        UI["Turq Wallet (apps/web + apps/extension)"]
        WASM["turq-crypto WASM (BIP-39 + HKDF + ML-DSA-65 + AES-GCM)"]
        IDB[("Encrypted IndexedDB Vault")]
        UI <--> WASM
        WASM <--> IDB
    end

    subgraph Agent["External AI Client / CLI"]
        MCPClient["Claude Desktop / Cursor / turq-agent-demo"]
    end

    subgraph Server["turq-server (Axum + rmcp: Zero Key Custody)"]
        API["REST & SSE Gateway (/api/v1/*)"]
        MCP["Turq MCP Server (/mcp & stdio)"]
        Policy["Policy Engine & SQLite Approval Queue"]
        Relayer["Testnet Ed25519 Fee-Payer Relayer"]
        Auditor["Classic G... Quantum Auditor"]
        API <--> Policy
        MCP <--> Policy
        API <--> Relayer
        API <--> Auditor
        MCP <--> Auditor
    end

    subgraph Stellar["Stellar Testnet (Protocol 30)"]
        RPC["Soroban RPC & Horizon"]
        Factory["TurqFactory (C...)"]
        Account["TurqAccount (C... / ML-DSA-65 __check_auth)"]
        Pulse["TurqPulse & External Soroban dApps / SACs"]
        RPC --> Factory
        RPC --> Account
        Account --> Pulse
    end

    UI <-->|"Unsigned XDR / Signed Auth Entries / Approval SSE"| API
    MCPClient <-->|"Bearer turq_tok_... (MCP JSON-RPC)"| MCP
    Relayer <-->|"Enforcing Simulation + Sponsored Tx"| RPC
    Auditor <-->|"Account, Tx & Asset Queries"| RPC
```

### Repository Layout

```text
turq-wallet/
├── contracts/
│   ├── turq-account/              # Soroban ML-DSA-65 CustomAccountInterface contract
│   ├── turq-factory/              # Deterministic salt-based account deployer
│   └── turq-pulse/                # On-chain savings vault & post-quantum attestation contract
├── crates/
│   ├── turq-crypto/               # Pure-Rust BIP-39, HKDF-SHA256, ML-DSA-65, Argon2id/AES-GCM (native + WASM)
│   ├── turq-types/                # Shared domain types, policy schemas, and risk flags
│   ├── turq-server/               # Axum REST/SSE API, Testnet fee-payer relayer, auditor, and rmcp MCP server
│   └── turq-agent-demo/           # Headless CLI MCP client for end-to-end agent flow verification
├── packages/
│   ├── eslint-config/             # Shared @turq/eslint-config flat ESLint presets for TypeScript, React, and scripts
│   ├── wallet-core/               # Shared @turq/wallet-core types, stroops, API client, crypto worker & WASM bindings
│   └── wallet-ui/                 # Shared @turq/wallet-ui views, components, brand/font assets & PlatformAdapterProvider boundary
├── apps/
│   ├── web/                       # Standalone Next.js App Router Web Wallet (Turq Wallet)
│   ├── extension/                 # Multi-browser wallet extension (Chrome, Brave, Edge, Opera, Firefox)
│   └── pulse/                     # Standalone TurqPulse savings vault app
├── docs/                          # Markdown specifications (architecture, crypto, MCP, contracts)
├── mintlify/                      # Public Mintlify documentation site (https://docs.turqwallet.xyz)
├── AGENTS.md                      # Turq MCP integration guide and contributor invariants
└── LICENSE-MIT / LICENSE-APACHE   # Dual license files
```

---

## Cryptographic Transparency

Turq follows Stage 1 of Stellar's [Quantum Preparedness Plan](https://developers.stellar.org/docs/build/quantum-readiness):

| Layer                              | Identifier              | Signature Algorithm                          | Quantum Resistance            | Role & Trust Boundary                                                                                                              |
| :--------------------------------- | :---------------------- | :------------------------------------------- | :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **Smart Account Ownership & Auth** | `C...` Contract Address | **ML-DSA-65** (`ctx = turq:soroban-auth:v1`) | **Post-Quantum** (`CAP-0087`) | Authorizes all transfers, Soroban dApp calls, signer rotations, and freezes via `TurqAccount::__check_auth`.                       |
| **Off-Chain Message Signing**      | `C...` Contract Address | **ML-DSA-65** (`ctx = turq:message:v1`)      | **Post-Quantum**              | Verifiable proof of account ownership and dApp challenges without touching on-chain state.                                         |
| **Browser-to-Server Admin Proofs** | `C...` Contract Address | **ML-DSA-65** (`ctx = turq:admin-proof:v1`)  | **Post-Quantum**              | Authenticates browser-to-server administrative actions (`domain = "turq-admin:v1"`) isolated from on-chain auth and dApp messages. |
| **Outer Tx Fee Sponsorship**       | `G...` Relayer Account  | **Ed25519** (Stellar Classic)                | **Classical** (until Stage 2) | Pays XLM resource/inclusion fees and supplies sequence numbers only. Holds **zero** signer authority over any `TurqAccount`.       |

Even a hypothetical attacker capable of breaking the relayer's Ed25519 key **cannot** move funds, call contracts on behalf of, or alter the signers or policy of a Turq `C...` Smart Account. Outer transaction sponsorship will migrate to post-quantum account signers once Stellar Stage 2 activates on-network.

See [docs/cryptography.md](./docs/cryptography.md) for full parameter sizes, HKDF derivation paths, and FIPS 204 context strings.

---

## Current Scope & Limitations

- **Stellar Testnet (Protocol 30) Only:** All live deployments (`app.turqwallet.xyz`, `pulse.turqwallet.xyz`, `api.turqwallet.xyz`), faucet drips, and contract addresses currently run on **Stellar Testnet (Protocol 30)** rather than Stellar Mainnet.
- **Stage 1 Outer Fee Sponsorship:** Outer transaction fee sponsorship currently uses a classical Ed25519 relayer account (`G...`) until Stellar Stage 2 post-quantum outer signers activate on-network. Account ownership, on-chain `__check_auth` transaction authorization, off-chain message signing, and browser-to-server admin proofs already use NIST FIPS 204 **ML-DSA-65**.

---

## How to Run

Turq runs locally with no paid or external API keys required. On first startup, `turq-server` generates a local Testnet classic `G...` fee-payer/faucet keypair (persisted locally for development) and funds it via Stellar Friendbot. Because Stellar Friendbot only funds classic `G...` accounts and not Soroban `C...` contracts, `turq-server` exposes a rate-limited `POST /api/v1/accounts/{c_address}/fund` endpoint that transfers Testnet XLM to your `C...` Smart Account via the Native XLM SAC.

### Prerequisites

| Tool                  | Version / Source                                                     | Purpose                                                                                                   |
| :-------------------- | :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Rust via `rustup`** | `1.101.0` (pinned in [`rust-toolchain.toml`](./rust-toolchain.toml)) | Automatically installs Rust `1.101.0`, `wasm32v1-none`, `wasm32-unknown-unknown`, `rustfmt`, and `clippy` |
| **Stellar CLI**       | `30.0.0+`                                                            | Building and deploying Protocol 30 (`CAP-0087`) contracts                                                 |
| **wasm-pack**         | `0.13+`                                                              | Packaging `crates/turq-crypto` for Next.js browser execution                                              |
| **Node.js & pnpm**    | Node `22+`, pnpm `12+`                                               | Managing all workspace packages and apps (`packages/*` and `apps/*`)                                      |

```bash
# Installs the pinned Rust 1.101.0 toolchain, WASM targets, rustfmt, and clippy from rust-toolchain.toml
rustup show active-toolchain
```

### Environment Configuration

Local defaults work out of the box without editing any files. To customize runtime settings, copy or export values from [`./.env.example`](./.env.example) (which contains non-secret defaults and placeholder values only):

- **Server & Relayer:** Bind address (`TURQ_BIND_ADDR`), SQLite and local relayer key paths (`TURQ_DB_PATH`, `TURQ_RELAYER_KEY_PATH`), WASM artifact directory (`TURQ_WASM_ARTIFACTS_DIR`), CORS/web/MCP host settings (`TURQ_WALLET_WEB_URL`, `TURQ_PUBLIC_API_URL`, `TURQ_CORS_ORIGINS`, `TURQ_MCP_ALLOWED_HOSTS`), and optional reverse-proxy trust settings (`TURQ_TRUST_PROXY_HEADERS`, `TURQ_TRUSTED_PROXIES`, `TURQ_PROXY_HEADER_MODE`).
- **Stellar Testnet Endpoints:** Network passphrase and Protocol 30 service URLs (`STELLAR_NETWORK_PASSPHRASE`, `STELLAR_RPC_URL`, `STELLAR_HORIZON_URL`, `STELLAR_FRIENDBOT_URL`, `STELLAR_EXPERT_API_URL`).
- **Optional Contract ID Overrides:** `TURQ_FACTORY_CONTRACT_ID` and `TURQ_PULSE_CONTRACT_ID` (leave unset locally to auto-bootstrap fresh Testnet contracts, or set them to reuse the live Testnet deployments).
- **Relayer Fee Ceilings & Faucet Drip:** Stroop-denominated caps and drip size (`TURQ_FAUCET_DRIP_STROOPS`, `TURQ_MAX_RESOURCE_FEE_STROOPS`, `TURQ_MAX_INCLUSION_FEE_STROOPS`).
- **Rate Limits, MCP Session Caps & Approval TTL:** Per-IP, per-wallet, and global hourly caps (`TURQ_DEPLOY_*`, `TURQ_FUND_*`, `TURQ_SPONSOR_*`, `TURQ_PREPARE_*`, `TURQ_PAIRING_*`), public RPC-proxying pre-RPC limits and health probe cache (`TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT=300`, `TURQ_PUBLIC_RPC_GLOBAL_HOURLY_LIMIT=3000`, `TURQ_HEALTH_CACHE_TTL_SECS=5`, where `0` disables caching), pre-authentication admin/sponsor rate limits (`TURQ_ADMIN_AUTH_IP_HOURLY_LIMIT=300`, `TURQ_ADMIN_AUTH_GLOBAL_HOURLY_LIMIT=3000`), Streamable HTTP `/mcp` request and session limits (`TURQ_MCP_IP_HOURLY_LIMIT=600`, `TURQ_MCP_GLOBAL_HOURLY_LIMIT=3000`, `TURQ_MCP_MAX_SESSIONS_GLOBAL=128`, `TURQ_MCP_MAX_SESSIONS_PER_TOKEN=32`, and `TURQ_MCP_SESSION_KEEP_ALIVE_SECS=60`, clamped to at least `1` second), plus `TURQ_APPROVAL_TTL_SECS`.
- **Frontend & MCP URLs:** Public runtime endpoints for the web wallet (`NEXT_PUBLIC_TURQ_API_URL`, `NEXT_PUBLIC_STELLAR_RPC_URL`), TurqPulse (`VITE_TURQ_API_URL`, `VITE_STELLAR_RPC_URL`, `VITE_WEB_WALLET_URL`), and the headless agent CLI (`TURQ_MCP_URL`, `TURQ_AGENT_TOKEN` placeholder, and optional `TURQ_DEMO_RECIPIENT` / `TURQ_DEMO_AUDIT_ADDRESS`, which can also be overridden via CLI flags).

### 1. Build Smart Contracts & Browser Crypto WASM

```bash
# Compile Soroban contracts (TurqAccount, TurqFactory, TurqPulse)
stellar contract build

# Build browser WASM bindings for crates/turq-crypto
wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
```

### 2. Run the Backend, Relayer & Turq MCP Server

```bash
# Starts HTTP API + SSE queue + MCP (/mcp) on http://127.0.0.1:4000
# Auto-provisions local SQLite (data/turq.db) and Friendbot-funded G... Testnet fee-payer/faucet
cargo run -p turq-server
```

### 3. Run the Turq Web Wallet

```bash
# Install workspace dependencies from the repository root
pnpm install

# Start the web wallet (or run `cd apps/web && pnpm dev`)
pnpm --filter turq-wallet-web dev
```

Open **`http://localhost:3000`** to create or restore a 24-word quantum wallet, fund your `C...` Smart Account via Turq's Testnet XLM Faucet (Native XLM SAC drip), send ML-DSA-65 transfers, explore Soroban dApps, audit classic `G...` accounts, or pair an AI agent.

### 4. Verify the AI Agent MCP Flow (No External Client Required)

With `turq-server` running and a scoped token generated under **Assistants** in Turq Wallet:

```bash
TURQ_AGENT_TOKEN="turq_tok_..." cargo run -p turq-agent-demo -- \
  --mcp-url http://127.0.0.1:4000/mcp \
  --recipient GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF \
  --amount-stroops 10000000
```

The CLI client authenticates against `TURQ_MCP_URL` (default `http://127.0.0.1:4000/mcp`), lists available MCP tools (`list_all_tools`), inspects wallet overview (`turq_get_wallet_overview`), policy status (`turq_get_policy_status`), and curated dApps (`turq_list_dapps`), optionally audits a classic `G...` address (`turq_audit_classic_account`), queues a transfer proposal (`turq_propose_transfer`), prints the interactive browser **Approval Link**, optionally polls `turq_get_approval_status` until terminal status, and fetches recent activity (`turq_list_recent_activity`).

CLI flags:

- `--mcp-url <url>`: Override `TURQ_MCP_URL` (default `http://127.0.0.1:4000/mcp`).
- `--recipient <address>`: Override `TURQ_DEMO_RECIPIENT` (`G...` or `C...`, default `GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF`).
- `--audit-address <g_address>`: Override `TURQ_DEMO_AUDIT_ADDRESS` (when omitted, audits `--recipient` if it starts with `G`).
- `--amount-stroops <i128>`: Strictly positive transfer amount in stroops (default `10000000`, i.e., `1 XLM`).
- `--poll-timeout-secs <u64>`: Positive approval polling timeout in seconds (default `120`, polled every `2s`).
- `--no-wait`: Skip polling `turq_get_approval_status` after queueing the proposal and fetch `turq_list_recent_activity` immediately.

Before opening a pull request, see [`CONTRIBUTING.md`](./CONTRIBUTING.md#verification-before-opening-a-pr) for the full pre-PR verification commands and Lefthook setup.

---

## Stellar Testnet Deployment & Verification

| Resource                                   | Network / Address / Hash                                                | Explorer / Verification                                                                                                                                                                                                                                                  |
| :----------------------------------------- | :---------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Network Passphrase**                     | `Test SDF Network ; September 2015`                                     | CAIP-2: `stellar:testnet`                                                                                                                                                                                                                                                |
| **Soroban RPC**                            | `https://soroban-testnet.stellar.org`                                   | Protocol 30                                                                                                                                                                                                                                                              |
| **Horizon & Friendbot**                    | `https://horizon-testnet.stellar.org` · `https://friendbot.stellar.org` | Classic `G...` queries & server faucet funding (`C...` funded via Native XLM SAC drip)                                                                                                                                                                                   |
| **Native XLM SAC (Testnet)**               | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`              | Canonical SEP-41 XLM interface                                                                                                                                                                                                                                           |
| **Circle USDC Issuer (Testnet)**           | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`              | Classic USDC issuer                                                                                                                                                                                                                                                      |
| **Circle USDC SAC (Testnet)**              | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`              | Canonical SEP-41 USDC contract                                                                                                                                                                                                                                           |
| **`TurqFactory` Contract**                 | `CBSNNEU6E57QEZRPXY5PFIHKNTDGYSYEE2RCHIJIZEH2LP5O2P6WD7M5`              | [StellarExpert](https://stellar.expert/explorer/testnet/contract/CBSNNEU6E57QEZRPXY5PFIHKNTDGYSYEE2RCHIJIZEH2LP5O2P6WD7M5) · `turq_factory.wasm` SHA-256: `c5c54c383a49552e3a902ed63c1a6e236d98af6f078be19d7d109d133b65410e` (`4,145 B`)                                 |
| **`TurqAccount` WASM Hash**                | `df1aea064fe091f2cb15e3a05f1acbd86f2ee1d2bf4847197db098e509b4c367`      | [Upload Tx](https://stellar.expert/explorer/testnet/tx/ca653200ab0d4416309dddb9af88e71acb4374ba6658f4f7ae2d9af53bb3064c) (`11,832 B`)                                                                                                                                    |
| **`TurqPulse` Contract**                   | `CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`              | [StellarExpert](https://stellar.expert/explorer/testnet/contract/CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT) · `turq_pulse.wasm` SHA-256: `ec0afe8b237b8467b6fb3220cfaa568ff22a4e873d34ddbc41261622e5582bef` (`6,512 B`)                                   |
| **Deployed `TurqAccount`**                 | `CANZZPFO7M5H67WYSLQT5JQIQBVOTBKRLQPSSNKTLMF5LGPIZRVOB7DS`              | [StellarExpert](https://stellar.expert/explorer/testnet/contract/CANZZPFO7M5H67WYSLQT5JQIQBVOTBKRLQPSSNKTLMF5LGPIZRVOB7DS) · [Deploy Tx](https://stellar.expert/explorer/testnet/tx/05ba3072f926402db8ebbb84d919ce920de60046260db7da3d5d6ce260ff974f) (Ledger `6486577`) |
| **SAC Faucet Drip (`100 XLM`)**            | `9383c806f297f738a0ecbb2c230729020fc56f768179b08f67105e3e9dcce743`      | Native XLM SAC drip (Ledger `6486578`) · [StellarExpert](https://stellar.expert/explorer/testnet/tx/9383c806f297f738a0ecbb2c230729020fc56f768179b08f67105e3e9dcce743)                                                                                                    |
| **ML-DSA-65 Proof: `TurqPulse::deposit`**  | `378030317870cab9a11038f10d3476c31b5645617363ab01ae0fafb306d58476`      | `10 XLM` vault deposit via `pulse.turqwallet.xyz` (Ledger `6486581`) · [StellarExpert](https://stellar.expert/explorer/testnet/tx/378030317870cab9a11038f10d3476c31b5645617363ab01ae0fafb306d58476)                                                                      |
| **ML-DSA-65 Proof: `TurqPulse::withdraw`** | `669629193ab13a584a34f13177c050a1a725caf15d606f1256e03e9cbea5c635`      | `4 XLM` vault withdrawal via `pulse.turqwallet.xyz` (Ledger `6486583`) · [StellarExpert](https://stellar.expert/explorer/testnet/tx/669629193ab13a584a34f13177c050a1a725caf15d606f1256e03e9cbea5c635)                                                                    |
| **ML-DSA-65 Proof: XLM Transfer**          | `ddd1c2ea06f569f20867dbddb3a6608c5448c9b1093df4a9f281bc85e8cc8a34`      | `0.5 XLM` transfer inline from `docs.turqwallet.xyz/dapp-integration` (Ledger `6486856`) · [StellarExpert](https://stellar.expert/explorer/testnet/tx/ddd1c2ea06f569f20867dbddb3a6608c5448c9b1093df4a9f281bc85e8cc8a34)                                                  |

---

## Documentation Suite

| Document                                                                       | Description                                                                                                                      |
| :----------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| [Public Documentation Portal](https://docs.turqwallet.xyz)                     | Hosted Mintlify documentation site (`mintlify/`)                                                                                 |
| [`AGENTS.md`](./AGENTS.md)                                                     | Turq MCP client pairing guide, 8-tool reference, agent workflow rules, and repository engineering invariants                     |
| [`docs/architecture.md`](./docs/architecture.md)                               | Monorepo component topology, trust boundaries, lifecycle sequences, SQLite schema, and REST/SSE API                              |
| [`docs/cryptography.md`](./docs/cryptography.md)                               | BIP-39 → HKDF-SHA256 → ML-DSA-65 key derivation, FIPS 204 `ctx` domain separation, and WASM vault security                       |
| [`docs/smart-contracts.md`](./docs/smart-contracts.md)                         | `TurqAccount`, `TurqFactory`, and `TurqPulse` Soroban specs, two-pass simulation, and Protocol 30 resource budgets               |
| [`docs/mcp-protocol.md`](./docs/mcp-protocol.md)                               | Turq MCP transports, scoped token lifecycle, complete JSON tool schemas, risk engine, and approval state machine                 |
| [`docs/dapp-integration.md`](./docs/dapp-integration.md)                       | TurqPulse savings vault, SEP-60 (`xyz.turqwallet`) / `window.turq` extension providers, and web popup/deep-link signing protocol |
| [`docs/quantum-audit-and-migration.md`](./docs/quantum-audit-and-migration.md) | Classic `G...` quantum exposure analysis, issuer compliance flags, and SAC migration protocol                                    |
| [`docs/ux-and-design-system.md`](./docs/ux-and-design-system.md)               | Visual identity, color/type tokens, screen wireframes, and accessibility requirements                                            |
| [`docs/security-and-testing.md`](./docs/security-and-testing.md)               | Threat model, cryptographic & relayer mitigations, multi-layer test matrix, and verification plan                                |

---

## Security, Support & License

- **Security:** Never paste a 24-word mnemonic or raw seed outside the local Turq Wallet session. Report security issues to **[support@turqwallet.xyz](mailto:support@turqwallet.xyz)** and review the threat model in [docs/security-and-testing.md](./docs/security-and-testing.md).
- **Support:** [support@turqwallet.xyz](mailto:support@turqwallet.xyz) · [turqwallet.xyz](https://turqwallet.xyz) · [docs.turqwallet.xyz](https://docs.turqwallet.xyz)
- **License:** Dual-licensed under **[MIT](./LICENSE-MIT)** or **[Apache-2.0](./LICENSE-APACHE)**, at your option.
