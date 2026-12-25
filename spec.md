# SPEC.md — Turq (Post-Quantum Web Wallet + MCP for AI Agents on Stellar)

> **Product Name:** **Turq** (*Turing + Quantum*) — **Turq Wallet** & **Turq MCP**  
> **Document Scope:** Defines the **problem, user journeys, hard constraints, and release criteria** without prescribing rigid implementation details, leaving architecture, crate selection, and UI design open to the cleanest technical solution against Stellar Protocol 30.

---

## 1. Context & Problem Statement

### Why Now
1. **Post-Quantum Urgency:** Industry-wide cryptographic migration guidance (including NIST FIPS 204 standardization and accelerated enterprise PQC timelines) has pushed crypto holders and teams to seek practical quantum-resistant self-custody today rather than waiting until classical keys are compromised.
2. **Protocol Ready, Consumer UX Missing:** Stellar Protocol 30 ("Bell") introduced native **ML-DSA (NIST FIPS 204)** post-quantum signature verification for Soroban smart accounts (CAP-87). Despite protocol-level readiness, everyday users still lack a clean, Phantom/MetaMask-caliber wallet experience to create a post-quantum wallet, explore and interact with Stellar dApps, check if their classic address is exposed, and migrate safely.
3. **AI Agents Cannot Safely Hold Root Keys:** AI agents (Claude Desktop, Cursor, autonomous trading and payment agents) increasingly interact with on-chain wallets via **Model Context Protocol (MCP)**. Handing an AI agent a raw seed phrase or unconstrained key creates severe drain risk from prompt injection or model errors.

### What Turq Solves
**Turq** is a **standalone, non-custodial, post-quantum Web Wallet on Stellar** that:
- Feels as intuitive as Phantom or MetaMask (backed by a standard **24-word BIP-39 seed phrase**),
- Protects assets on-chain with **native ML-DSA post-quantum signatures**,
- Ships with a built-in **Explore** dApps directory and Soroban contract invoker (so users can call dApps directly from their Quantum Smart Account without a browser extension), and
- Lets external **AI Agents connect safely via Turq MCP** using revocable, scoped permissions without exposing the user's seed phrase or root private key.

---

## 2. Product Pillars & Quality Bar

1. **Real Execution:** Everything runs cleanly from a fresh clone and executes real, verifiable transactions on Stellar Testnet (no mocked signatures or simulated chain state).
2. **Complete Consumer Experience:** Goes beyond a bare contract vault by delivering a cohesive standalone wallet with onboarding, transfers, message signing, dApps Explore, and a classic-account quantum audit.
3. **Practical Everyday Utility:** Useful both for crypto holders migrating to quantum-safe self-custody and for developers connecting AI agents to Stellar safely.
4. **Trustworthy Open-Source Codebase:** Clean, modular, readable code that other developers can audit, fork, and build on.

---

## 3. Target Users & Core User Journeys

### Persona A — Everyday Crypto User (Self-Custody & dApp Explorer)
1. **Create or Restore Wallet:** Opens **Turq Wallet**, clicks **Create Quantum Wallet**, receives a **24-word BIP-39 seed phrase**, and gets an active post-quantum Smart Account on Stellar Testnet—or imports an existing 24-word seed phrase to deterministically restore the exact same wallet.
2. **Send & Sign On-Chain:** Views balances, funds via Testnet Friendbot, sends XLM/token transfers, signs messages or transactions directly in the browser with **ML-DSA**, and sees a verifiable **Stellar Lab Transaction Hash**.
3. **Discover & Interact with dApps:** Opens the **Explore / dApps** tab inside Turq Wallet to browse curated Stellar ecosystem dApps (DeFi, Payments, RWA, Oracles, AI/x402 tools) and interact directly with Soroban dApps from their Quantum Smart Account—including at least one live Testnet dApp / contract interaction signed via Turq's ML-DSA approval modal, plus a clean connector or deep-link pattern so external dApps can request signatures from Turq.
4. **Audit & Migrate Classic Account:** Enters any classic Stellar `G...` address to inspect whether its classical public key is already exposed on-chain and whether its held assets carry flags such as `clawback` or `auth_required`, then follows a guided flow to migrate funds into **Turq Wallet**.

