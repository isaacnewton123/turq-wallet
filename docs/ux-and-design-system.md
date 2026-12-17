# UX Architecture & Visual Design System

> **Related Docs:** [Architecture](./architecture.md) · [dApp Integration](./dapp-integration.md) · [Quantum Audit & Migration](./quantum-audit-and-migration.md) · [MCP Protocol](./mcp-protocol.md)

---

## 1. Visual Identity: *Precision Quantum Vault*

Turq (*Turing + Quantum*) combines the clarity of an everyday consumer wallet (Phantom / MetaMask ergonomics) with the precision of a post-quantum security console. Its visual language derives directly from the interlocking geometric lattice emblem in [`../brand/dark-mode-logo.png`](../brand/dark-mode-logo.png).

### Color Palette Tokens

| Token | Hex | Usage |
| :--- | :--- | :--- |
| `--bg-obsidian` | `#070B0E` | Root viewport canvas (dark-mode primary) |
| `--bg-slate` | `#0D1419` | Primary cards, navigation rail, drawers |
| `--bg-elevated` | `#131D24` | Modals, interactive rows, hover surfaces |
| `--border-hairline` | `#1E2D38` | `1px` structural dividers and card outlines |
| `--accent-turq` | `#14D8C4` | Primary CTAs, active nav indicator, verified ML-DSA badges |
| `--accent-cyan` | `#22E6FF` | Focus rings, live SSE pulse dot, active focus highlights |
| `--text-primary` | `#EEF5F7` | Primary headings and balances |
| `--text-muted` | `#8CA0AE` | Secondary metadata, labels, inactive tabs |
| `--status-caution` | `#F5A524` | Risk flags (`NEW_RECIPIENT`, `UNVERIFIED_CONTRACT`, `AUTH_CLAWBACK_ENABLED`, `DORMANT_STRKEY_PUBLIC`) |
| `--status-danger` | `#F45B69` | `EXPOSED_ACTIVE_ED25519`, `WALLET_FROZEN`, Emergency Freeze action |

### Typography & Numeric Discipline

- **UI Sans:** `Plus Jakarta Sans` (fallback: `Inter`, system sans) — clean geometric legibility for consumer flows.
- **Monospace:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` — mandatory for all XLM/USDC balances, stroop figures, `C...` / `G...` addresses, transaction hashes, and ML-DSA-65 byte lengths (`1,952 B` pk / `3,309 B` sig).
- **Address Truncation:** Always show `6` leading + `6` trailing characters (e.g. `CDLZFC...HHGCYS`) with a single-click copy button and `aria-label` containing the full StrKey.

### Restraint & Motion Rules

- Dark-mode first with `1px` hairline structural borders (`#1E2D38`), avoiding heavy drop shadows or decorative gradients.
- No gratuitous continuous animations; use motion strictly for state transitions (opening drawers, confirming ML-DSA signature completion, live SSE arrival in the Approval Queue) and honor `prefers-reduced-motion: reduce`.

---

## 2. Navigation & Layout Architecture

```text
+------------------------------------------------------------------------------+
| [Turq Logo] TURQ WALLET     [C... Smart Account v]   [Testnet (P30)] [FREEZE]|
+------------------+-----------------------------------------------------------+
|                  |                                                           |
|  > Portfolio     |   Main Workspace Canvas                                   |
|  > Send & Sign   |   (Max-width 1040px, responsive single-column on mobile)   |
|  > Explore dApps |                                                           |
|  > Quantum Audit |                                                           |
|  > AI Agents (2) |   [ Pending Agent Approvals Banner when count > 0 ]       |
|  > Settings      |                                                           |
|                  |                                                           |
|  --------------  |                                                           |
|  ML-DSA-65 Active|                                                           |
|  Vault Unlocked  |                                                           |
+------------------+-----------------------------------------------------------+
```

- **Top Utility Bar:** Active `C...` Smart Account copy pill, network badge (`Stellar Testnet · Protocol 30`), pending approval badge, and persistent **Emergency Freeze** button.
- **Left Navigation Rail (Desktop) / Bottom Tab Bar (Mobile):**
  1. **Portfolio** — Balances, one-click Testnet XLM Faucet funding (Native XLM SAC drip via `POST /api/v1/accounts/{c_address}/fund`), recent ML-DSA activity with Stellar Lab links.
  2. **Send & Sign** — Sponsored XLM/USDC transfers + Off-Chain Message Signing (`turq:message:v1`).
  3. **Explore dApps** — Curated Stellar dApps directory, live **Turq Pulse** interactive console, and generic Soroban Contract Invoker.
  4. **Quantum Audit** — Classic `G...` exposure scanner + guided SAC migration wizard.
  5. **AI Agents** — Scoped token issuer (`turq_tok_...`), copy-paste MCP configs, live SSE **Agent Approval Queue**, and token revocation table.
  6. **Settings** — Passphrase lock/timeout, deterministic 24-word backup reveal (re-authenticated), on-chain `MaxPerTx` / `rotate_signer` controls.

