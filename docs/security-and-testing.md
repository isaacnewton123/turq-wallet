# Threat Model, Security Controls & Testing Strategy

> **Related Docs:** [Architecture](./architecture.md) · [Cryptography](./cryptography.md) · [Smart Contracts](./smart-contracts.md) · [MCP Protocol](./mcp-protocol.md)

---

## 1. Threat Model & Trust Assumptions

### Attacker Profiles

| Adversary                            | Capabilities                                                                                                             | Out of Scope / Explicit Assumptions                                                                                                      |
| :----------------------------------- | :----------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **Prompt-Injected / Rogue AI Agent** | Holds a valid `turq_tok_...` bearer token; can invoke any MCP tool within its scopes and craft arbitrary arguments.      | Cannot access the user's browser IndexedDB, unlock passphrase, or 24-word mnemonic.                                                      |
| **Malicious External dApp**          | Can open `/connect` or `/sign` popups/deep links and send deceptive `postMessage` payloads or spoofed `origin` metadata. | Cannot read cross-origin browser IndexedDB or WASM memory due to same-origin isolation and `frame-ancestors 'none'`.                     |
| **Localhost / Network Observer**     | Can inspect HTTP traffic to `turq-server`, SQLite `data/turq.db`, or server logs.                                        | Relayer TLS/HTTPS recommended outside `127.0.0.1` development.                                                                           |
| **Compromised Fee-Payer Relayer**    | Controls the Testnet `G...` Ed25519 fee-payer key and `turq-server` process.                                             | Can deny transaction relay (liveness/DoS) or inspect public addresses, **cannot** forge `TurqAccount::__check_auth` or steal user funds. |
| **Future Quantum Computer (CRQC)**   | Runs Shor's algorithm to recover Ed25519 or secp256r1 private keys from on-chain public keys.                            | Assumed unable to break NIST FIPS 204 **ML-DSA-65** (Category 3) or 256-bit SHA-256 preimage security.                                   |

---

## 2. Defense-in-Depth Security Controls

### 2.1 Key Custody & Memory Hygiene

- **Zero Server Custody:** `turq-server` never receives, validates, or stores 24-word mnemonics, BIP-39 seeds, HKDF outputs, or ML-DSA-65 secret keys.
- **Encrypted Storage at Rest:** Mnemonics are encrypted in browser IndexedDB using **Argon2id** (`64 MiB`, `t = 3`) + **AES-256-GCM** with random 16-byte salts and 12-byte nonces.
- **Zeroization (`zeroize`):** All secret structs in `crates/turq-crypto` implement `ZeroizeOnDrop` so plaintext mnemonics, 32-byte seeds, and 4,032-byte expanded `SigningKey` buffers are wiped on drop (including when `WasmUnlockedSigner::lock()` executes on explicit lock or after the default 15-minute inactivity auto-lock timer).
- **Hashed Agent Tokens:** `turq-server` stores only `SHA-256(turq_tok_...)` and compares bearer tokens in constant time.

### 2.2 Cryptographic & Soroban Protocol Hardening

