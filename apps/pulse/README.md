# TurqPulse (`apps/pulse`)

Standalone Stellar Protocol 30 savings vault app for Native XLM SAC and Circle USDC SAC balances, deposits, and withdrawals.

- Live URL: [https://pulse.turqwallet.xyz](https://pulse.turqwallet.xyz)
- Contract ID: `CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`
- Wallet connectivity: **SEP-60** (`xyz.turqwallet`) browser extension discovery first, with fallback to legacy `window.turq` (`v0.1.6`) and `https://app.turqwallet.xyz` popups

## Environment variables

Optional Vite build/runtime overrides (unset or empty values fall back to the defaults below):

```env
VITE_TURQ_API_URL=https://api.turqwallet.xyz
VITE_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
VITE_WEB_WALLET_URL=https://app.turqwallet.xyz
```

Production (`apps/pulse/vercel.json`) and `pnpm preview` (`apps/pulse/vite.config.ts`) enforce a static `connect-src` allowlist (`'self'`, `https://api.turqwallet.xyz`, and `https://soroban-testnet.stellar.org`) from `apps/pulse/src/lib/security-headers.ts`. Using custom `VITE_TURQ_API_URL` or `VITE_STELLAR_RPC_URL` values requires matching updates in both `PULSE_CONNECT_SRC_ORIGINS` and `apps/pulse/vercel.json`.

## Shared Assets & Fonts

TurqPulse consumes its shared brand marks, PNG icons, variable WOFF2 fonts, and stylesheets from `@turq/wallet-ui` (see [`docs/ux-and-design-system.md`](../../docs/ux-and-design-system.md) for the canonical asset inventory, font weight ranges, and shared stylesheet contracts; edit source files in `packages/wallet-ui/assets/` rather than `dist/`):

- **Vite Asset Plugin (`turqWalletUiAssetsPlugin` in `apps/pulse/vite.config.ts`):** Reads canonical brand, font, and icon paths from `@turq/wallet-ui/asset-manifest` — and generates `/theme-init.js` via `buildThemeInitScript` from `@turq/wallet-ui/theme-bootstrap` — to serve them during `pnpm dev` (`configureServer`) and emit them into `dist/` during `pnpm build` (`generateBundle`).
- **Document Head Preloads & Icons (`apps/pulse/index.html`):** Preloads the variable WOFF2 fonts from `/fonts/` (`rel="preload" as="font" type="font/woff2" crossorigin`) and links `<link rel="icon" href="/icon.png" type="image/png" sizes="96x96" />` and `<link rel="apple-touch-icon" href="/apple-icon.png" />`.
- **Shared Stylesheets (`apps/pulse/src/index.css`):** Imports `@turq/wallet-ui/styles/base.css` and `@turq/wallet-ui/styles/fonts.css` alongside explicit `@source` directives for shared `@turq/wallet-ui` primitives.

## Scripts

Install dependencies from the repository root with `pnpm`, then run scripts in `apps/pulse` (or use the root `pnpm pulse:*` scripts):

```bash
# From the repository root
pnpm install

# From apps/pulse (or via root `pnpm pulse:lint`, `pnpm pulse:typecheck`, `pnpm pulse:test`, `pnpm pulse:build`)
pnpm dev        # Local server on http://localhost:3200
pnpm lint       # ESLint (--max-warnings=0)
pnpm typecheck  # tsc --noEmit
pnpm test       # Vitest unit tests
pnpm build      # Production Vite build into dist/
pnpm preview    # vite preview --port=3200 (serves dist/ with PULSE_SECURITY_HEADERS enabled)
```

Because `script-src 'self'` blocks inline scripts, theme bootstrap runs from the generated `/theme-init.js` asset served during `pnpm dev` and emitted to `dist/` during `pnpm build` by `turqWalletUiAssetsPlugin` in `apps/pulse/vite.config.ts` (using `buildThemeInitScript` from `@turq/wallet-ui/theme-bootstrap`, loaded by `apps/pulse/index.html`). See [`docs/security-and-testing.md`](../../docs/security-and-testing.md#24-connector--web-security) (Section 2.4) for the full list of TurqPulse CSP directives and HTTP security headers.
