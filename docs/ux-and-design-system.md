# UX Architecture & Visual Design System

> **Related Docs:** [Architecture](./architecture.md) · [dApp Integration](./dapp-integration.md) · [Quantum Audit & Migration](./quantum-audit-and-migration.md) · [MCP Protocol](./mcp-protocol.md)

---

## 1. Visual Identity

Turq (*Turing + Quantum*) pairs everyday wallet ergonomics with a calm, high-contrast layout inspired by the geometric lattice mark in [`../brand/dark-mode-logo.png`](../brand/dark-mode-logo.png). The app supports both a deep-slate **dark theme** (default) and a porcelain **light theme**.

### Color Palette Tokens (`apps/web/src/app/globals.css`)

| CSS Token | Dark Mode | Light Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--surface` | `#0b0f14` | `#f5f7fa` | Root viewport canvas |
| `--card` | `#121820` | `#ffffff` | Primary cards, sheets, dialogs |
| `--surface-well` | `#18202a` | `#eef2f6` | Recessed inputs, pills, nested rows |
| `--hairline` | `#24303e` | `#dde4ec` | `1px` structural borders and dividers |
| `--primary` | `#38bdf8` | `#0284c7` | Primary buttons, active highlights, links |
| `--accent` | `#34d399` | `#059669` | Live Testnet dot and active assistant indicator |
| `--ink` | `#eef3f7` | `#0f172a` | Primary headings, balances, body copy |
| `--muted` | `#8ea0b3` | `#526071` | Secondary labels and metadata |
| `--caution` | `#f59e0b` | `#b45309` | Risk flags (`NEW_RECIPIENT`, `UNVERIFIED_CONTRACT`, `AUTH_CLAWBACK_ENABLED`) |
| `--danger` | `#f87171` | `#b91c1c` | `EXPOSED_ACTIVE_ED25519`, paused wallet, emergency pause |

### Typography & Numeric Discipline

- **UI Sans:** `Plus Jakarta Sans` (with system sans fallback).
- **Monospace:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` for balances, stroop values, `C...` / `G...` addresses, transaction hashes, and ML-DSA-65 byte lengths (`1,952 B` pk / `3,309 B` sig).
- **Address Truncation:** Use `truncateStrKey` with copy buttons whose `aria-label` includes the full StrKey.

### Restraint & Motion Rules

- Flat hairline surfaces without heavy drop shadows or decorative gradients.
- Short state-transition motion only; honor `prefers-reduced-motion: reduce`.

---

## 2. Navigation & Layout Architecture

```text
+-----------------------------------------------------------------------------+
| [Turq]   ( Wallet | Send | Explore | Assistants | Upgrade )   [C... Menu v] |
+-----------------------------------------------------------------------------+
|                                                                             |
|   Main Workspace (max-width 960px, responsive single-column on mobile)      |
|   [ Paused wallet / Pending AI assistant request banners when applicable ]  |
|                                                                             |
+-----------------------------------------------------------------------------+
| Mobile Dock (< lg): Wallet | Send | Explore | Assistants | Upgrade          |
+-----------------------------------------------------------------------------+
```

- **Top Navigation Bar:** Brand logo, 5-route centered pill switcher (`Wallet`, `Send`, `Explore`, `Assistants`, `Upgrade`), and the right-hand **`AccountMenu`** dropdown (copy address, Receive QR code, Dark/Light theme toggle, Wallet tour, Settings, Emergency pause, Lock wallet).
- **Mobile & Tablet Bottom Dock:** Mirrors the same 5 routes with safe-area padding.
- **Standalone Review Routes:** `/connect`, `/sign`, `/approve/[approvalId]`, `/pair/[sessionId]`, and `/agent-setup` render in a focused centered shell with minimal chrome.

### Route Map

1. **Wallet (`/`):** Balance summary, **Get Testnet XLM** (Native XLM SAC faucet drip), **Send**, **Receive**, **Savings** link (`https://pulse.turqwallet.xyz`), **Tokens / Activity** tabs, token detail sheet, and receipt links to StellarExpert Testnet.
2. **Send (`/send`):** Two-step token selector and transfer form with percent presets (`25%`, `50%`, `75%`, `Max`) and optional memo note.
3. **Explore (`/explore`):** Featured **TurqPulse** card launching [`https://pulse.turqwallet.xyz`](https://pulse.turqwallet.xyz) plus the curated Stellar dApps directory.
4. **Assistants (`/agents`):** Scoped token creation, one-click prompt copy, manual MCP config snippet, live SSE request queue, and connected assistant management.
5. **Safety Check & Upgrade (`/audit`):** Classic `G...` exposure scanner, issuer compliance flags, unsigned SAC transfer XDR copy, Stellar Lab import link, and local CLI command.
6. **Settings (`/settings`):** Appearance toggle, welcome tour replay, auto-lock timer, emergency pause, on-chain per-transaction spending limit, recovery phrase export, key rotation, help links, and browser wallet removal.

The browser extension (`apps/extension`) mirrors these same views across a `380x600` toolbar popup, side panel/sidebar, full-tab mode, and standalone `confirm.html` approval window.

---

## 3. Shared UI Patterns & Core Flows

### Flow A: Onboarding (Create or Restore 24-Word Wallet)

- Generates a 24-word BIP-39 phrase in `turq-crypto` WASM (or accepts an imported 24-word phrase), encrypts it in IndexedDB with Argon2id + AES-256-GCM, and deploys the deterministic `TurqAccount` via `TurqFactory`.
- Optional interactive welcome tour runs on first arrival.

### Flow B: Full-View Approval Screens (`FullReviewScaffold`)

All confirmation surfaces (in-wallet transactions, emergency pause, `/approve/[approvalId]`, `/pair/[sessionId]`, `/connect`, `/sign`, and extension `confirm.html`) render in a dedicated full-viewport screen with primary navigation hidden and a sticky bottom action footer.

- Displays exact recipient/contract, method, human-readable balance delta, risk flags, and fee sponsorship note (`0 XLM from user`).
- Runs Recording Mode simulation to extract auth entries, signs with ML-DSA-65 (`3,309` bytes, `CAP-0087`) in the Web Worker, and runs Enforcing Mode simulation before relaying.

### Flow C: Emergency Pause

- Accessible from **`AccountMenu`**, **`Wallet`**, and **`Settings`**.
- Triggers the off-chain MCP lock (`POST /api/v1/wallets/{c_address}/freeze`) immediately and optionally submits an on-chain `TurqAccount.set_frozen(true)` transaction.

---

## 4. Accessibility & Error Handling Standards

- **Keyboard & Focus:** Clear `Tab` order, visible focus rings, `Esc` dismissal on modals and menus, and `aria-live` announcements for toasts and status updates.
- **Form Integrity:** Disabled + loading button states during WASM signing and relay submission, explicit `<label>` associations, and inline validation errors.
- **Actionable Errors:** Surface clear remediation steps in `formatActionableError` instead of raw RPC or hex error strings.
