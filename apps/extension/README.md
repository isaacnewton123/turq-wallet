# Turq Wallet Browser Extension

Self-custodial post-quantum Stellar Smart Account wallet for **Chrome, Brave, Edge, Opera, and Firefox**.

## Features

- **Post-Quantum Smart Accounts:** Deterministic 24-word BIP-39 recovery phrases deriving NIST FIPS 204 **ML-DSA-65** keys (`CAP-0087`) inside a local Web Worker running WebAssembly.
- **Persistent Unlocked Session:** Close and reopen the toolbar popup without re-entering your passphrase until your auto-lock timer expires or you lock manually.
- **Multiple Surfaces:** Toolbar popup (`380×600`), side panel (Chrome, Brave, Edge) / sidebar (Opera), full-tab wallet view, and dedicated dApp approval windows.
- **dApp Provider (SEP-60 & `window.turq`):** Announces Turq Wallet via **SEP-60** (`rdns: "xyz.turqwallet"`) with **SEP-43** signing methods (`getAddress`, `getNetwork`, `signTransaction`, `signAuthEntry`, `signMessage`) alongside the legacy `window.turq` provider, with human review on every request.
- **AI Assistant Controls:** Scoped agent pairing, rolling spend caps, approval queue with live toolbar badge count, and one-click Emergency Pause.
- **Classic Account Upgrade:** Inspect older `G…` addresses for Ed25519 exposure and build unsigned migration transfers into your `C…` Smart Account.
- **Connected Sites & Custom Endpoints:** Manage trusted origins and switch API / Soroban RPC endpoints right from Settings.

## Download & Install

