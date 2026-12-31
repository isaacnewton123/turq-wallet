# UX Architecture & Visual Design System

> **Related Docs:** [Architecture](./architecture.md) · [dApp Integration](./dapp-integration.md) · [Quantum Audit & Migration](./quantum-audit-and-migration.md) · [MCP Protocol](./mcp-protocol.md)

---

## 1. Visual Identity

Turq (_Turing + Quantum_) pairs everyday wallet ergonomics with a calm, high-contrast layout inspired by the geometric lattice mark in [`../brand/dark-mode-logo.png`](../brand/dark-mode-logo.png). The app defaults to the **`system`** theme preference via CSS `color-scheme: light dark` and `light-dark()` palette tokens (`packages/wallet-ui/src/styles/base.css`, `packages/wallet-ui/src/components/theme-toggle.tsx`), automatically following OS appearance while supporting explicit deep-slate **dark** and porcelain **light** overrides via `<meta name="color-scheme">`.

### Color Palette Tokens (`packages/wallet-ui/src/styles/base.css`)

Shared light and dark WCAG 2.2 AA `light-dark()` tokens live in `packages/wallet-ui/src/styles/base.css` (which also imports `packages/wallet-ui/src/styles/a11y.css`) and are imported by both `apps/web/src/app/globals.css` and `apps/extension/assets/globals.css` (`@import "@turq/wallet-ui/styles/base.css";`). `apps/pulse/src/index.css` imports `@turq/wallet-ui/styles/a11y.css` directly for shared accessibility utilities and mirrors `accent-color: var(--primary)`, `::selection`, `.turq-segment-active`, the `@theme inline` rem type scale, and active tab tokens via `--tab-active` and `--border-tab-active` (aliased to `--color-tab-active` and `--color-tab-active-border`).

| CSS Token              | Dark Mode                  | Light Mode              | Usage                                                                        |
| :--------------------- | :------------------------- | :---------------------- | :--------------------------------------------------------------------------- |
| `--surface`            | `#0b0f14`                  | `#f5f7fa`               | Root viewport canvas                                                         |
| `--surface-card`       | `#11161d`                  | `#ffffff`               | Primary cards, sheets, dialogs                                               |
| `--surface-well`       | `#171e27`                  | `#edf1f6`               | Recessed inputs, pills, nested rows                                          |
| `--surface-tab-active` | `#1e293b`                  | `#ffffff`               | Active segmented-control and tab surface (`.turq-segment-active`)            |
| `--border-tab-active`  | `#38bdf8`                  | `#0369a1`               | Active segmented-control and tab border (`.turq-segment-active`)             |
| `--outline-variant`    | `rgba(255, 255, 255, 0.1)` | `rgba(15, 23, 32, 0.1)` | `1px` structural borders and dividers                                        |
| `--input-border`       | `#64748b`                  | `#6b7c8e`               | Form input and control borders                                               |
| `--primary`            | `#38bdf8`                  | `#0369a1`               | Primary buttons, active highlights, links, native `accent-color`             |
| `--accent`             | `#38bdf8`                  | `#0ea5e9`               | Secondary accent highlights                                                  |
| `--success`            | `#34d399`                  | `#047857`               | Live Testnet dot, active assistant indicator, and success states             |
| `--on-surface`         | `#f1f5f9`                  | `#0f1720`               | Primary headings, balances, body copy                                        |
| `--on-surface-variant` | `#94a3b8`                  | `#526273`               | Secondary labels and metadata                                                |
| `--warning`            | `#fbbf24`                  | `#92400e`               | Risk flags (`NEW_RECIPIENT`, `UNVERIFIED_CONTRACT`, `AUTH_CLAWBACK_ENABLED`) |
| `--error`              | `#fb7185`                  | `#be123c`               | `EXPOSED_ACTIVE_ED25519`, paused wallet, emergency pause, validation errors  |

