# TurqPulse (`apps/pulse`)

Standalone Stellar Protocol 30 savings vault app for Native XLM SAC and Circle USDC SAC balances, deposits, and withdrawals.

- Live URL: [https://pulse.turqwallet.xyz](https://pulse.turqwallet.xyz)
- Contract ID: `CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`
- Wallet connectivity: `window.turq` browser extension provider, with fallback to `https://app.turqwallet.xyz` popups

## Environment variables

Optional Vite build/runtime overrides (unset or empty values fall back to the defaults below):

```env
VITE_TURQ_API_URL=https://api.turqwallet.xyz
VITE_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
VITE_WEB_WALLET_URL=https://app.turqwallet.xyz
```

Production (`apps/pulse/vercel.json`) and `pnpm preview` (`apps/pulse/vite.config.ts`) enforce a static `connect-src` allowlist (`'self'`, `https://api.turqwallet.xyz`, and `https://soroban-testnet.stellar.org`) from `apps/pulse/src/lib/security-headers.ts`. Using custom `VITE_TURQ_API_URL` or `VITE_STELLAR_RPC_URL` values requires matching updates in both `PULSE_CONNECT_SRC_ORIGINS` and `apps/pulse/vercel.json`.

## Shared Assets & Fonts

TurqPulse consumes its brand marks, PNG icons, and variable WOFF2 fonts directly from the canonical `packages/wallet-ui/assets/` directory (edit source files there rather than `dist/`):

- **Vite Asset Plugin (`turqWalletUiAssetsPlugin` in `apps/pulse/vite.config.ts`):** Serves during `pnpm dev` (`configureServer`) and emits into `dist/` during `pnpm build` (`generateBundle`) the 12 canonical AVIF/WebP/PNG brand logos (`brand/{dark,light}-mode-logo.png`, `-64.png`, `-64.avif`, `-128.avif`, `-64.webp`, `-128.webp`), the 2 PNG icons (`icon.png` and `apple-icon.png`), and the 2 variable WOFF2 fonts (`fonts/plus-jakarta-sans-400-normal.woff2` and `fonts/jetbrains-mono-400-normal.woff2`).
- **Document Head Preloads & Icons (`apps/pulse/index.html`):** Preloads `/fonts/plus-jakarta-sans-400-normal.woff2` and `/fonts/jetbrains-mono-400-normal.woff2` (`rel="preload" as="font" type="font/woff2" crossorigin`), and links `<link rel="icon" href="/icon.png" type="image/png" sizes="96x96" />` and `<link rel="apple-touch-icon" href="/apple-icon.png" />`.
- **Shared Stylesheets (`apps/pulse/src/index.css`):** Imports `@turq/wallet-ui/styles/fonts.css` (declaring `@font-face` rules for `Plus Jakarta Sans` `400 700` and `JetBrains Mono` `400 600` served from `/fonts/`) alongside `@turq/wallet-ui/styles/a11y.css`.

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

Because `script-src 'self'` blocks inline scripts, theme bootstrap runs from `apps/pulse/public/theme-init.js` loaded by `apps/pulse/index.html`. See [`docs/security-and-testing.md`](../../docs/security-and-testing.md#24-connector--web-security) (Section 2.4) for the full list of TurqPulse CSP directives and HTTP security headers.
