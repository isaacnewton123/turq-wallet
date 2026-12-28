# Turq Wallet Browser Extension

Self-custodial post-quantum Stellar Smart Account wallet for **Chrome, Brave, Edge, Opera, and Firefox**.

## Features

- **Post-Quantum Smart Accounts:** Deterministic 24-word BIP-39 recovery phrases deriving NIST FIPS 204 **ML-DSA-65** keys (`CAP-0087`) inside a local Web Worker running WebAssembly.
- **Persistent Unlocked Session:** Close and reopen the toolbar popup without re-entering your passphrase until your auto-lock timer expires or you lock manually.
- **Multiple Surfaces:** Toolbar popup (`380×600`), side panel (Chrome, Brave, Edge) / sidebar (Opera), full-tab wallet view, and dedicated dApp approval windows.
- **dApp Provider (`window.turq`):** Connect websites, sign off-chain messages (`turq:message:v1`), authorize Soroban entries, and sign transactions with human review on every request.
- **AI Assistant Controls:** Scoped agent pairing, rolling spend caps, approval queue with live toolbar badge count, and one-click Emergency Pause.
- **Classic Account Upgrade:** Inspect older `G…` addresses for Ed25519 exposure and build unsigned migration transfers into your `C…` Smart Account.
- **Connected Sites & Custom Endpoints:** Manage trusted origins and switch API / Soroban RPC endpoints right from Settings.

## Download & Install

Pre-built `v0.1.2` archives for **Chrome, Brave, Edge, Opera, and Firefox** are published on [GitHub Releases](https://github.com/isaacnewton123/turq-wallet/releases/latest) and linked from [turqwallet.xyz/#extension](https://turqwallet.xyz/#extension).

- Web Wallet: [https://app.turqwallet.xyz](https://app.turqwallet.xyz)
- TurqPulse dApp: [https://pulse.turqwallet.xyz](https://pulse.turqwallet.xyz)
- Developer Playground: [https://playground.turqwallet.xyz](https://playground.turqwallet.xyz)
- Docs: [https://docs.turqwallet.xyz](https://docs.turqwallet.xyz)
- Support: [support@turqwallet.xyz](mailto:support@turqwallet.xyz)

## Development & Packaging

Use `bun` in `apps/extension`:

```bash
bun install

# Type-check & run unit tests
bun run compile
bun run test

# Live development servers
bun run dev           # Chrome / Brave / Edge
bun run dev:firefox   # Firefox

# Production builds
bun run build:all     # Builds Chrome, Brave, Edge, Opera, and Firefox targets

# Store-ready zip archives (written to .output/)
bun run zip:all
```

## Installing Locally

### Chrome, Brave, Edge, and Opera

1. Run `bun run build:all` (or `bun run build`, `bun run build:brave`, `bun run build:edge`, `bun run build:opera`).
2. Open the extensions page (`chrome://extensions`, `brave://extensions`, `edge://extensions`, or `opera://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select:
   - Chrome: `apps/extension/.output/chrome-mv3`
   - Brave: `apps/extension/.output/brave-mv3` (or `apps/extension/.output/chrome-mv3`)
   - Edge: `apps/extension/.output/edge-mv3`
   - Opera: `apps/extension/.output/opera-mv3`

### Firefox

1. Run `bun run build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `apps/extension/.output/firefox-mv2/manifest.json`.

## Connecting a dApp (`window.turq`)

Turq injects `window.turq` on `http://` and `https://` pages and dispatches the `turq#initialized` event:

```ts
const account = await window.turq.connect();
console.log(account.cAddress, account.publicKeyHex);

const proof = await window.turq.signMessage("Sign in to Example App");
console.log(proof.signatureHex); // 3,309-byte ML-DSA-65 signature (6,618 hex chars)
```

Supported methods: `connect`, `disconnect`, `isConnected`, `getAccount`, `getNetwork`, `signMessage`, `signAuthEntry`, `signTransaction`, `request`, `on`, and `off`.

## Security Notes

- Your 24-word mnemonic and ML-DSA-65 signing key stay inside local browser storage encrypted with Argon2id + AES-256-GCM.
- Unlocked session passphrases exist only in ephemeral `browser.storage.session` / background RAM and never persist to disk.
- Every dApp request and AI assistant proposal requires explicit user confirmation.
- Default production endpoints target `https://api.turqwallet.xyz` and `https://soroban-testnet.stellar.org`, and can be switched anytime in **Settings → Advanced network & key settings**.
