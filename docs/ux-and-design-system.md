# UX Architecture & Visual Design System

> **Related Docs:** [Architecture](./architecture.md) · [dApp Integration](./dapp-integration.md) · [Quantum Audit & Migration](./quantum-audit-and-migration.md) · [MCP Protocol](./mcp-protocol.md)

---

## 1. Visual Identity

Turq (_Turing + Quantum_) pairs everyday wallet ergonomics with a calm, high-contrast layout inspired by the geometric lattice mark in [`../brand/dark-mode-logo.png`](../brand/dark-mode-logo.png). The app supports both a deep-slate **dark theme** (default) and a porcelain **light theme**.

### Color Palette Tokens (`packages/wallet-ui/src/styles/base.css`)

Shared light and dark WCAG 2.2 AA tokens live in `packages/wallet-ui/src/styles/base.css` and are imported by both `apps/web/src/app/globals.css` and `apps/extension/assets/globals.css` (`@import "@turq/wallet-ui/styles/base.css";`).

| CSS Token              | Dark Mode                  | Light Mode              | Usage                                                                        |
| :--------------------- | :------------------------- | :---------------------- | :--------------------------------------------------------------------------- |
| `--surface`            | `#0b0f14`                  | `#f5f7fa`               | Root viewport canvas                                                         |
| `--surface-card`       | `#11161d`                  | `#ffffff`               | Primary cards, sheets, dialogs                                               |
| `--surface-well`       | `#171e27`                  | `#edf1f6`               | Recessed inputs, pills, nested rows                                          |
| `--outline-variant`    | `rgba(255, 255, 255, 0.1)` | `rgba(15, 23, 32, 0.1)` | `1px` structural borders and dividers                                        |
| `--input-border`       | `#64748b`                  | `#6b7c8e`               | Form input and control borders                                               |
| `--primary`            | `#38bdf8`                  | `#0369a1`               | Primary buttons, active highlights, links                                    |
| `--accent`             | `#38bdf8`                  | `#0ea5e9`               | Secondary accent highlights                                                  |
| `--success`            | `#34d399`                  | `#047857`               | Live Testnet dot, active assistant indicator, and success states             |
| `--on-surface`         | `#f1f5f9`                  | `#0f1720`               | Primary headings, balances, body copy                                        |
| `--on-surface-variant` | `#94a3b8`                  | `#526273`               | Secondary labels and metadata                                                |
| `--warning`            | `#fbbf24`                  | `#92400e`               | Risk flags (`NEW_RECIPIENT`, `UNVERIFIED_CONTRACT`, `AUTH_CLAWBACK_ENABLED`) |
| `--error`              | `#fb7185`                  | `#be123c`               | `EXPOSED_ACTIVE_ED25519`, paused wallet, emergency pause, validation errors  |

> **Tailwind Utility Aliases:** `@theme inline` in `packages/wallet-ui/src/styles/base.css` maps these tokens to Tailwind v4 color aliases — including `--color-card` (`bg-card`), `--color-hairline` (`border-hairline`), `--color-input-border` (`border-input-border`), `--color-ink` (`text-ink`), `--color-muted` (`text-muted`), `--color-caution` (`text-caution`), and `--color-danger` (`text-danger`) — so components use semantic utility classes backed by the same variables.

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

- **Top Navigation Bar:** Brand logo, 5-route centered pill switcher (`Wallet`, `Send`, `Explore`, `Assistants`, `Upgrade`), and the right-hand **`AccountMenu`** dropdown (`Explorer` StellarExpert link, copy address, Receive QR code, extension-only `Open full view` and `Connected websites` actions, Dark/Light theme toggle, Wallet tour, Settings, Emergency pause, Lock wallet).
- **Mobile & Tablet Bottom Dock:** Mirrors the same 5 routes with safe-area padding.
- **Standalone Review Routes:** `/connect`, `/sign`, `/approve/[approvalId]`, `/pair/[pairingId]`, and `/agent-setup` render in a focused centered shell with minimal chrome.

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