- **Disjoint FIPS 204 Contexts:** `b"turq:soroban-auth:v1"` (on-chain `__check_auth`), `b"turq:message:v1"` (off-chain messages, rejecting reserved `turq-admin:` domains), and `b"turq:admin-proof:v1"` (browser-to-server admin proofs) prevent cross-protocol signature replay.
- **Preimage & Expiry Binding:** Every Soroban authorization binds `network_id`, host-enforced `nonce`, `signature_expiration_ledger` (60 ledgers), and the exact `SorobanAuthorizedInvocation` tree.
- **Authenticated Policy Mutations, Approval Reads & Footprint Sponsorship:** Issuing/listing/revoking MCP tokens, reading/streaming approval queues (`GET /api/v1/approvals/{c_address}`, `/stream`, `/item/{approval_id}`), rejecting approvals, approving/rejecting pairing sessions, toggling off-chain Emergency Pause, and sponsoring footprint-only (`ExtendFootprintTtl` / `RestoreFootprint`) transactions on `turq-server` require a fresh browser-signed `ML-DSA-65` administrative proof (`b"turq:admin-proof:v1"`) binding `HTTP method + path + body SHA-256 + unique nonce`. `turq-server` resolves the live on-chain `OwnerPk` (syncing rotated keys to SQLite) and verifies the signature before consuming the single-use nonce in `admin_nonces` within the `60s` validity window.
- **Client-Side Soroban Risk-Scan Guard (Fail-Closed):** In `packages/wallet-core/src/stellar-xdr.ts`, `inspectSorobanAuthPreimageXdr`, `inspectSorobanTransactionAuthXdr`, `inspectSorobanTransactionEnvelopeXdr`, and `signAndEnforceEnvelope` fail closed whenever authorization risk scanning exceeds 256 invocation nodes (`MAX_RISK_SCAN_NODES`) or encounters an unparseable contract address, blocking signing across both dApp and AI approval flows.
- **On-Chain Policy Backstop:** `TurqAccount::__check_auth` enforces `Frozen` and optional `MaxPerTx` directly on-ledger, independent of `turq-server`.

### 2.3 Fee-Payer Relayer, Deploy & Faucet Hardening

Before signing and broadcasting any transaction via `POST /api/v1/tx/sponsor` (and after assembling unsigned XDR in `POST /api/v1/tx/prepare`):