Pre-built archives for **Chrome, Brave, Edge, Opera, and Firefox** (plus the Firefox source archive, `SHA256SUMS.txt`, and SLSA build provenance attestations) are published automatically on [GitHub Releases](https://github.com/isaacnewton123/turq-wallet/releases/latest) and linked from [turqwallet.xyz/#extension](https://turqwallet.xyz/#extension).

- Web Wallet: [https://app.turqwallet.xyz](https://app.turqwallet.xyz)
- TurqPulse dApp: [https://pulse.turqwallet.xyz](https://pulse.turqwallet.xyz)
- Docs: [https://docs.turqwallet.xyz](https://docs.turqwallet.xyz)
- Support: [support@turqwallet.xyz](mailto:support@turqwallet.xyz)

### Verifying a Release

Before sideloading a downloaded archive, verify its SHA-256 digest and GitHub SLSA build provenance attestation:

```bash
# 1. Verify the downloaded archive against SHA256SUMS.txt from the same release
sha256sum -c SHA256SUMS.txt --ignore-missing

# 2. Verify SLSA build provenance with GitHub CLI (replace <version> and <browser>)
gh attestation verify turq-wallet-<version>-chrome.zip --repo isaacnewton123/turq-wallet
gh attestation verify SHA256SUMS.txt --repo isaacnewton123/turq-wallet
```

## Development & Packaging

Install dependencies from the repository root with `pnpm`, then run scripts in `apps/extension`:

```bash
# From the repository root
pnpm install

# From apps/extension (or with pnpm --filter turq-wallet <script>)
# Lint, type-check & run unit tests
pnpm lint
pnpm compile
pnpm test

# Live development servers
pnpm dev           # Chrome / Brave / Edge
pnpm dev:firefox   # Firefox

# Production builds
pnpm build:all     # Builds Chrome, Brave, Edge, Opera, and Firefox targets

# MV3 end-to-end verification (requires build:all)
pnpm test:e2e

# Local packaging verification (writes all 5 browser ZIPs + Firefox sources to .output/)
pnpm zip:all
```

### Shared Assets & Fonts

The extension bundles its shared brand logos and variable WOFF2 fonts from `@turq/wallet-ui` via WXT hooks in `apps/extension/wxt.config.ts` (see [`docs/ux-and-design-system.md`](../../docs/ux-and-design-system.md) for the canonical asset inventory, font weight ranges, and shared stylesheet contracts; edit source files in `packages/wallet-ui/assets/` rather than `.output/`):

- **`build:publicAssets` & `prepare:publicPaths` Hooks (`apps/extension/wxt.config.ts`):** Read canonical brand logo and font paths from `@turq/wallet-ui/asset-manifest` — alongside `wasm/turq_crypto_bg.wasm` from `packages/wallet-core/wasm/` and the generated `theme-init.js` script built via `buildThemeInitScript` from `@turq/wallet-ui/theme-bootstrap` — to emit/copy them into the extension build output and register them in WXT's public path types.
- **Scoped `web_accessible_resources`:** `apps/extension/wxt.config.ts` exposes only `inpage.js` in `web_accessible_resources` (for `http://*/*` and `https://*/*`), keeping the bundled logos and fonts internal to extension pages.
- **Shared Stylesheets (`apps/extension/assets/globals.css`):** Imports `@turq/wallet-ui/styles/base.css` and `@turq/wallet-ui/styles/fonts.css`.

### Cutting a Release

Official releases are built and published automatically by `.github/workflows/release.yml`:

1. Update `"version"` in `apps/extension/package.json` to `X.Y.Z` and verify locally with `pnpm lint && pnpm compile && pnpm test && pnpm build:all && pnpm test:e2e && pnpm zip:all`.
2. Merge the version bump to `main` and push a matching semver tag:
   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
3. GitHub Actions validates tag/version parity, verifies `HEAD` is an ancestor of `origin/main` (`git merge-base --is-ancestor HEAD origin/main`), checks that no GitHub Release already exists for the tag (`gh release view`, preserving release immutability), runs `scripts/sync-release-governance.mjs --check` against `.github/release-governance.json` to prevent governance drift, compiles `crates/turq-crypto` to WASM, runs the `dependency-audit` job (`cargo deny check advisories licenses bans sources` and `pnpm audit --audit-level=high`) alongside Rust, shared-package, and extension test gates, packages all 5 browser targets plus the Firefox source archive, runs `scripts/publish-edge-addon.mjs --dry-run` on the Edge ZIP without store credentials, generates `SHA256SUMS.txt`, and pauses for required reviewer approval in the protected `release` environment before signing SLSA build provenance attestations and publishing the immutable GitHub Release.
4. Once `publish-release` succeeds, the isolated downstream `publish-edge-addon` job runs inside the protected `release` environment (`environment: release`) and pauses for a second required reviewer approval before uploading and submitting `turq-wallet-X.Y.Z-edge.zip` to Microsoft Edge Add-ons via the **Publish API v1.1** (`scripts/publish-edge-addon.mjs` using `release` environment secrets `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY`—stored only in the `release` environment, never as repository-level secrets). Because it runs in its own job downstream of `publish-release`, missing-secret fixes or Partner Center retries can be re-run without affecting the immutable GitHub Release.

To run Edge Add-ons package validation locally or perform a manual Partner Center retry from the repository root (live submission without `--dry-run` requires `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY` in the environment):

```bash
# Local package dry-run validation
pnpm release:edge:publish --dry-run --zip apps/extension/.output/turq-wallet-<version>-edge.zip --version <version>

# Manual Partner Center submission retry
pnpm release:edge:publish --zip apps/extension/.output/turq-wallet-<version>-edge.zip --version <version> --notes "Turq Wallet v<version> submission"
```

## Installing Locally

### Chrome, Brave, Edge, and Opera

1. Run `pnpm build:all` (or `pnpm build`, `pnpm build:brave`, `pnpm build:edge`, `pnpm build:opera`).
2. Open the extensions page (`chrome://extensions`, `brave://extensions`, `edge://extensions`, or `opera://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select:
   - Chrome: `apps/extension/.output/chrome-mv3`
   - Brave: `apps/extension/.output/brave-mv3` (or `apps/extension/.output/chrome-mv3`)
   - Edge: `apps/extension/.output/edge-mv3`
   - Opera: `apps/extension/.output/opera-mv3`

### Firefox

1. Run `pnpm build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `apps/extension/.output/firefox-mv2/manifest.json`.

## Connecting a dApp (SEP-60 & `window.turq`)

Turq operates only on top-level (`frameId === 0`) non-opaque `http://` and `https://` frames (skipping injection on disallowed or opaque `"null"` origins). It announces a frozen **SEP-60** provider detail (`sep0060:announceProvider` / `sep0060:requestProvider`, `rdns: "xyz.turqwallet"`) implementing the 5 **SEP-43** methods (`getAddress`, `getNetwork`, `signTransaction`, `signAuthEntry`, `signMessage`) alongside the legacy `window.turq` global and `turq#initialized` event:

```ts
const account = await window.turq.connect();
console.log(account.cAddress, account.publicKeyHex);

const proof = await window.turq.signMessage("Sign in to Example App");
console.log(proof.signatureHex); // 3,309-byte ML-DSA-65 signature (6,618 hex chars)
```

Supported methods: `connect`, `disconnect`, `isConnected`, `getAccount`, `getNetwork`, `signMessage`, `signAuthEntry`, `signTransaction`, `request`, `on`, and `off`.

Requests from subframes (`frameId !== 0`), opaque `"null"` origins, or mismatched sender/tab origins reject with error `4100` (`"Turq Wallet only connects to http:// or https:// sites."`). Provider events (`accountsChanged`, `disconnect`) are delivered only to top-level frames (`frameId === 0`).

## Security Notes

- Your 24-word mnemonic and ML-DSA-65 signing key stay inside local browser storage encrypted with Argon2id + AES-256-GCM.
- Unlocked sessions restrict `browser.storage.session` to `TRUSTED_CONTEXTS` (`entrypoints/background.ts`) and seal both the unlock passphrase and the 32-byte ML-DSA-65 seed (`ξ`) in a v3 AAD-bound AES-256-GCM envelope (`SEALED_SESSION_ENVELOPE_VERSION = 3`, AAD prefix `turq-session:v3|`, rejecting envelopes containing `keyB64`) in `lib/session-seal.ts`. The non-extractable AES-256-GCM `CryptoKey` is persisted in IndexedDB (`turq_session_seal_v1`, store `session_keys`, record `active`) via `createIndexedDbSessionKeyStore()` and cleared via `clearSessionKey()` inside `clearSessionEnvelope()` on explicit lock, auto-lock alarm expiry (`onAlarm`), extension install (`onInstalled`), and browser startup (`onStartup`), allowing `WasmUnlockedSigner::from_seed()` to hydrate the unlocked signer without re-running Argon2id.
- Extension pages enforce a hardened manifest `content_security_policy.extension_pages` policy (`wxt.config.ts`): `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self';` across all five targets, plus `require-trusted-types-for 'script'; trusted-types turq-worker;` on MV3 targets (omitted on Firefox MV2 to preserve the `128.0` `strict_min_version` floor).
- The dApp provider bridge enforces strict `window.postMessage` `event.origin` and `targetOrigin` checks with no `"*"` wildcard fallback (`entrypoints/content.ts`, `entrypoints/inpage.ts`), validates every `TURQ_DAPP_RPC` sender in the background via `resolveValidatedDappSenderOrigin` (`lib/dapp-origin.ts`, `entrypoints/background.ts`, requiring `frameId === 0` and exact `sender.origin === tabOrigin` parity, or returning error `4100`), and scopes `TURQ_DAPP_EVENT` broadcasts exclusively to `{ frameId: 0 }`.
- Every dApp request and AI assistant proposal requires explicit user confirmation.
- Default production endpoints target `https://api.turqwallet.xyz` and `https://soroban-testnet.stellar.org`, and can be switched anytime in **Settings → Advanced network & key settings**.