All confirmation surfaces (in-wallet transactions, emergency pause, `/approve/[approvalId]`, `/pair/[pairingId]`, `/connect`, `/sign`, and extension `confirm.html`) render in a dedicated full-viewport screen with primary navigation hidden and a sticky bottom action footer.

- Displays exact recipient/contract, method, human-readable balance delta, risk flags, and fee sponsorship note (`0 XLM from user`).
- Runs Recording Mode simulation to extract auth entries, signs with ML-DSA-65 (`3,309` bytes, `CAP-0087`) in the Web Worker, and runs Enforcing Mode simulation before relaying.

### Flow C: Emergency Pause

- Accessible from **`AccountMenu`**, **`Wallet`**, and **`Settings`**.
- Triggers the off-chain MCP lock (`POST /api/v1/wallets/{c_address}/freeze`) immediately and optionally submits an on-chain `TurqAccount.set_frozen(true)` transaction.

---

## 4. Accessibility & Error Handling Standards

Shared accessibility primitives are exported from `packages/wallet-ui` (`packages/wallet-ui/src/index.ts`) and reused across the web wallet and browser extension:

- **Dialogs & Focus Management (`AccessibleDialog`):** Use `AccessibleDialog` (`packages/wallet-ui/src/components/accessible-dialog.tsx`) for modal and non-modal dialogs. It renders via portal with `role="dialog"`, `aria-modal`, `aria-labelledby`/`aria-describedby`, background `inert` isolation, focus trapping, `Esc` and backdrop dismissal, and focus restoration to the trigger on close.
- **Disclosure Popovers & Keyboard Navigation (Native HTML Popover API, `SkipLink`):**
  - Use native `popover="auto"` and `popoverTarget` attributes (paired with `role="region"`, `aria-labelledby`, `aria-controls`, and `aria-expanded` synced from the `toggle` event) for dropdowns such as `AccountMenu` and the TurqPulse connect menu so menus render in the browser top layer with native light-dismiss and `Esc` handling. Position anchored popovers with `@supports (position-area: block-end)` in `packages/wallet-ui/src/styles/a11y.css` and `bindPopoverFallbackPositioning` (`packages/wallet-ui/src/lib/popover-position.ts`) for Firefox 128+ compatibility.
  - Render `SkipLink` (`packages/wallet-ui/src/components/skip-link.tsx`) so keyboard users can jump directly to `#main-workspace` on focus, paired with clear `Tab` order and visible `:focus-visible` rings.
- **Forms & Validation (`FormField`, `FieldsetGroup`, `useFormErrors`, `focusFirstInvalidField`):** Use `FormField` and `FieldsetGroup` (`packages/wallet-ui/src/components/form-field.tsx`) to enforce explicit `<label>` / `<fieldset>`+`<legend>` associations, `aria-invalid`, and `aria-describedby` wiring for hints and inline errors. Manage field errors with `useFormErrors` and move focus to the first invalid control with `focusFirstInvalidField`, while keeping submit actions disabled with loading states during WASM signing and relay submission.
- **Live Status Announcements (`StatusBanner`):** Use `StatusBanner` (`packages/wallet-ui/src/components/status-banner.tsx`) for inline alerts (`tone="alert"` → `role="alert"`, `aria-live="assertive"`) and polite status updates (`tone="status"` → `role="status"`, `aria-live="polite"`) with `aria-atomic="true"`, complementing `aria-live` toast notifications.
- **Minimum Hit Targets (`touch-target-24`, `CompactIconButton`, `CompactActionLink`, `CompactTextButton`):** Enforce WCAG 2.2 SC 2.5.8 `24x24px` minimum target sizes via the `touch-target-24` CSS utility (`packages/wallet-ui/src/styles/base.css`) and the shared compact target primitives (`packages/wallet-ui/src/components/compact-target.tsx`).
- **Actionable Errors:** Surface clear remediation steps in `formatActionableError` instead of raw RPC or hex error strings.
