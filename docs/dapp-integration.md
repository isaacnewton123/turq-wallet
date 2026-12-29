# dApp Integration & TurqPulse

> **Related Docs:** [Architecture](./architecture.md) · [Smart Contracts](./smart-contracts.md) · [UX & Design System](./ux-and-design-system.md) · [Security & Testing](./security-and-testing.md)

The consumer Turq Wallet UI focuses on balances, transfers, AI assistant approvals, and classic account upgrades. Developer integration guides, provider APIs, and Soroban contract invocation patterns live here and on [docs.turqwallet.xyz/dapp-integration](https://docs.turqwallet.xyz/dapp-integration).

---

## 1. Standalone Reference dApp: TurqPulse

**[TurqPulse](https://pulse.turqwallet.xyz)** is a standalone savings app interacting with the live Protocol 30 `TurqPulse` contract (`CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`):

- **Savings Vault:** `deposit(user, token, amount)`, `withdraw(user, token, amount)`, and `balance_of(user, token)` for Native XLM SAC and Circle USDC SAC. (The deployed `TurqPulse` contract bytecode also retains `attest` and `get_attestation`, though `pulse.turqwallet.xyz` focuses on the savings vault.)

Inside Turq Wallet's **Explore** view, TurqPulse is listed as a featured live dApp card linking directly to `https://pulse.turqwallet.xyz`.

Developers testing `window.turq` can run live connect, message signing, transaction signing, and disconnect flows directly inline at [docs.turqwallet.xyz/dapp-integration](https://docs.turqwallet.xyz/dapp-integration).

---

## 2. Browser Extension Provider (`window.turq`)

The Turq Wallet browser extension (Chrome, Brave, Edge, Opera, and Firefox) injects `window.turq` on `http://` and `https://` pages and dispatches `turq#initialized`:

- `request({ method, params? })` -> raw JSON-RPC dispatch helper
- `connect({ appName?, onlyIfTrusted? })` -> `{ cAddress, publicKeyHex, network }`
- `disconnect()` -> `{ disconnected: boolean }`
- `isConnected()` -> `{ connected: boolean }`
- `getAccount()` -> `{ cAddress, publicKeyHex, network } | null`
- `getNetwork()` -> `{ network, networkPassphrase }`
- `signMessage(message, { appName?, summary? })` -> domain-separated `turq:message:v1` ML-DSA-65 proof
- `signAuthEntry(preimageXdr, { appName?, summary? })` -> `{ cAddress, payloadHex, signatureHex }`
- `signTransaction(unsignedXdr, { networkPassphrase?, appName?, summary? })` -> `{ cAddress, signedXdr, minResourceFeeStroops }`
- Events: `accountsChanged`, `disconnect`

---

## 3. Web Wallet Popup & Deep-Link Handshake

When the browser extension is not installed, web dApps can open `https://app.turqwallet.xyz/connect` or `https://app.turqwallet.xyz/sign` in a popup (`width=460,height=720`). The popup emits `{ type: "turq:ready" }` when mounted and responds to strict-origin JSON-RPC 2.0 `window.postMessage` requests (`turq:connect`, `turq:sign_message`, `turq:sign_auth_entry`, `turq:sign_transaction`).

Redirect-based callers may pass `?request=<base64url(JSON)>&callback=<https_url>`. Turq Wallet blocks non-HTTPS (except `http://localhost` / `http://127.0.0.1`), `javascript:`, and `data:` callbacks, and returns signed payloads in the URL fragment (`#turq_result=<base64url>`).

See `apps/pulse/src/lib/turq-wallet-client.ts` and `apps/pulse/src/lib/pulse-chain.ts` for the complete reference implementation.