1. Parse `TransactionEnvelope` XDR under bounded client decode limits (`CLIENT_XDR_LIMITS`: max recursion depth `64`, max decoded length `256 KiB`; oversized or overly nested payloads fail with HTTP `400` `INVALID_INPUT`) and reject multi-operation transactions or non-Soroban operations. (Upstream Soroban RPC and explorer XDR responses are decoded under `RPC_XDR_LIMITS`: max recursion depth `64`, max decoded length `4 MiB`.)
2. Verify that neither `op.source` nor any `SorobanAuthorizationEntry.credentials` references the relayer's `G...` fee-payer address (preventing relayer fund drain).
3. Authenticate the target registered Smart Account: `InvokeContract` requires a valid in-transaction ML-DSA-65 `SorobanAuthorizationEntry` (`b"turq:soroban-auth:v1"`), while footprint-only `ExtendFootprintTtl` / `RestoreFootprint` operations (touching only a single registered Smart Account's `ContractData`) require HTTP ML-DSA-65 admin proof headers (`b"turq:admin-proof:v1"`) bound to that `c_address` and are blocked (`WALLET_FROZEN`) when Emergency Freeze is active.
4. Run **Enforcing Mode** `simulateTransaction` so invalid ML-DSA-65 signatures or failing contracts never waste fee-payer XLM.
5. Enforce configurable max fee ceiling and per-IP, per-wallet, and global hourly sponsorship rate limits (`429 Too Many Requests` when exceeded).

To protect the Testnet fee-payer/faucet `G...` account and RPC endpoints from storage-rent, balance, and simulation exhaustion:

- **`POST /api/v1/accounts/deploy`:** Runs an idempotent counterfactual existence check before sponsoring (~0.36 XLM rent per new 1,952-byte key deployment) and enforces per-IP sliding-window rate limiting plus a global hourly deployment cap (`429 Too Many Requests` when exceeded).
- **`POST /api/v1/accounts/{c_address}/fund`:** Verifies `c_address` is a valid deployed `TurqAccount` and enforces per-`c_address` cooldown, per-IP hourly, and global hourly rate limits before executing the Native XLM SAC transfer.
- **`POST /api/v1/tx/prepare` & `POST /api/v1/pairing/start`:** Enforce per-IP and global hourly sliding-window rate limits (`check_prepare` / `check_pairing`) to prevent unauthenticated RPC simulation or pairing session floods.
- **Trusted Proxy CIDR Validation:** Client IP resolution (`resolve_client_ip` in `crates/turq-server/src/routes.rs`) only honors forwarded IP headers when `TURQ_TRUST_PROXY_HEADERS` is enabled and the direct TCP peer matches an IPv4/IPv6 IP or CIDR entry parsed via `TrustedProxyRange` (`TURQ_TRUSTED_PROXIES`), selecting either the rightmost untrusted IP in `X-Forwarded-For` or `CF-Connecting-IP` per `TURQ_PROXY_HEADER_MODE` (failing closed to the TCP peer IP on malformed headers).

### 2.4 Connector & Web Security

- `apps/web/src/proxy.ts` enforces a per-request 128-bit cryptographic nonce CSP (`script-src 'nonce-...' 'strict-dynamic' 'wasm-unsafe-eval' 'report-sample'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, `form-action 'self'`, `worker-src 'self'`, `report-to csp-endpoint`), report-only Trusted Types (`require-trusted-types-for 'script'`) reporting to `/api/csp-report` via `Reporting-Endpoints`, and route-conditional `Cross-Origin-Opener-Policy: same-origin-allow-popups` (omitted on `/connect` and `/sign` popup-opener routes) alongside `X-Frame-Options: DENY` to prevent clickjacking of `/approve/[id]` and `/sign` (while `apps/web/next.config.ts` sets only static non-CSP headers). `apps/web/src/app/layout.tsx` passes `x-nonce` to the inline theme script, and `packages/wallet-core/src/qr.ts` renders declarative SVG QR matrices (`generateQrMatrix`).
- `Turq Connect` checks exact `event.origin` match on every `window.postMessage` event and blocks `javascript:`/`data:` callback schemes.
- `apps/extension` enforces a strict dApp origin and top-level frame boundary across its content, inpage, and background scripts (verified in `apps/extension/tests/session-and-provider.test.ts`): `isAllowedDappOrigin` (`apps/extension/lib/dapp-origin.ts`) accepts only non-opaque `http:` or `https:` origins and rejects opaque `"null"` origins; `apps/extension/entrypoints/content.ts` exits early on disallowed or opaque origins, checks `event.source === window && event.origin === expectedOrigin`, and targets `expectedOrigin` on every `window.postMessage` call with no `"*"` wildcard fallback; `apps/extension/entrypoints/inpage.ts` filters incoming messages with `event.source === window && event.origin === expectedOrigin`, re-validates `window.location.origin` in `sendRequest`, posts only to `targetOrigin`, and rejects invalid or opaque origins with error `4100` (`"Turq Wallet only connects to http:// or https:// sites."`); `handleDappRpc` (`apps/extension/entrypoints/background.ts`) validates every `TURQ_DAPP_RPC` sender with `resolveValidatedDappSenderOrigin` (`apps/extension/lib/dapp-origin.ts`), requiring `sender.frameId === 0`, a valid `sender.origin`, and exact parity with `sender.tab?.url` (`sender.origin === tabOrigin`), or returning error `4100` (`"Turq Wallet only connects to http:// or https:// sites."`); and `broadcastDappEventToOrigin` (`apps/extension/entrypoints/background.ts`) validates the target origin via `isAllowedDappOrigin` and sends `TURQ_DAPP_EVENT` messages only to `{ frameId: 0 }`. In addition, the extension restricts `browser.storage.session` to `TRUSTED_CONTEXTS` (`apps/extension/entrypoints/background.ts`) and seals both the unlock passphrase and the 32-byte ML-DSA-65 seed (`ξ`) in an ephemeral v2 AAD-bound AES-256-GCM envelope (`apps/extension/lib/session-seal.ts`) so `HYDRATE_SESSION` restores `WasmUnlockedSigner::from_seed()` without re-running Argon2id.
- `apps/pulse` enforces `PULSE_SECURITY_HEADERS` (`apps/pulse/src/lib/security-headers.ts`), combining a strict static CSP (`default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `font-src 'self'`, `img-src 'self'`, `connect-src 'self' https://api.turqwallet.xyz https://soroban-testnet.stellar.org`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, `form-action 'self'`, `worker-src 'self'`) with seven HTTP security headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), geolocation=(), microphone=()`, `Cross-Origin-Resource-Policy: same-origin`, `Strict-Transport-Security: max-age=300`, and `Cross-Origin-Opener-Policy: same-origin-allow-popups`). Header parity across production hosting (`apps/pulse/vercel.json`) and local `vite preview` (`apps/pulse/vite.config.ts`) is verified by `apps/pulse/src/lib/__tests__/security-headers.test.ts`, and because `script-src 'self'` forbids inline scripts, theme bootstrap runs from the externalized `/theme-init.js` script (`apps/pulse/public/theme-init.js`, loaded by `apps/pulse/index.html`).

---

## 3. Multi-Layer Testing & Verification Matrix

### Layer 1: `crates/turq-crypto` (Native + Browser WASM)

- **Unit & Determinism Tests:** Verify identical 24-word mnemonic → HKDF-SHA256 → ML-DSA-65 public key (`1,952 B`) → `TurqFactory` salt across native Rust and `wasm-pack test --headless --chrome`.
- **Deterministic Known-Answer Vector:** `mldsa65_deterministic_known_answer_vector` validates `MlDsa65` keygen, pinned public-key SHA-256 digest, deterministic signing, and verification from a deterministic synthetic `[0..31]` (`0x00..=0x1f`) seed.
- **Negative & Domain-Separation Tests:** Flipping 1 bit in signature, message, public key, or `ctx` string (`turq:soroban-auth:v1` vs `turq:message:v1` vs `turq:admin-proof:v1`) must fail verification, including rejecting `CONTEXT_OFFCHAIN_MSG` signatures in `verify_admin_proof` and rejecting reserved `turq-admin:` domains in `sign_offchain_message`.
- **Vault Round-Trip & Parameter Bounds Tests:** Property test `proptest_vault_roundtrip` verifies Argon2id + AES-GCM encrypt/decrypt round-trips across random passphrases, alongside unit tests verifying wrong-passphrase rejection, tampered-AAD failure, and Argon2id `VaultParams` lower/upper bounds enforcement.

### Layer 2: Soroban Smart Contracts (`contracts/*`)

- **Unit Tests (`soroban-sdk` `testutils`):**
  - `TurqFactory`: deterministic `get_account_address == deploy_account`, idempotent re-deploy returns same `C...` address, emits `AccountDeployed`.
  - `TurqAccount`: exercise `env.try_invoke_contract_check_auth` with real `ml_dsa` signatures; assert `Ok(())` for valid signature, `Error(Crypto, InvalidInput)` for 1-bit flipped signature, wrong key, wrong payload, or mismatched context.
  - `TurqAccount` policies: verify `Frozen` blocks transfers/dApp calls (`AccountFrozen = #1`) while allowing `set_frozen(false)` and `rotate_signer`; verify `MaxPerTx` enforces cumulative caps across all six SEP-41 spending methods (`burn`, `transfer`, `approve`, `burn_from`, `transfer_muxed`, `transfer_from`) (`ExceedsMaxPerTx = #3`).
  - `TurqPulse`: verify `deposit`, `withdraw`, and `attest` fail without `TurqAccount` auth and succeed when authorized by `TurqAccount` via `env.crypto().ml_dsa_65_verify` (`CAP-0087` `verify_sig_ml_dsa_65`).
- **Resource Budget & Property Testing:**
  - Assert Enforcing Mode CPU instructions, memory, and tx size remain well under Protocol 30 limits (`400M` CPU, `~129 KB` tx size).
  - `proptest` property tests cover policy caps, stroop parsing/formatting, and `turq-crypto` vault bounds.

### Layer 3: `crates/turq-server` & `crates/turq-agent-demo`

- **Policy Firewall Tests:** Verify `per_tx_limit_stroops`, rolling 24h `daily_limit_stroops` (summing `APPROVED_SETTLED`, `PENDING_APPROVAL`, and `SUBMITTING` rows to prevent parallel split-bypass), `allowed_recipients` (across both `turq_propose_transfer` and top-level/nested SEP-41 contract calls for `transfer`, `transfer_muxed`, `approve`, and `transfer_from`, including muxed-address normalization to `G...`/`C...`, `RECIPIENT_NOT_ALLOWLISTED`, and `INVALID_INPUT` on malformed recipients), `allowed_contracts` (including self-call blocking on `wallet_c_address` for both `asset_sac` and `contract_id`), SEP-41 contract-call risk flags (`NEW_RECIPIENT` and `REGULATED_ASSET_FLAG`), strict leaf-SAC transfer auth validation (`validate_recorded_transfer_auth_entries`: one direct address entry for `wallet_c_address`, zero `sub_invocations`, matching `asset_sac`, method `transfer`, and exact `(wallet, recipient, amount)` arguments), expired tokens, and `TOKEN_REVOKED` / `WALLET_FROZEN` errors.
- **Approval Queue State Machine Tests:** Verify every valid/invalid transition (`PENDING_APPROVAL` → `SUBMITTING` → `APPROVED_SETTLED`, `FAILED_ONCHAIN`, or pre-broadcast rollback to `PENDING_APPROVAL`; and `PENDING_APPROVAL` → `REJECTED`, `EXPIRED`, `CANCELLED_BY_FREEZE`).
- **Relayer XDR Security Tests:** Reject malformed XDR, multi-op envelopes, payloads attempting to inject the fee-payer's `G...` address into `SorobanAuthorizationEntry`, and signed approval submissions whose authorization entry count, `root_invocation`, credentials, or delegate trees differ from the queued proposal (`verify_auth_entries_match_proposal` returning `APPROVAL_XDR_MISMATCH`).
- **Admin Proof Replay & Binding Tests:** Reject reused nonces (`ADMIN_PROOF_REPLAYED`), mutated HTTP method/path/body hashes, and expired timestamps (`> 60s`).
- **Concurrency & Rate-Limit Stress Tests:** Concurrent MCP proposals and sequential Testnet relayer submissions without SQLite lock errors or `tx_bad_seq` collisions, plus `429 Too Many Requests` enforcement on `/api/v1/accounts/deploy` and `/api/v1/accounts/{c_address}/fund`.

### Layer 4: Shared TypeScript Packages, End-to-End Browser & Live Testnet Verification

- **Shared Package Unit Suites (`@turq/wallet-core`, `@turq/wallet-ui`):** Run via `pnpm --filter @turq/wallet-core test` (4 consolidated Vitest suites in `packages/wallet-core/src/__tests__/` covering the crypto worker, Stellar XDR helpers, wallet refresh state, and `turq-crypto` WASM integration) and `pnpm --filter @turq/wallet-ui test` (38 Vitest suites: 22 in `packages/wallet-ui/src/components/__tests__/`, 13 in `packages/wallet-ui/src/lib/__tests__/`, and 3 in `packages/wallet-ui/src/testing/__tests__/` covering shared views, components, accessibility/focus utilities, and the shared testing exports `@turq/wallet-ui/testing/dom-shim`, `@turq/wallet-ui/testing/platform-adapter`, and `@turq/wallet-ui/testing/wallet-test-provider`).
- **API Docs & OpenAPI Parity (`pnpm verify:api-docs`):** `scripts/verify-api-docs-parity.mjs` runs in CI (`api-docs-parity`) on Rust, Mintlify, and CI configuration changes to ensure documented REST/MCP endpoints and OpenAPI schemas stay synchronized with `crates/turq-server`.
- **Browser E2E (e2e) (`apps/web`) & Shared Server Harness:** Wallet creation, 24-word export & deterministic restore, Testnet XLM Faucet funding, ML-DSA transfer confirmation, classic `G...` quantum audit rendering, external `/connect` + `/sign` flows, and Agent Approval Queue approval/rejection/pause. Both `apps/web` (`apps/web/tests/support/turq-service.ts`) and `apps/extension` (`apps/extension/scripts/verify-extension-e2e.mjs`) spawn isolated `turq-server` instances via the shared `scripts/turq-server-harness.mjs` harness.
- **Extension & TurqPulse (`apps/extension`, `apps/pulse`):** Multi-browser manifest/unit/build checks, full Chromium MV3 E2E (`apps/extension/scripts/verify-extension-e2e.mjs`), and `apps/pulse` Vitest/Vite verification (including `apps/pulse/src/lib/__tests__/security-headers.test.ts` security-header parity tests).
- **Dependency Security & Supply-Chain Audits (`reusable-dependency-audit.yml`):** `.github/workflows/reusable-dependency-audit.yml` enforces Rust crate advisory, license, ban, and source policies (`cargo deny check advisories licenses bans sources` against `deny.toml`) and JavaScript vulnerability checks (`pnpm audit --audit-level=high` / `pnpm audit:js`). It runs in CI (`.github/workflows/ci.yml`), on extension releases (`.github/workflows/release.yml`), and on a weekly Monday 09:00 UTC schedule (`0 9 * * 1`) in `.github/workflows/dependency-audit-schedule.yml` to catch newly disclosed advisories even when no lockfiles change.
- **Release Governance Drift Verification:** `.github/workflows/release.yml` runs `node scripts/sync-release-governance.mjs --check` (`pnpm release:governance:check`) against `.github/release-governance.json` on tagged releases to verify that the protected `release` deployment environment (with required reviewers and `v*` tag policy) and active `refs/tags/v*` tag ruleset remain intact before packaging and publishing.
- **Live Testnet Smoke (`turq-agent-demo`):** Execute against running `turq-server` and Stellar Testnet (`https://soroban-testnet.stellar.org`) confirming verifiable StellarExpert Testnet transaction hashes.

---

## 4. Verification Matrix

| Capability                                                                        | Primary Implementation                                                        | Verification Evidence                                                    |
| :-------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- | :----------------------------------------------------------------------- |
| 24-word creation, Testnet funding, real ML-DSA transfer + StellarExpert Tx Hash   | `turq-crypto`, `turq-factory`, `turq-account`, `turq-server`, `apps/web`      | WASM test + Soroban Testnet settlement + Browser E2E (e2e)               |
| Deterministic 24-word restore resolves identical ML-DSA wallet                    | `turq-crypto` HKDF + `TurqFactory` SHA-256 salt                               | Cross-target determinism unit test + E2E restore check                   |
| Standalone `TurqPulse` savings vault + `window.turq` / popup signing              | `TurqPulse`, `apps/pulse`, `apps/extension`, `apps/web` (`/connect`, `/sign`) | `turq-pulse` contract tests + live Testnet deposit/withdraw/transfer txs |
| AI Agent / CLI connects via MCP scoped token, audits `G...`, proposes tx to queue | `turq-server` (`rmcp` + auditor), `turq-agent-demo`                           | Integration tests + `turq-agent-demo` CLI run                            |
| Browser ML-DSA approval settles on Testnet; revoke/freeze blocks immediately      | `turq-server` policy + SQLite + SSE, `TurqAccount.set_frozen`                 | Approval state-machine tests + revocation/freeze tests                   |
| Clean `git clone` builds and runs cleanly from docs                               | Workspace Cargo + Next.js + `README.md` / `AGENTS.md`                         | Fresh-clone build, `cargo test --workspace`, and `pnpm build`            |
