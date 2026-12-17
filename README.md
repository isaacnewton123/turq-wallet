<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./brand/dark-mode-logo.png" />
    <source media="(prefers-color-scheme: light)" srcset="./brand/light-mode-logo.png" />
    <img src="./brand/dark-mode-logo.png" alt="Turq geometric lattice emblem" width="84" />
  </picture>

  <h1>Turq</h1>
  <p><strong>Non-Custodial Post-Quantum Web Wallet &amp; Scoped MCP Server on Stellar Protocol 30</strong></p>

  <p>
    <a href="#architecture-overview">Architecture</a> ·
    <a href="#quickstart">Quickstart</a> ·
    <a href="#cryptographic-transparency">Cryptographic Model</a> ·
    <a href="./AGENTS.md">Agent Integration (MCP)</a> ·
    <a href="./docs/architecture.md">Documentation</a>
  </p>
</div>

---

**Turq** (*Turing + Quantum*) is an open-source, non-custodial post-quantum Web Wallet and Model Context Protocol (**Turq MCP**) server built for **Stellar Protocol 30 ("Bell")**.

Turq pairs a standalone browser wallet backed by a standard **24-word BIP-39 seed phrase** with on-chain **NIST FIPS 204 ML-DSA-65** signature verification (`CAP-0087`), an integrated **Explore / dApps** directory with extensionless Soroban contract interaction, a **Classic Account Quantum Audit & Migration** tool, and a policy-gated **MCP server** that lets external AI agents inspect balances, audit accounts, and propose transactions without ever touching a private key or mnemonic.

---

## Why Turq Exists

1. **Quantum Readiness Beyond Protocol Primitives:** Stellar Protocol 30 introduced native Soroban host functions for verifying **ML-DSA** signatures (`CAP-0087`), enabling quantum-resistant `C...` Smart Accounts today. Everyday users, however, still lack a consumer-grade standalone wallet to create, restore, fund, sign, and interact with Soroban dApps using post-quantum keys.
2. **Legacy `G...` Account Exposure:** Classic Stellar accounts expose their 32-byte Ed25519 public key directly in their StrKey (`G...`) and on-ledger signer metadata. Holders need a transparent way to inspect quantum exposure, identify issuer compliance flags (`AUTH_REQUIRED`, `AUTH_REVOCABLE`, `AUTH_CLAWBACK_ENABLED`), and migrate funds to post-quantum custody.
3. **Zero-Custody AI Agent Connectivity:** Connecting autonomous agents or desktop clients (such as Claude Desktop or Cursor) directly to a hot wallet seed phrase creates catastrophic drain risk under prompt injection or logic errors. Turq isolates agent access behind revocable **Scoped Agent Tokens** (`turq_tok_...`), deterministic policy guardrails, and mandatory human-in-the-loop **ML-DSA-65** browser approval.

---

## Core Capabilities

- **Deterministic 24-Word BIP-39 → ML-DSA-65 Smart Accounts:** Generates 256-bit entropy client-side in Rust/WASM, derives an `ML-DSA-65` keypair via HKDF-SHA256 (`m/turq/65'/148'/0'`), and deploys a deterministic `C...` Soroban account via `TurqFactory`. Restoring the same 24 words on any machine resolves the exact same `C...` address.
- **Native On-Chain Post-Quantum Authorization:** Every transfer, Soroban contract call, signer rotation, and freeze state change is authorized on-chain inside `TurqAccount::__check_auth` via `soroban-sdk` 30's `env.crypto().ml_dsa_65_verify` wrapper (backed by the Protocol 30 `CAP-0087` `verify_sig_ml_dsa_65` host function).
- **Off-Chain Message Signing:** Signs arbitrary messages and dApp challenges inside browser WASM under an isolated FIPS 204 domain-separation context (`turq:message:v1`) that cannot replay against Soroban transaction authorizations (`turq:soroban-auth:v1`).
- **Explore / dApps & `Turq Connect`:** Includes a curated Stellar ecosystem dApp directory, a live Testnet reference dApp (**Turq Pulse**, an on-chain savings vault and attestation registry), a generic Soroban Contract Invoker, and an extensionless deep-link / `postMessage` signing connector for external dApps.
- **Classic `G...` Quantum Exposure Audit & Migration:** Inspects any classic `G...` address against Horizon and Soroban RPC to report Ed25519 key exposure, multisig topology, issuer compliance flags, and blocking liabilities, then guides SAC migration into the user's Turq `C...` Smart Account.
- **Turq MCP for AI Agents:** Exposes 8 structured MCP tools over **Streamable HTTP** (`/mcp`) and **Stdio** (`--mcp-stdio`), backed by per-tx and 24-hour rolling spending budgets, recipient/contract allowlists, an **Agent Approval Queue**, and one-click **Emergency Freeze**.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Browser["User Device (Browser — Zero-Trust Server Custody)"]
        UI["Turq Wallet (Next.js / TypeScript)"]
        WASM["turq-crypto WASM (BIP-39 + HKDF + ML-DSA-65 + AES-GCM)"]
        IDB[("Encrypted IndexedDB Vault")]
        UI <--> WASM
        WASM <--> IDB
    end

    subgraph Agent["External AI Client / CLI"]
        MCPClient["Claude Desktop / Cursor / turq-agent-demo"]
    end

    subgraph Server["turq-server (Axum + rmcp — Zero Key Custody)"]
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

    subgraph Stellar["Stellar Testnet (Protocol 30 'Bell')"]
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