> **Tailwind Utility Aliases & Native Control Styling:** `@theme inline` in `packages/wallet-ui/src/styles/base.css` maps these tokens to Tailwind v4 color aliases — including `--color-card` (`bg-card`), `--color-tab-active` (`bg-tab-active`), `--color-tab-active-border` (`border-tab-active-border`), `--color-hairline` (`border-hairline`), `--color-input-border` (`border-input-border`), `--color-ink` (`text-ink`), `--color-muted` (`text-muted`), `--color-caution` (`text-caution`), and `--color-danger` (`text-danger`) — so components use semantic utility classes backed by the same variables. Shared base rules also set `accent-color: var(--primary)` on `:root`, theme text selections via `::selection` (`background-color: var(--primary)` / `color: var(--on-primary)`), and style active segmented controls with `.turq-segment-active` (`--surface-tab-active` / `--border-tab-active` / `--on-surface`, mirrored in `apps/pulse/src/index.css` via `--tab-active` / `--border-tab-active` / `--ink`).

### Typography & Numeric Discipline

- **UI Sans:** `Plus Jakarta Sans` (with system sans fallback).
- **Monospace:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` for balances, stroop values, `C...` / `G...` addresses, transaction hashes, and ML-DSA-65 byte lengths (`1,952 B` pk / `3,309 B` sig).
- **Rem Type Scale (`@theme inline`):** Both `packages/wallet-ui/src/styles/base.css` and `apps/pulse/src/index.css` define six rem typography tokens so UI scales with user font-size preferences instead of raw pixel sizes: `--text-3xs` (`0.5625rem`), `--text-2xs` (`0.625rem`), `--text-caption` (`0.6875rem`), `--text-display-sm` (`1.75rem`), `--text-display-md` (`2rem`), and `--text-display-lg` (`2.75rem`).
- **Fallback Metric Matching:** `font-size-adjust: from-font` is applied to `html`, `body`, and `.font-mono` in `packages/wallet-ui/src/styles/base.css` and `apps/pulse/src/index.css` to minimize layout shift while web fonts load.
- **Address Truncation:** Use `truncateStrKey` / `formatAddressPillLabel` for visible truncated addresses and place accessible copy text in `.sr-only` spans inside copy buttons (as in `AddressPill` and `AccountMenu`) rather than overriding button names with `aria-label` attributes containing the full StrKey.

### Restraint & Motion Rules

- Flat hairline surfaces without heavy drop shadows or decorative gradients.
- Opt-in motion only: gate entrance and state animations behind `@media (prefers-reduced-motion: no-preference)` (e.g., `.turq-toast-enter` in `packages/wallet-ui/src/styles/base.css`) and `motion-safe:` utilities so reduced-motion users see zero decorative movement by default.
- Progressive top-layer transitions: `dialog.turq-dialog` and its `::backdrop` (`packages/wallet-ui/src/styles/base.css`) as well as `[popover].turq-disclosure-popover` (`packages/wallet-ui/src/styles/a11y.css`) use `@starting-style` with `transition-behavior: allow-discrete` inside `@media (prefers-reduced-motion: no-preference)` for smooth entry/exit without blocking reduced-motion users or non-supporting browsers.
- Deferred row rendering: `.turq-deferred-row` (`packages/wallet-ui/src/styles/base.css`) applies `content-visibility: auto` and `contain-intrinsic-size: auto none auto var(--turq-row-intrinsic-height, 64px)` to below-the-fold list rows in `PortfolioView` (`packages/wallet-ui/src/components/views/portfolio-view.tsx`) and `AgentsView` (`packages/wallet-ui/src/components/views/agents-view.tsx`).
- Forced-colors compatibility: preserve visible focus rings, skip-link chrome, and active tab/navigation indicators — including `.turq-segment-active` — under `@media (forced-colors: active)` using system colors (`Highlight`, `Canvas`, `CanvasText`, `ButtonBorder`) in `packages/wallet-ui/src/styles/a11y.css` (and `.surface-sheet` in `packages/wallet-ui/src/styles/base.css`).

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

- **Top Navigation Bar:** Brand logo, 5-route centered pill switcher (`Wallet`, `Send`, `Explore`, `Assistants`, `Upgrade`), and the right-hand **`AccountMenu`** dropdown (`Explorer` StellarExpert link, copy address, Receive QR code, extension-only `Open full view` and `Connected websites` actions, `Appearance` cycle control showing `System` / `Dark` / `Light`, Wallet tour, Settings, Emergency pause, Lock wallet).
- **Mobile & Tablet Bottom Dock:** Mirrors the same 5 routes with safe-area padding.
- **Standalone Review Routes:** `/connect`, `/sign`, `/approve/[approvalId]`, `/pair/[pairingId]`, and `/agent-setup` render in a focused centered shell with minimal chrome.
- **Named Container Queries (`@container/wallet`):** `WalletShell` (`ShellMain` in `packages/wallet-ui/src/components/wallet-shell.tsx`), `OnboardingStudio` (`packages/wallet-ui/src/components/onboarding-studio.tsx`), `UnlockScreen` (`packages/wallet-ui/src/components/unlock-screen.tsx`), and `FullReviewScaffold` (`packages/wallet-ui/src/components/full-approval-screen.tsx`) declare `@container/wallet` query containers so shared views adapt to their shell width across web viewports, side panels, and `380x600` extension popups rather than relying solely on viewport breakpoints.
- **Dynamic Viewport Overlay Sizing (`100dvw`):** Overlays and popovers use `100dvw` width bounds instead of `100vw` across `AccountMenu` (`packages/wallet-ui/src/components/account-menu.tsx`), `ReceiveModal` (`packages/wallet-ui/src/components/receive-modal.tsx`), `TokenDetailSheet` (`packages/wallet-ui/src/components/token-detail-sheet.tsx`), `WalletTour` (`packages/wallet-ui/src/components/wallet-tour.tsx`), and the TurqPulse connect popover (`apps/pulse/src/App.tsx`) to prevent horizontal clipping in narrow viewports and popups.

### Route Map

1. **Wallet (`/`):** Balance summary, **Get Testnet XLM** (Native XLM SAC faucet drip), **Send**, **Receive**, **Savings** link (`https://pulse.turqwallet.xyz`), **Tokens / Activity** tabs, token detail sheet, and receipt links to StellarExpert Testnet.
2. **Send (`/send`):** Two-step token selector and transfer form with percent presets (`25%`, `50%`, `75%`, `Max`) and optional memo note.
3. **Explore (`/explore`):** Featured **TurqPulse** card launching [`https://pulse.turqwallet.xyz`](https://pulse.turqwallet.xyz) plus the curated Stellar dApps directory.
4. **Assistants (`/agents`):** Scoped token creation, one-click prompt copy, manual MCP config snippet, live SSE request queue, and connected assistant management.
5. **Safety Check & Upgrade (`/audit`):** Classic `G...` exposure scanner, issuer compliance flags, unsigned SAC transfer XDR copy, Stellar Lab import link, and local CLI command.
6. **Settings (`/settings`):** 3-way `System` / `Light` / `Dark` Appearance radio group, welcome tour replay, auto-lock timer, emergency pause, on-chain per-transaction spending limit, recovery phrase export, key rotation, help links, and browser wallet removal.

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

- Accessible from **`AccountMenu`**, **`Assistants`**, and **`Settings`**.
- Triggers the off-chain MCP lock (`POST /api/v1/wallets/{c_address}/freeze`) immediately and optionally submits an on-chain `TurqAccount.set_frozen(true)` transaction.

---

## 4. Accessibility & Error Handling Standards

Shared accessibility primitives are exported from `packages/wallet-ui` (`packages/wallet-ui/src/index.ts`) and reused across `apps/web` and `apps/extension`, while `apps/pulse` consumes the lightweight `@turq/wallet-ui/primitives` barrel (`packages/wallet-ui/src/primitives.ts`), `@turq/wallet-ui/theme-toggle` (`packages/wallet-ui/src/components/theme-toggle.tsx`, parameterized via `TurqThemeStoreOptions` with `storageKey` and `changeEvent` in `apps/pulse/src/App.tsx`), and `@turq/wallet-ui/styles/a11y.css`:

- **Dialogs & Focus Management (`AccessibleDialog`, `useDialogFocus`):** Use `AccessibleDialog` (`packages/wallet-ui/src/components/accessible-dialog.tsx`) backed by `useDialogFocus` (`packages/wallet-ui/src/lib/use-dialog-focus.ts`) for modal and non-modal dialogs. It renders a native `<dialog>` element: modal dialogs open in the browser top layer via `showModal()` with `closedby="any"` (plus a fallback for browsers without native `closedby` support) for native backdrop, `Esc`, and light-dismiss handling, and ignore stale native `close` events when `dialogEl.open` is true. Non-modal dialogs render with `popover="manual"` (`showPopover()`/`hidePopover()`), yield `Escape` handling to open top-layer dismissible overlays via `hasOpenTopLayerDismissibleOverlay`, and pair `aria-labelledby`/`aria-describedby`/`aria-label` with focus restoration to the trigger on close.
- **Disclosure Popovers & Keyboard Navigation (Native HTML Popover API, `SkipLink`):**
  - Use native `popover="auto"` and `popoverTarget` attributes (paired with `role="region"`, `aria-labelledby`, `aria-controls`, and `aria-expanded` synced from the `toggle` event) for dropdowns such as `AccountMenu` and the TurqPulse connect menu so menus render in the browser top layer with native light-dismiss and `Esc` handling. Position anchored popovers with `@supports (position-area: block-end)` in `packages/wallet-ui/src/styles/a11y.css`, open with `showNativePopover` and `ShowNativePopoverOptions` (`focusOnOpen`, `initialFocusEl`), and bind fallback positioning and focus restoration (`getRestoreFocusTarget`) via `bindPopoverFallbackPositioning` (`packages/wallet-ui/src/lib/popover-position.ts`) for Firefox 128+ compatibility.
  - Render `SkipLink` (`packages/wallet-ui/src/components/skip-link.tsx`) so keyboard users can jump directly to `#main-workspace` on focus, paired with clear `Tab` order, visible `:focus-visible` rings, and `@media (forced-colors: active)` outlines in `packages/wallet-ui/src/styles/a11y.css`.
- **Keyboard-Focusable Scrollable Regions (`ScrollableRegion`):** Wrap clipped `<pre>` payloads and scrollable list containers in `ScrollableRegion` (`packages/wallet-ui/src/components/scrollable-region.tsx`), which applies `role="region"`, `tabIndex={0}`, a required `label` or `labelledBy` accessible name, and `.turq-scrollable-region` inset `:focus-visible` outlines (`outline-offset: -2px`, including `@media (forced-colors: active)`) from `packages/wallet-ui/src/styles/a11y.css`. Never place `role="region"` directly on `<ol>` or `<ul>`; use the default `as="div"` wrapper around the list to preserve native list semantics.
- **Forms & Validation (`FormField`, `FieldsetGroup`, `PasswordInput`, `useFormErrors`, `focusFirstInvalidField`):** Use `FormField` and `FieldsetGroup` (`packages/wallet-ui/src/components/form-field.tsx`) to enforce explicit `<label>` / `<fieldset>`+`<legend>` associations, `aria-invalid`, and `aria-describedby` wiring for hints and inline errors. Use `PasswordInput` (`packages/wallet-ui/src/components/password-input.tsx`) for password fields with required `name`/`autoComplete` attributes and a `touch-target-24` visibility toggle that keeps a static `showLabel` `aria-label` paired with `aria-pressed={visible}` instead of swapping label text. Manage field errors with `useFormErrors` and move focus to the first invalid control with `focusFirstInvalidField`, while keeping submit actions disabled with loading states during WASM signing and relay submission.
- **Live Status Announcements & Top-Layer Toasts (`StatusBanner`, `StatusMessage`, `ToastViewport`):**
  - Use `StatusBanner` (`packages/wallet-ui/src/components/status-banner.tsx`) for visible inline alerts (`tone="alert"` → `role="alert"`, `aria-live="assertive"`) and polite status banners (`tone="status"` → `role="status"`, `aria-live="polite"`) with `aria-atomic="true"`.
  - Use `StatusMessage` (`packages/wallet-ui/src/components/status-message.tsx`) for persistent polite `role="status"` live regions (`aria-live="polite"`, `aria-atomic="true"`) with optional `debounceMs` and `messageKey` (for example, live search/filter result counts and approval-loading states in `ApproveDetailView` at `packages/wallet-ui/src/components/views/approve-detail-view.tsx` and `ConfirmDappView` at `apps/extension/components/views/confirm-dapp-view.tsx`) that stay mounted without visible box chrome when empty.
  - Render `ToastViewport` (`packages/wallet-ui/src/components/toast-viewport.tsx`) as a top-layer `popover="manual"` `<section>` notification region (`showPopover()`/`hidePopover()`) so toasts remain visible above modal dialogs, with dedicated `sr-only` polite and assertive live regions hoisted as siblings outside the `popover="manual"` `<section>`.
- **Minimum Hit Targets (`touch-target-24`, `CompactIconButton`, `CompactActionLink`, `CompactTextLink`, `CompactTextButton`, `CompactCheckbox`):** Enforce WCAG 2.2 SC 2.5.8 `24x24px` minimum target sizes via the `@utility touch-target-24` rule in `packages/wallet-ui/src/styles/a11y.css` and the shared compact target primitives in `packages/wallet-ui/src/components/compact-target.tsx`.
- **Native HTML Semantics (`<details>`, `<progress>`, `<search>`):** Prefer built-in semantic elements over custom ARIA widgets: `TechDetails` (`packages/wallet-ui/src/components/tech-details.tsx`) uses native `<details>`/`<summary>`, `AgentsView` renders daily budget consumption with native `<progress className="turq-progress">` (`packages/wallet-ui/src/styles/base.css`), and `ExploreView` / `SendSignView` wrap filter and search controls in native `<search>` landmarks.
- **Actionable Errors:** Surface clear remediation steps in `formatActionableError` instead of raw RPC or hex error strings.

### `@turq/wallet-ui` Primitives & Stylesheets Export Index (`packages/wallet-ui/package.json`)

| Subpath Export                      | Source File                                               | Purpose & Consumers                                                                                                                                                                                                                                                                                     |
| :---------------------------------- | :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@turq/wallet-ui`                   | `packages/wallet-ui/src/index.ts`                         | Full barrel exporting shared views, contexts, components, accessibility helpers, and types (`apps/web`, `apps/extension`)                                                                                                                                                                               |
| `@turq/wallet-ui/primitives`        | `packages/wallet-ui/src/primitives.ts`                    | Lightweight shared primitives barrel (`Compact*` targets, `ScrollableRegion`, `SkipLink`, `StatusBanner`, roving tablist/toggle helpers, dialog focus helpers `findFirstFocusableElement`/`moveFocusToDialog`/`restoreFocus`, popover positioning & `ShowNativePopoverOptions`; reused by `apps/pulse`) |
| `@turq/wallet-ui/compact-target`    | `packages/wallet-ui/src/components/compact-target.tsx`    | `CompactIconButton`, `CompactActionLink`, `CompactTextLink`, `CompactTextButton`, `CompactCheckbox`, and `COMPACT_TEXT_LINK_CLASS`                                                                                                                                                                      |
| `@turq/wallet-ui/scrollable-region` | `packages/wallet-ui/src/components/scrollable-region.tsx` | `ScrollableRegion` keyboard-focusable `role="region"` (`tabIndex={0}`, `label`/`labelledBy`) wrapper for clipped payloads and scrollable lists                                                                                                                                                          |
| `@turq/wallet-ui/skip-link`         | `packages/wallet-ui/src/components/skip-link.tsx`         | `SkipLink` keyboard jump control targeting `#main-workspace`                                                                                                                                                                                                                                            |
| `@turq/wallet-ui/status-message`    | `packages/wallet-ui/src/components/status-message.tsx`    | `StatusMessage` persistent polite live region with optional `debounceMs` and `messageKey`                                                                                                                                                                                                               |
| `@turq/wallet-ui/tech-details`      | `packages/wallet-ui/src/components/tech-details.tsx`      | `TechDetails` native `<details>`/`<summary>` expandable disclosure                                                                                                                                                                                                                                      |
| `@turq/wallet-ui/theme-toggle`      | `packages/wallet-ui/src/components/theme-toggle.tsx`      | `ThemeToggle`, `useTurqTheme`, `TurqThemeStoreOptions` (`storageKey`, `changeEvent`), `applyColorScheme`, `getSystemTheme`, and `initThemeFromStorage` (`system` default; consumed directly by `apps/pulse`)                                                                                            |
| `@turq/wallet-ui/styles/base.css`   | `packages/wallet-ui/src/styles/base.css`                  | Shared `color-scheme: light dark` / `light-dark()` tokens, `@theme inline` aliases, dialog/toast/progress base styles, and opt-in motion rules                                                                                                                                                          |
| `@turq/wallet-ui/styles/a11y.css`   | `packages/wallet-ui/src/styles/a11y.css`                  | `@utility touch-target-24`, `.skip-link`, `.turq-scrollable-region:focus-visible` inset focus rules, CSS Anchor Positioning popover rules, and `@media (forced-colors: active)` contrast rules (`apps/pulse`)                                                                                           |
