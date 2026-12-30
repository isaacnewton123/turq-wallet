# Turq Web Wallet (`apps/web`)

Next.js App Router frontend for Turq Wallet. Runs all BIP-39, HKDF-SHA256, ML-DSA-65, and Argon2id/AES-256-GCM cryptography inside a browser Web Worker via `@turq/wallet-core/wasm`.

## Prerequisites

- Node.js 22+ and `pnpm` 12+
- Compiled browser WASM package in `packages/wallet-core/wasm` (built from `crates/turq-crypto` with `wasm-pack`):
  ```bash
  wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
  ```

## Environment Variables

Configure via `.env.local` (defaults point to local `turq-server` and Stellar Testnet):

```env
NEXT_PUBLIC_TURQ_API_URL=http://127.0.0.1:4000
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
```

## Scripts

| Command             | Description                                                                                                  |
| :------------------ | :----------------------------------------------------------------------------------------------------------- |
| `pnpm dev`          | Start dev server on `http://localhost:3000`                                                                  |
| `pnpm build`        | Build production Next.js bundle                                                                              |
| `pnpm lint`         | Run ESLint                                                                                                   |
| `pnpm typecheck`    | Run `next typegen` and `tsc --noEmit`                                                                        |
| `pnpm test:unit`    | Run Vitest unit & WASM tests                                                                                 |
| `pnpm test:e2e`     | Run `e2e` suite against port `3100` (starts mock Stellar Testnet + `turq-server` binary via `e2e.config.ts`) |
| `pnpm mock:stellar` | Start standalone offline mock Stellar Testnet RPC/Horizon/Friendbot server                                   |

For production-mode E2E (matching CI, zero external keys required):

```bash
pnpm build
E2E_USE_PROD_BUILD=1 pnpm test:e2e
```