### Planned Repository Layout

```text
turq-wallet/
├── brand/                         # Light and dark mode vector/raster brand assets
├── contracts/
│   ├── turq-account/              # Soroban ML-DSA-65 CustomAccountInterface contract
│   ├── turq-factory/              # Deterministic salt-based account deployer
│   └── turq-pulse/                # Live Testnet reference vault & attestation dApp
├── crates/
│   ├── turq-crypto/               # Pure-Rust BIP-39, HKDF-SHA256, ML-DSA-65, Argon2id/AES-GCM (native + WASM)
│   ├── turq-types/                # Shared domain types, policy schemas, and risk flags
│   ├── turq-server/               # Axum REST/SSE API, Testnet fee-payer relayer, auditor, and rmcp MCP server
│   └── turq-agent-demo/           # Headless CLI MCP client for end-to-end agent flow verification
├── apps/
│   └── web/                       # Standalone Next.js App Router Web Wallet (Turq Wallet)
├── docs/                          # Technical, cryptographic, protocol, UX, and security specs
├── AGENTS.md                      # Turq MCP integration guide and contributor invariants
└── spec.md                        # Product specification and release criteria
```

---

## Cryptographic Transparency

Turq follows Stage 1 of Stellar's [Quantum Preparedness Plan](https://developers.stellar.org/docs/build/quantum-readiness):

| Layer | Identifier | Signature Algorithm | Quantum Resistance | Role & Trust Boundary |
| :--- | :--- | :--- | :--- | :--- |
| **Smart Account Ownership & Auth** | `C...` Contract Address | **ML-DSA-65** (NIST FIPS 204, Category 3) | **Post-Quantum** (`CAP-0087`) | Authorizes all transfers, Soroban dApp calls, signer rotations, and freezes via `TurqAccount::__check_auth`. |
| **Off-Chain Message Signing** | `C...` Contract Address | **ML-DSA-65** (`ctx = turq:message:v1`) | **Post-Quantum** | Verifiable proof of account ownership and dApp challenges without touching on-chain state. |
| **Outer Tx Fee Sponsorship** | `G...` Relayer Account | **Ed25519** (Stellar Classic) | **Classical** (until Stage 2) | Pays XLM resource/inclusion fees and supplies sequence numbers only. Holds **zero** signer authority over any `TurqAccount`. |

Even a hypothetical attacker capable of breaking the relayer's Ed25519 key **cannot** move funds, call contracts on behalf of, or alter the signers or policy of a Turq `C...` Smart Account. Outer transaction sponsorship will migrate to post-quantum account signers once Stellar Stage 2 activates on-network.

See [docs/cryptography.md](./docs/cryptography.md) for full parameter sizes, HKDF derivation paths, and FIPS 204 context strings.

---

## Quickstart

Turq is designed for zero-friction local execution with **no paid or external API keys required**. On first startup, `turq-server` automatically generates a local Testnet classic `G...` fee-payer/faucet keypair (persisted locally for development) and funds it via Stellar Friendbot. Because Stellar Friendbot only funds classic `G...` accounts and not Soroban `C...` contracts, `turq-server` exposes a rate-limited `POST /api/v1/accounts/{c_address}/fund` endpoint that transfers Testnet XLM to your `C...` Smart Account via the Native XLM SAC.

### Prerequisites

| Tool | Minimum Version | Purpose |
| :--- | :--- | :--- |
| **Rust & Cargo** | `1.85+` | Smart contracts, crypto core, backend, and CLI demo |
| **Rust Targets** | `wasm32v1-none`, `wasm32-unknown-unknown` | Soroban WASM contracts and browser `turq-crypto` WASM |
| **Stellar CLI** | `30.0.0+` | Building and deploying Protocol 30 (`CAP-0087`) contracts |
| **wasm-pack** | `0.13+` | Packaging `crates/turq-crypto` for Next.js browser execution |
| **Node.js & pnpm** | Node `22+` | Running the `apps/web` Next.js Web Wallet |

```bash
rustup target add wasm32v1-none wasm32-unknown-unknown
```

### 1. Build Smart Contracts & Browser Crypto WASM

```bash
# Compile Soroban contracts (TurqAccount, TurqFactory, TurqPulse)
stellar contract build

# Build browser WASM bindings for crates/turq-crypto
wasm-pack build crates/turq-crypto --target web --out-dir ../../apps/web/src/lib/wasm
```