---

## 3. Core Screen Flows

### Flow A: Onboarding (Create or Restore 24-Word Quantum Wallet)

```text
+---------------------------------------------------------------+
|  Create Quantum Wallet          |  Restore with 24 Words      |
+---------------------------------------------------------------+
|  1. Generated 24-Word BIP-39 Seed Phrase (Client-Side WASM)   |
|     [ 1. abandon ] [ 2. ability ] ... [ 24. zoo ]             |
|     [x] I have stored these 24 words offline                  |
|                                                               |
|  2. Local Vault Passphrase (Argon2id + AES-GCM in IndexedDB)  |
|     Passphrase: [****************]                            |
|                                                               |
|  Derived ML-DSA-65 PK (1,952 B): a9f4...81e2                  |
|  Deterministic C... Address:     C...                         |
|                                                               |
|  [ Deploy Smart Account on Testnet ]                          |
+---------------------------------------------------------------+
```

- **Restoration Guarantee:** Selecting **Restore with 24 Words** runs the identical `turq-crypto` WASM derivation in the browser, verifies whether the deterministic `C...` address is already deployed on Testnet via `TurqFactory`, and restores balances immediately.

### Flow B: ML-DSA-65 Approval Modal (Used by Transfers, dApps, `Turq Connect`, & Agent Queue)

Every on-chain signature presents one consistent, transparent confirmation modal:

```text
+---------------------------------------------------------------+
|  Approve & Sign with ML-DSA-65                    [Esc Close] |
+---------------------------------------------------------------+
|  Source:    Turq Smart Account (C... -> ML-DSA-65)            |
|  Origin:    AI Agent "Claude Desktop" (tok_01J...)            |
|  Action:    CustomContract.deposit(XLM, 10.0000000)           |
|  Risk Flags: [!] UNVERIFIED_CONTRACT                          |
|                                                               |
|  Simulation Preview (Protocol 30 Recording -> Enforcing):      |
|  • Balance Delta: -10.0000000 XLM                             |
|  • Fee Sponsor:   Turq Testnet Relayer (0 XLM from user)      |
|  • Verification:  CAP-0087 ml_dsa_65 (3,309 B sig, ~2.74M CPU)|
|                                                               |
|  [ Reject ]                     [ Approve & Sign (ML-DSA) ]   |
+---------------------------------------------------------------+
```

### Flow C: Explore / dApps & `Turq Pulse` Console

- Filter chips: `All`, `Live Testnet`, `DeFi`, `Payments`, `Oracles`, `RWA`, `AI / x402`.
- Clicking **Launch Live dApp** on **Turq Pulse** opens an integrated two-tab panel (**Quantum Vault Deposit/Withdraw** and **Post-Quantum Attestation**) pre-bound to the active `C...` account and opening the shared ML-DSA-65 Approval Modal on submit.

### Flow D: Classic `G...` Quantum Audit & Migration

- Single input bar accepting any `G...` StrKey (plus quick-fill sample Testnet accounts).
- Renders a structured **Exposure Tier Badge**, signer/threshold breakdown, asset table highlighting `AUTH_CLAWBACK_ENABLED` / `AUTH_REQUIRED` / `AUTH_REVOCABLE` flags, and a step-by-step **Migrate to Turq `C...`** drawer.

### Flow E: AI Agents & Emergency Freeze

- **Pair Agent Drawer:** Label input, scope checkboxes (`read:*`, `propose:transfer`, `propose:contract_call`), per-tx XLM cap, 24h daily cap, optional recipient/contract allowlists, and token expiry → displays raw `turq_tok_...` **once** alongside copyable Streamable HTTP and Stdio JSON snippets.
- **Approval Queue:** Live SSE stream showing incoming `PENDING_APPROVAL` requests, deep-linked at `/approve/[approval_id]`.
- **Emergency Freeze:** Top-bar button triggers immediate off-chain MCP lock (`POST /api/v1/wallets/{c_address}/freeze`) and optionally prompts an on-chain `TurqAccount.set_frozen(true)` ML-DSA signature for full ledger-level lockdown.

---

## 4. Accessibility & Error Handling Standards

- **Keyboard & Focus Management:** Full `Tab` order, visible `2px` `#22E6FF` focus outlines, `Esc` dismissal and focus trapping on all modals/drawers, and `aria-live="polite"` regions for transaction status and SSE approval arrival.
- **Button & Form Integrity:** Explicit `disabled` + loading state during WASM signing and Enforcing simulation to prevent double-submission; every form input carries an explicit `<label>` and inline validation message.
- **Actionable Errors:** Surface exact, non-opaque remediation guidance (e.g., `"Account needs Testnet XLM before depositing — click Fund Testnet XLM"`, `"Signature expired after 60 ledgers — click Retry Simulation"`, `"Wallet is frozen — unfreeze in Settings before signing"`).
