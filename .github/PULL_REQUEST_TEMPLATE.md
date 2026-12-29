## Summary

Briefly describe what this pull request changes and why.

## Area

- [ ] `contracts/` (Soroban smart contracts)
- [ ] `crates/turq-crypto` (cryptography and WASM vault)
- [ ] `crates/turq-server` / `crates/turq-types` (relayer, auditor, MCP server)
- [ ] `packages/wallet-core` (`@turq/wallet-core` shared core, crypto worker, and WASM bindings)
- [ ] `packages/wallet-ui` (`@turq/wallet-ui` shared UI views and `PlatformAdapterProvider`)
- [ ] `apps/web` (web wallet)
- [ ] `apps/extension` (browser extension)
- [ ] `apps/pulse` (TurqPulse savings app)
- [ ] `docs/` / `mintlify/` (documentation)

## Verification

List the exact commands you ran and their results:

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] Relevant `cargo test` suites
- [ ] Relevant frontend `lint` / `typecheck` / `test` / `build` checks
- [ ] E2E checks (for UI or extension changes)

## Security Checklist

- [ ] No mnemonics, private keys, or active `turq_tok_` tokens are logged, committed, or sent to `turq-server`.
- [ ] FIPS 204 domain separation (`turq:soroban-auth:v1` vs `turq:message:v1`) is preserved.
- [ ] Balances and limits use integer stroops (`i128` / `bigint`), never floats.
