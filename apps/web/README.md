# Turq Web Wallet (`apps/web`)

Next.js App Router frontend for Turq Wallet. Runs all BIP-39, HKDF-SHA256, ML-DSA-65, and Argon2id/AES-256-GCM cryptography inside a browser Web Worker via `@turq/wallet-core/wasm`.

## Prerequisites

- Node.js 22+ and `pnpm` 12+
- Compiled browser WASM package in `packages/wallet-core/wasm` (built from `crates/turq-crypto` with `wasm-pack`):
  ```bash
  wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
  ```
- Browser WASM test suite (separate from the Next.js Vitest unit suite):
  ```bash
  wasm-pack test --headless --chrome crates/turq-crypto
  ```

## Environment Variables

Configure via `.env.local` (defaults point to local `turq-server` and Stellar Testnet):

```env
NEXT_PUBLIC_TURQ_API_URL=http://127.0.0.1:4000
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
```

### Runtime Preconnect Hints

`RootLayout` (`apps/web/src/app/layout.tsx`) calls `resolveRequestOrigin` and `getPreconnectOrigins` (`apps/web/src/lib/runtime-config.ts`) on each request to emit `<link rel="preconnect" href={origin} crossOrigin="anonymous" />` tags for the origins configured in `NEXT_PUBLIC_TURQ_API_URL` and `NEXT_PUBLIC_STELLAR_RPC_URL`. `getPreconnectOrigins` deduplicates origins and excludes malformed URLs, non-HTTP(S) schemes, loopback hosts (`localhost`, `*.localhost`, `127.0.0.1`, `::1`), and origins matching the current request origin.

## Brand Assets & Image Formats

Canonical brand marks, icons, and font specs live in `@turq/wallet-ui` (see [`docs/ux-and-design-system.md`](../../docs/ux-and-design-system.md) for the full asset inventory, font weight ranges, and shared stylesheet contracts). Do not edit the staged copies in `apps/web/public/brand/` or `apps/web/src/app/apple-icon.png` directly — both paths are gitignored (`.gitignore`) and overwritten automatically:

- `pnpm sync:assets` executes `apps/web/scripts/sync-brand-assets.mjs`, which reads canonical primary brand logo and `apple-icon.png` paths from `@turq/wallet-ui/asset-manifest` and stages them into `apps/web/public/brand/` and `apps/web/src/app/apple-icon.png`.
- Both `pnpm dev` and `pnpm build` run `node scripts/sync-brand-assets.mjs` before starting `next dev` or `next build`.
- `apps/web/next.config.ts` configures `images: { formats: ["image/avif", "image/webp"] }` so Next.js Image Optimization serves AVIF and WebP variants automatically.
- `Plus Jakarta Sans` and `JetBrains Mono` are loaded as variable fonts via `next/font/google` in `apps/web/src/app/layout.tsx` alongside shared base tokens from `@turq/wallet-ui/styles/base.css` (`apps/web/src/app/globals.css`).

## Scripts

| Command             | Description                                                                                                  |
| :------------------ | :----------------------------------------------------------------------------------------------------------- |
| `pnpm sync:assets`  | Stage canonical brand logos and `apple-icon.png` from `packages/wallet-ui/assets/` into gitignored web paths |
| `pnpm dev`          | Run `sync-brand-assets.mjs` and start dev server on `http://localhost:3000`                                  |
| `pnpm build`        | Run `sync-brand-assets.mjs` and build production Next.js bundle                                              |
| `pnpm lint`         | Run ESLint                                                                                                   |
| `pnpm typecheck`    | Run `next typegen` and `tsc --noEmit`                                                                        |
| `pnpm test:unit`    | Run the Next.js Vitest unit suite (use `wasm-pack test --headless --chrome` separately for browser WASM tests) |
| `pnpm test:e2e`     | Run `e2e` suite against port `3100` (starts mock Stellar Testnet + `turq-server` binary via `e2e.config.ts`) |
| `pnpm mock:stellar` | Start standalone offline mock Stellar Testnet RPC/Horizon/Friendbot server                                   |

For production-mode E2E (matching CI, zero external keys required):

```bash
pnpm build
E2E_USE_PROD_BUILD=1 pnpm test:e2e
```
