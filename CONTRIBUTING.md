# Contributing to Turq Wallet

Thank you for helping improve Turq Wallet. Follow these steps to set up your environment, make focused changes, and verify them before opening a pull request.

## Local Setup

Required tools:

- Rust via `rustup` (toolchain, `wasm32v1-none`/`wasm32-unknown-unknown` targets, and `rustfmt`/`clippy` components are pinned in `rust-toolchain.toml`; minimum workspace MSRV is `1.91`)
- Stellar CLI `30.0.0+`
- `wasm-pack` `0.13+`
- Node.js `22+` and `pnpm`

```bash
rustup show active-toolchain # installs the pinned toolchain, targets, and components from rust-toolchain.toml
pnpm install
stellar contract build
wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
```

Running `pnpm install` automatically configures the Lefthook `pre-commit` hook defined in `lefthook.yml` (no global `lefthook` installation is required). The hook runs `cargo fmt --all -- --check` for staged Rust files, `pnpm exec prettier --check` (`frontend-fmt`) for staged frontend and config files (`.ts`, `.tsx`, `.mjs`, `.js`, `.json`, `.css`, `.yml`, `.yaml`, `.md`, `.mdx`), and strict ESLint checks for staged `.ts`, `.tsx`, `.js`, and `.mjs` files in `packages/wallet-core`, `packages/wallet-ui`, `apps/web`, `apps/extension`, and `apps/pulse`.

## Workspace Structure

- `contracts/`: `#![no_std]` Soroban smart contracts (`turq-account`, `turq-factory`, `turq-pulse`).
- `crates/turq-crypto`: BIP-39, HKDF-SHA256, ML-DSA-65, and encrypted vault logic.
- `crates/turq-types`: Shared policy, audit, error, and approval types.
- `crates/turq-server`: Relayer, classic auditor, SQLite approval queue, REST/SSE API, and MCP server.
- `packages/wallet-core` (`@turq/wallet-core`): Shared wallet types, stroop helpers, XDR/API client, crypto worker, and WASM bindings.
- `packages/wallet-ui` (`@turq/wallet-ui`): Shared React wallet views, components, and `PlatformAdapterProvider` bridge for web and extension.
- `apps/web`: Next.js consumer web wallet (`https://app.turqwallet.xyz`).
- `apps/extension`: Multi-browser extension built with WXT (`Chrome`, `Brave`, `Edge`, `Opera`, `Firefox`).
- `apps/pulse`: Standalone XLM/USDC savings app (`https://pulse.turqwallet.xyz`).
- `mintlify/`: Documentation site (`https://docs.turqwallet.xyz`).

## Verification Before Opening a PR

Run the checks for every package you touch:

```bash
cargo fmt --all -- --check
pnpm format:check # auto-format with: pnpm format
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p turq-crypto --target wasm32-unknown-unknown --all-targets -- -D warnings
cargo test --workspace
wasm-pack test --headless --chrome crates/turq-crypto
```

For shared packages, web, extension, and pulse changes:

```bash
pnpm --filter @turq/wallet-core lint && pnpm --filter @turq/wallet-core typecheck
pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test
cd apps/web && pnpm lint && pnpm typecheck && pnpm test:unit && pnpm build && pnpm test:e2e
cd apps/extension && pnpm lint && pnpm compile && pnpm test && pnpm build:all && pnpm test:e2e
cd apps/pulse && pnpm lint && pnpm typecheck && pnpm test && pnpm build
# Post-build startup bundle guardrails (run per target after building a single app, or `pnpm verify:bundles` for all three):
node scripts/verify-bundle-guardrails.mjs --target web
node scripts/verify-bundle-guardrails.mjs --target extension
node scripts/verify-bundle-guardrails.mjs --target pulse
pnpm verify:bundles # defaults to --target all; requires fresh builds for web, extension, and pulse
```

For Mintlify documentation (`mintlify/`) changes:

```bash
cd mintlify && npx --yes mint@4.3.206 validate && npx --yes mint@4.3.206 broken-links
```

## Security Rules

1. Never log, transmit, or commit 24-word mnemonics, BIP-39 seeds, ML-DSA-65 secret keys, or live `turq_tok_` bearer tokens.
2. Keep FIPS 204 context strings separated: `b"turq:soroban-auth:v1"` for on-chain Soroban auth and `b"turq:message:v1"` for off-chain message signing.
3. Keep all amounts and spending caps in integer stroops (`1 XLM = 10,000,000` stroops).
4. Keep every pull request focused on a single bug fix or change.

For questions, reach [support@turqwallet.xyz](mailto:support@turqwallet.xyz).
