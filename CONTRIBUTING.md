# Contributing to Turq Wallet

Thank you for helping improve Turq Wallet. Follow these steps to set up your environment, make focused changes, and verify them before opening a pull request.

## Local Setup

Required tools:

- Rust via `rustup` (`rust-toolchain.toml` pins Rust `1.101.0` with the `wasm32v1-none` and `wasm32-unknown-unknown` targets plus `rustfmt` and `clippy`; minimum workspace MSRV is `1.91`)
- Stellar CLI `30.0.0+`
- `wasm-pack` `0.13+`
- Node.js `22+` and `pnpm`
- `actionlint` and `shellcheck` (for validating GitHub Actions workflows and inline `run:` shell scripts in `workflow-lint`)
- `cargo-deny` (for auditing Rust advisories, licenses, crate bans, and sources against `deny.toml`)

```bash
rustup show active-toolchain # installs the pinned toolchain, targets, and components from rust-toolchain.toml
pnpm install
stellar contract build
wasm-pack build --no-gitignore crates/turq-crypto --target web --out-dir ../../packages/wallet-core/wasm
```

Running `pnpm install` automatically configures the Lefthook `pre-commit` hook defined in `lefthook.yml` (no global `lefthook` installation is required). The hook runs `cargo fmt --all -- --check` (`rust-fmt`) for staged Rust files, `pnpm exec prettier --check` (`frontend-fmt`) for staged frontend and config files (`.ts`, `.tsx`, `.mts`, `.mjs`, `.js`, `.json`, `.css`, `.html`, `.yml`, `.yaml`, `.md`, `.mdx`), strict ESLint checks for staged `.ts`, `.tsx`, `.js`, and `.mjs` files (plus `.mts` in `apps/web`) across `packages/wallet-core`, `packages/wallet-ui`, `apps/web`, `apps/extension`, and `apps/pulse`, `scripts-lint` (strict ESLint on `scripts/*.{js,mjs}`, `scripts/**/*.{js,mjs}`, `packages/eslint-config/*.{js,mjs}`, `packages/eslint-config/**/*.{js,mjs}`, and `eslint.config.mjs`), `scripts-test` (`pnpm scripts:test` on `.github/release-governance.json`, `scripts/publish-edge-addon.mjs`, `scripts/sync-release-governance.mjs`, `scripts/verify-api-docs-parity.mjs`, `scripts/verify-bundle-guardrails.mjs`, `scripts/verify-ci-path-filters.mjs`, `scripts/verify-security-docs-parity.mjs`, and `scripts/*.test.mjs`), `workflow-lint` (repository-wide `actionlint` on `.github/workflows/*.{yml,yaml}` and `.github/actions/**` changes, with `shellcheck` integration when installed), `ci-path-filters` (`node scripts/verify-ci-path-filters.mjs` on `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/workflows/release-governance-check.yml`, `.github/workflows/reusable-rust-build.yml`, `.github/release-governance.json`, `.github/actions/**`, `lefthook.yml`, `scripts/verify-ci-path-filters.mjs`, `scripts/verify-api-docs-parity.mjs`, `scripts/verify-security-docs-parity.mjs`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/security-and-testing.md`, `.github/PULL_REQUEST_TEMPLATE.md`, workspace `package.json` manifests, `apps/*/scripts/**`, `apps/*/tests/**`, and `packages/*/src/**/__tests__/*.{ts,tsx}`), `api-docs-parity` (`node scripts/verify-api-docs-parity.mjs` on `.env.example`, `mintlify/openapi.yaml`, `mintlify/api-reference.mdx`, `mintlify/architecture.mdx`, `mintlify/post-quantum-security.mdx`, `AGENTS.md`, `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, `docs/mcp-protocol.md`, `mintlify/mcp-tools-reference.mdx`, `mintlify/wallet-review-and-approvals.mdx`, `mintlify/agent-mcp-setup.mdx`, `apps/extension/package.json`, `mintlify/skill.md`, `scripts/verify-api-docs-parity.mjs`, and checked Rust sources), `security-docs-parity` (`node scripts/verify-security-docs-parity.mjs` on `apps/extension/lib/session-seal.ts`, `apps/extension/wxt.config.ts`, `apps/pulse/src/lib/security-headers.ts`, `apps/web/src/app/api/csp-report/route.ts`, `packages/wallet-core/src/security-headers.ts`, `apps/extension/README.md`, `docs/cryptography.md`, `docs/security-and-testing.md`, `mintlify/post-quantum-security.mdx`, and `scripts/verify-security-docs-parity.mjs`), and `ux-docs-parity` (`pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts` on `docs/ux-and-design-system.md`, `docs/dapp-integration.md`, `mintlify/dapp-integration.mdx`, `mintlify/quickstart.mdx`, `mintlify/architecture.mdx`, `mintlify/smart-accounts-and-recovery.mdx`, `apps/pulse/src/App.tsx`, `apps/pulse/src/index.css`, `packages/wallet-ui/src/styles/base.css`, `packages/wallet-ui/src/styles/a11y.css`, `packages/wallet-ui/package.json`, `packages/wallet-ui/src/components/__tests__/semantic-html.test.tsx`, `packages/wallet-ui/src/components/fluid-button.tsx`, `packages/wallet-ui/src/components/full-approval-screen.tsx`, `packages/wallet-ui/src/components/recovery-phrase-modal.tsx`, `packages/wallet-ui/src/components/segmented-control.tsx`, `packages/wallet-ui/src/components/wallet-tour.tsx`, `packages/wallet-ui/src/primitives.ts`, and `packages/wallet-ui/src/lib/__tests__/ux-docs-parity.test.ts`).

## Workspace Structure

- `contracts/`: `#![no_std]` Soroban smart contracts (`turq-account`, `turq-factory`, `turq-pulse`).
- `crates/turq-crypto`: BIP-39, HKDF-SHA256, ML-DSA-65, and encrypted vault logic.
- `crates/turq-types`: Shared policy, audit, error, and approval types.
- `crates/turq-server`: Relayer, classic auditor, SQLite approval queue, REST/SSE API, and MCP server.
- `crates/turq-agent-demo`: Headless CLI MCP client for end-to-end agent flow verification.
- `packages/eslint-config` (`@turq/eslint-config`): Shared flat ESLint presets for workspace packages, apps, and scripts.
- `packages/wallet-core` (`@turq/wallet-core`): Shared wallet types, stroop helpers, XDR/API client, crypto worker, and WASM bindings.
- `packages/wallet-ui` (`@turq/wallet-ui`): Shared React wallet views, components, and `PlatformAdapterProvider` bridge for web and extension.
- `apps/web`: Next.js consumer web wallet (`https://app.turqwallet.xyz`).
- `apps/extension`: Multi-browser extension built with WXT (`Chrome`, `Brave`, `Edge`, `Opera`, `Firefox`).
- `apps/pulse`: Standalone XLM/USDC savings app (`https://pulse.turqwallet.xyz`).
- `scripts/`: Repository verification, E2E harness, and automation scripts (`publish-edge-addon.mjs`, `verify-api-docs-parity.mjs`, `verify-security-docs-parity.mjs`, `verify-bundle-guardrails.mjs`, `verify-ci-path-filters.mjs`, `sync-release-governance.mjs`, `turq-server-harness.mjs`, `stitch-loop-sync.mjs`, and six `scripts/*.test.mjs` suites: `publish-edge-addon.test.mjs`, `sync-release-governance.test.mjs`, `verify-api-docs-parity.test.mjs`, `verify-bundle-guardrails.test.mjs`, `verify-ci-path-filters.test.mjs`, and `verify-security-docs-parity.test.mjs`).
- `mintlify/`: Documentation site (`https://docs.turqwallet.xyz`).

## Verification Before Opening a PR

Always-on CI checks (run on every pull request):

```bash
pnpm format:check # auto-format with: pnpm format
pnpm scripts:lint
pnpm scripts:test
pnpm verify:ci-filters # runs node scripts/verify-ci-path-filters.mjs
```

For Rust, Soroban contract, and browser WASM (`contracts/`, `crates/`, `rust-toolchain.toml`) changes:

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p turq-crypto --target wasm32-unknown-unknown --all-targets -- -D warnings
cargo test --workspace
wasm-pack test --headless --chrome crates/turq-crypto
cargo deny check advisories licenses bans sources
pnpm verify:api-docs # runs node scripts/verify-api-docs-parity.mjs
```

For dependency lockfile or policy (`Cargo.lock`, `pnpm-lock.yaml`, `deny.toml`) changes:

```bash
cargo deny check advisories licenses bans sources
pnpm audit:js # runs pnpm audit --audit-level=high
```

For shared packages, web, extension, pulse, and `ux_docs_parity` docs (`docs/ux-and-design-system.md`, `docs/dapp-integration.md`, `mintlify/dapp-integration.mdx`, `mintlify/quickstart.mdx`, `mintlify/architecture.mdx`, and `mintlify/smart-accounts-and-recovery.mdx`) changes (note: `apps/web`, `apps/extension`, and `apps/pulse` PRs also trigger the standalone Node-only `wallet-ui` CI job to enforce cross-app UI, CSS, and accessibility guardrails without Rust build work):

```bash
pnpm --filter @turq/wallet-core lint && pnpm --filter @turq/wallet-core typecheck && pnpm --filter @turq/wallet-core test
# Standalone @turq/wallet-ui verification (matches the `wallet-ui` CI job; no Rust/WASM build required):
pnpm --filter @turq/wallet-ui lint && pnpm --filter @turq/wallet-ui typecheck && pnpm --filter @turq/wallet-ui test
# Targeted UX docs parity check (runs automatically via the `ux-docs-parity` pre-commit hook):
pnpm --filter @turq/wallet-ui exec vitest run src/lib/__tests__/ux-docs-parity.test.ts
cd apps/web && pnpm lint && pnpm typecheck && pnpm test:unit && pnpm build && pnpm test:e2e
cd apps/extension && pnpm lint && pnpm compile && pnpm test && pnpm build:all && pnpm test:e2e
cd apps/pulse && pnpm lint && pnpm typecheck && pnpm test && pnpm build
# Post-build startup bundle guardrails (run per target after building a single app, or `pnpm verify:bundles` for all three):
node scripts/verify-bundle-guardrails.mjs --target web
node scripts/verify-bundle-guardrails.mjs --target extension
node scripts/verify-bundle-guardrails.mjs --target pulse
pnpm verify:bundles # defaults to --target all; requires fresh builds for web, extension, and pulse
```

For GitHub Actions workflow, composite action, and tooling (`.github/workflows/`, `.github/actions/`, `lefthook.yml`) changes:

```bash
actionlint -shellcheck "$(command -v shellcheck)"
pnpm verify:ci-filters # verifies CI path filters, lefthook.yml parity hooks (api-docs-parity, security-docs-parity, ux-docs-parity, ci-path-filters), and contributor/governance docs parity (AGENTS.md, CONTRIBUTING.md, docs/security-and-testing.md, .github/PULL_REQUEST_TEMPLATE.md)
```

CI triggers and Merge Queue notes:

- `.github/workflows/ci.yml` runs on `push` (to `main`), `pull_request`, `merge_group`, and `workflow_dispatch`, and always reports the `CI Status` aggregator check (`ci-status`), which aggregates all 14 upstream jobs: the 2 always-on jobs (`frontend-format`, `changes`) plus the 12 path-scoped conditional jobs (`workflow-lint`, `dependency-audit`, `rust-build-artifacts`, `rust-lint-and-test`, `shared-packages`, `wallet-ui`, `web-wallet`, `extension-e2e`, `pulse`, `docs`, `api-docs-parity`, `security-docs-parity`). Changes to `packages/eslint-config/*` route to `workspace_js`, and pinned Rust tool versions and artifact paths are centralized in `.github/actions/load-rust-tool-versions`, `.github/actions/rust-artifacts-manifest.txt`, `.github/actions/load-rust-artifact-paths`, `.github/actions/save-rust-artifacts`, and `.github/actions/restore-rust-artifacts`.
- `merge_group` runs diff `github.event.merge_group.base_sha` against `HEAD` (falling back to full CI if the base commit is unavailable) in an isolated concurrency group so GitHub Merge Queue can validate queued PRs against the latest `main` before merging.
- `workflow_dispatch` lets maintainers run the full CI matrix on demand on any branch via GitHub Actions or `gh workflow run ci.yml` without pushing an empty commit.
- The `main` branch ruleset (`Protect main branch` — enforcing pull requests, strict required status checks requiring branches to be up to date with `main`, `CI Status` pinned to GitHub Actions app ID `15368`, deletion protection, and non-fast-forward protection) is codified in `.github/release-governance.json` (`branchRuleset`) alongside the `release` environment (with required reviewers, `canAdminsBypass: false` so repository admins cannot bypass required reviewers, and a `v*` custom tag deployment policy) and `v*` tag ruleset.

For release and `main` branch governance (`.github/release-governance.json`, `scripts/sync-release-governance.mjs`) verification and reconciliation:

```bash
pnpm scripts:test # offline unit tests for all six scripts/*.test.mjs suites (publish-edge-addon.test.mjs, sync-release-governance.test.mjs, verify-api-docs-parity.test.mjs, verify-bundle-guardrails.test.mjs, verify-ci-path-filters.test.mjs, verify-security-docs-parity.test.mjs)
pnpm release:governance:check # read-only audit against live GitHub settings (uses gh auth token or RELEASE_GOVERNANCE_TOKEN with Administration: read)
pnpm release:governance:apply # idempotently create/update the release environment, v* tag ruleset, and main branch ruleset (requires admin gh session or Administration: write)
pnpm release:edge:publish --dry-run --zip apps/extension/.output/turq-wallet-<version>-edge.zip --version <version> # validate or submit the Edge ZIP via Publish API v1.1 (supports --dry-run, --zip, --version, --notes)
```

Admin bootstrap runbook (one-time setup or drift recovery):

1. Authenticate with an admin `gh` CLI session (`gh auth status`) and run `pnpm release:governance:apply` followed by `pnpm release:governance:check` (unrelated environments such as `staging - mintlify` and unrelated rulesets are left untouched).
2. Create a fine-grained GitHub Personal Access Token scoped **only** to `isaacnewton123/turq-wallet` with **Administration: Read-only** (never grant `Administration: write` to GitHub Actions or store write-scoped admin tokens as repository secrets) and store it as the `RELEASE_GOVERNANCE_TOKEN` repository Actions secret (`gh secret set RELEASE_GOVERNANCE_TOKEN --repo isaacnewton123/turq-wallet`).
3. Store `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY` from Microsoft Partner Center (**Microsoft Edge → Overview** and **Publish API**) **only** as `release` environment secrets (`gh secret set <NAME> --env release --repo isaacnewton123/turq-wallet` or via **Settings → Environments → `release` → Environment secrets**) and delete any repository-level copies (`gh secret delete <NAME> --repo isaacnewton123/turq-wallet`).
4. Verify end-to-end CI parity without pushing a tag by triggering both the read-only governance drift check (`gh workflow run release-governance-check.yml`) and a manual release dry-run (`gh workflow run release.yml -f dry_run=true`).

`.github/workflows/release-governance-check.yml` runs `node scripts/sync-release-governance.mjs --check` on a weekly schedule against `main` (and on demand via `gh workflow run release-governance-check.yml`) with `permissions: { contents: read }` and fails loudly if `RELEASE_GOVERNANCE_TOKEN` is unset, expired, or if live GitHub settings drift from `.github/release-governance.json`. In `.github/workflows/release.yml`, tagged `push` runs also execute `node scripts/sync-release-governance.mjs --check` in `validate-tag` using `RELEASE_GOVERNANCE_TOKEN` (`Administration: read` only), run `scripts/publish-edge-addon.mjs --dry-run` during `package-extension` without store credentials, and submit the Edge ZIP via Microsoft Edge Publish API v1.1 in the downstream `publish-edge-addon` job (which also uses `environment: release`, requiring a second reviewer approval gate after `publish-release` succeeds and consuming the `release` environment secrets `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY`; `scripts/publish-edge-addon.mjs` reports any missing names so `publish-edge-addon` can be re-run independently without affecting the immutable GitHub Release); `workflow_dispatch` dry-runs also run the governance check when `RELEASE_GOVERNANCE_TOKEN` is configured (or skip with a warning when unset), run `scripts/publish-edge-addon.mjs --dry-run` during `package-extension`, and skip `publish-edge-addon`.

For Mintlify documentation (`mintlify/`, `scripts/verify-api-docs-parity.mjs`), `api_docs_parity`-scoped files (`.env.example`, `AGENTS.md`, `docs/architecture.md`, `docs/security-and-testing.md`, `README.md`, `docs/mcp-protocol.md`, `apps/extension/package.json`), and `security_docs_parity`-scoped files (`docs/cryptography.md`, `docs/security-and-testing.md`, `apps/extension/README.md`, `mintlify/post-quantum-security.mdx`, `scripts/verify-security-docs-parity.mjs`, and security-header/session-sealing sources):

```bash
pnpm verify:api-docs # runs node scripts/verify-api-docs-parity.mjs
pnpm verify:security-docs # runs node scripts/verify-security-docs-parity.mjs
pnpm verify:ci-filters # required when changing parity-checked paths, trigger rules, AGENTS.md, or CONTRIBUTING.md
cd mintlify && npx --yes mint@4.3.206 validate && npx --yes mint@4.3.206 broken-links # required for mintlify/ changes
```

## Security Rules

1. Never log, transmit, or commit 24-word mnemonics, BIP-39 seeds, ML-DSA-65 secret keys, or live `turq_tok_` bearer tokens.
2. Keep FIPS 204 context strings separated: `b"turq:soroban-auth:v1"` for on-chain Soroban auth, `b"turq:message:v1"` for off-chain message signing, and `b"turq:admin-proof:v1"` for browser-to-server administrative proofs (`domain = "turq-admin:v1"`).
3. Keep all amounts and spending caps in integer stroops (`1 XLM = 10,000,000` stroops).
4. Keep every pull request focused on a single bug fix or change.

For questions, reach [support@turqwallet.xyz](mailto:support@turqwallet.xyz).