### Persona B — AI Agent / Developer (via Turq MCP)
1. **Safe Agent Pairing (No Seed Phrase):** User clicks **"Connect AI Agent"** inside Turq Wallet, sets spending guardrails, and generates a revocable **Scoped Agent Token** (e.g., `turq_tok_...`) with a copy-paste MCP configuration.
2. **Autonomous Read & Audit:** Connected AI Agent calls Turq MCP tools to inspect wallet balances, policy status, or audit a classic Stellar address for quantum exposure.
3. **Human-in-the-Loop Execution:** When the AI Agent proposes a transfer or contract interaction (especially above limits or to a new recipient/contract), the request enters Turq Wallet's **Agent Approval Queue** and returns an **Approval Link**. The user reviews the summary and risk flags in Turq Wallet and clicks **Approve & Sign (ML-DSA)**—or **Reject** / **Emergency Freeze** at any time.

---

## 4. Hard Constraints & Guardrails

These principles are non-negotiable; everything else is open for architecture and design:

- **Brand Identity:** Name the product **Turq** (*Turq Wallet* / *Turq MCP*), inspired by **Turing + Quantum**, with a crisp, consumer-grade dark-mode UI accented by **turquoise/cyan** tones.
- **Native On-Chain Post-Quantum Verification:** Signature verification must execute on **Stellar Testnet (Protocol 30 "Bell")** using Soroban's native ML-DSA support, producing real Contract IDs and Transaction Hashes.
- **Generic dApp Execution:** The Quantum Smart Account must support both simple asset transfers and invoking external Soroban smart contracts so Turq can genuinely interact with dApps.
- **Language Direction:** Use **Rust** for the Soroban smart contract, shared cryptographic core, and backend/MCP server; use **TypeScript** (React/Next.js) for the Web Wallet frontend.
- **Auth Simplicity:** Use **24-word BIP-39 seed phrase only** for user self-custody (no Google OAuth, no classical P-256 Passkeys, no browser extension, no mobile app).
- **Zero Key Custody on Server/Agent:** The user's 24-word seed phrase and ML-DSA secret key must never leave the user's browser/device. The relayer and MCP server hold zero custody over user funds.
- **Zero-Friction Local Setup:** Any developer must be able to clone the repository and run the full stack locally with minimal setup and **no paid or external API keys required**, including a terminal script to test the AI Agent MCP flow without requiring Claude Desktop.
- **Cryptographic Honesty:** Clearly document in `README.md` that Smart Account ownership and authorization are post-quantum (ML-DSA / CAP-87), while the Testnet fee-payer relayer account still uses Ed25519 until Stellar introduces post-quantum signers for classic accounts.

---

## 5. Open Architecture & Design Decisions

The following areas are intentionally left open to be designed against the latest Stellar Protocol 30 and MCP documentation:
- Monorepo layout, Rust crates, WASM bridging strategy, and Soroban contract interface details (including generic contract invocation for dApp interactions).
- Canonical signing payload format shared between browser signing and Soroban `ml_dsa_65_verify`.
- Design of the **Explore / dApps** directory, live Testnet dApp interaction flow, and external dApp signing connector.
- MCP tool schemas, persistence layer for pending approvals and scoped tokens, and Testnet relayer implementation.
- Visual identity, layout, and micro-interactions of the Turq Wallet UI.
- Developer-ready `README.md` (clear architecture, setup, "How to run", deployed Testnet Contract ID & sample Tx Hashes) and `AGENTS.md` (how AI agents connect and interact with Turq MCP).

---

## 6. Release Criteria (Definition of Done)

Turq v0.1 is ready for release when:
- [x] A new user can create a 24-word Turq Wallet in the browser, fund it on Testnet via the server's Native XLM SAC faucet (Friendbot only funds classic `G...` accounts), and execute a real ML-DSA-verified transfer with a verifiable Stellar Lab Tx Hash.
- [x] Importing the same 24 words deterministically restores the exact same ML-DSA wallet.
- [x] Users can open **Explore** inside Turq Wallet, browse Stellar ecosystem dApps, and execute at least one real Testnet Soroban dApp / contract interaction signed with ML-DSA from their Quantum Smart Account.
- [x] An AI Agent (or included CLI demo script) can connect via Turq MCP using a scoped token, audit a classic `G...` address, and submit a transfer or contract-call request that appears in the Turq Wallet Approval Queue.
- [x] Approving the request in Turq Wallet signs with ML-DSA in the browser and settles on Stellar Testnet; revoking the token or freezing the wallet immediately blocks further agent actions.
- [x] A clean `git clone` builds and runs cleanly following `README.md` and `AGENTS.md`.