### 2. Run the Backend, Relayer & Turq MCP Server

```bash
# Starts HTTP API + SSE queue + MCP (/mcp) on http://127.0.0.1:4000
# Auto-provisions local SQLite (data/turq.db) and Friendbot-funded G... Testnet fee-payer/faucet
cargo run -p turq-server
```

### 3. Run the Turq Web Wallet

```bash
cd apps/web
pnpm install
pnpm dev
```

Open **`http://localhost:3000`** to create or restore a 24-word quantum wallet, fund your `C...` Smart Account via Turq's Testnet XLM Faucet (Native XLM SAC drip), send ML-DSA-65 transfers, explore Soroban dApps, audit classic `G...` accounts, or pair an AI agent.

### 4. Verify the AI Agent MCP Flow (No External Client Required)

With `turq-server` running and a scoped token generated in the wallet's **Connect AI Agent** drawer:

```bash
TURQ_AGENT_TOKEN="turq_tok_..." cargo run -p turq-agent-demo
```

The CLI client authenticates against `http://127.0.0.1:4000/mcp`, inspects wallet policy and balances, audits a classic `G...` address, proposes a transfer into the Approval Queue, prints the interactive browser **Approval Link**, polls until you sign with ML-DSA-65 in the browser, and displays the resulting Stellar Testnet transaction hash.

---

## Stellar Testnet Deployment & Verification

| Resource | Network / Address | Notes |
| :--- | :--- | :--- |
| **Network Passphrase** | `Test SDF Network ; September 2015` | CAIP-2: `stellar:testnet` |
| **Soroban RPC** | `https://soroban-testnet.stellar.org` | Protocol 30 ("Bell") |
| **Horizon & Friendbot** | `https://horizon-testnet.stellar.org` · `https://friendbot.stellar.org` | Classic `G...` queries & server faucet funding (`C...` funded via Native XLM SAC drip) |
| **Native XLM SAC (Testnet)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | Canonical SEP-41 XLM interface |
| **Circle USDC Issuer (Testnet)** | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | Classic USDC issuer |
| **Circle USDC SAC (Testnet)** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | Canonical SEP-41 USDC contract |
| **`TurqFactory` Contract** | *Pending initial v0.1.0 Testnet deployment* | Populated upon release deployment |
| **`TurqAccount` WASM Hash** | *Pending initial v0.1.0 Testnet deployment* | Populated upon release deployment |
| **`TurqPulse` Reference dApp** | *Pending initial v0.1.0 Testnet deployment* | Populated upon release deployment |
| **Sample ML-DSA-65 Tx Hash** | *Pending initial v0.1.0 Testnet deployment* | Verifiable via `https://lab.stellar.org` & `https://stellar.expert/explorer/testnet` |

---

## Documentation Suite

| Document | Description |
| :--- | :--- |
| [`AGENTS.md`](./AGENTS.md) | Turq MCP client pairing guide, 8-tool reference, agent workflow rules, and repository engineering invariants |
| [`spec.md`](./spec.md) | Core problem statement, user personas, hard constraints, and v0.1 release criteria |
| [`docs/architecture.md`](./docs/architecture.md) | Monorepo component topology, trust boundaries, lifecycle sequences, SQLite schema, and REST/SSE API |
| [`docs/cryptography.md`](./docs/cryptography.md) | BIP-39 → HKDF-SHA256 → ML-DSA-65 key derivation, FIPS 204 `ctx` domain separation, and WASM vault security |
| [`docs/smart-contracts.md`](./docs/smart-contracts.md) | `TurqAccount`, `TurqFactory`, and `TurqPulse` Soroban specs, two-pass simulation, and Protocol 30 resource budgets |
| [`docs/mcp-protocol.md`](./docs/mcp-protocol.md) | Turq MCP transports, scoped token lifecycle, complete JSON tool schemas, risk engine, and approval state machine |
| [`docs/dapp-integration.md`](./docs/dapp-integration.md) | Explore / dApps directory spec, generic contract invoker, and extensionless `Turq Connect` signing protocol |
| [`docs/quantum-audit-and-migration.md`](./docs/quantum-audit-and-migration.md) | Classic `G...` quantum exposure analysis, issuer compliance flags, and SAC migration protocol |
| [`docs/ux-and-design-system.md`](./docs/ux-and-design-system.md) | Visual identity, color/type tokens, screen wireframes, and accessibility requirements |
| [`docs/security-and-testing.md`](./docs/security-and-testing.md) | Threat model, cryptographic & relayer mitigations, multi-layer test matrix, and verification plan |

---

## Security & License

- **Security:** Never paste a 24-word mnemonic or raw seed outside the local Turq Wallet browser session. Report security issues following the threat-model and disclosure guidance in [docs/security-and-testing.md](./docs/security-and-testing.md).
- **License:** Dual-licensed under **[MIT](./LICENSE-MIT)** or **[Apache-2.0](./LICENSE-APACHE)**, at your option.
