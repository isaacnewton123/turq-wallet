## Summary

Briefly describe what this pull request changes and why.

## Area

- [ ] `contracts/` (Soroban smart contracts)
- [ ] `crates/turq-crypto` (cryptography and WASM vault)
- [ ] `crates/turq-server` / `crates/turq-types` (relayer, auditor, MCP server)
- [ ] `crates/turq-agent-demo` (headless CLI MCP client)
- [ ] `packages/eslint-config` (`@turq/eslint-config` shared flat ESLint presets)
- [ ] `packages/wallet-core` (`@turq/wallet-core` shared core, crypto worker, and WASM bindings)
- [ ] `packages/wallet-ui` (`@turq/wallet-ui` shared UI views and `PlatformAdapterProvider`)
- [ ] `apps/web` (web wallet)
- [ ] `apps/extension` (browser extension)
- [ ] `apps/pulse` (TurqPulse savings app)
- [ ] `.github/workflows/` / `.github/actions/` / `scripts/` / `lefthook.yml` / `deny.toml` / `.github/release-governance.json` (CI, dependency policy, release governance, and tooling)
- [ ] `docs/` / `mintlify/` (documentation)

## Verification

See [CONTRIBUTING.md](https://github.com/isaacnewton123/turq-wallet/blob/main/CONTRIBUTING.md#verification-before-opening-a-pr) for the full canonical commands. Check every gate that applies to your changes and list results below:

- [ ] Always-on checks: formatting (`pnpm format:check`), root script lint (`pnpm scripts:lint`), root script tests (`pnpm scripts:test`), and CI filter parity (`pnpm verify:ci-filters`)
- [ ] Rust & WASM (if applicable): `cargo fmt`, native & `wasm32-unknown-unknown` Clippy (`-D warnings`), `cargo test`, `wasm-pack test`, and API docs parity (`pnpm verify:api-docs`)
- [ ] Dependency audits (if applicable): `cargo deny check advisories licenses bans sources` and `pnpm audit:js` (`pnpm audit --audit-level=high`)
- [ ] Frontend & shared packages (if applicable): `lint`, `typecheck`/`compile`, unit tests, builds, startup bundle guardrails (`scripts/verify-bundle-guardrails.mjs` / `pnpm verify:bundles`), and E2E suites
- [ ] Workflows & CI tooling (if applicable): `actionlint -shellcheck`, `pnpm verify:ci-filters`, `pnpm verify:api-docs`, and `pnpm verify:security-docs`
- [ ] Mintlify, security & UX docs (if applicable): `mint validate`, `mint broken-links`, `pnpm verify:api-docs`, `pnpm verify:security-docs`, and `ux-docs-parity` (`pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts`)

## Security Checklist

- [ ] No mnemonics, private keys, or active `turq_tok_` tokens are logged, committed, or sent to `turq-server`.
- [ ] FIPS 204 domain separation (`turq:soroban-auth:v1`, `turq:message:v1`, and `turq:admin-proof:v1`) is preserved.
- [ ] Balances and limits use integer stroops (`i128` / `bigint`), never floats.
