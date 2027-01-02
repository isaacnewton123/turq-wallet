# dApp Integration & TurqPulse

> **Related Docs:** [Architecture](./architecture.md) · [Smart Contracts](./smart-contracts.md) · [UX & Design System](./ux-and-design-system.md) · [Security & Testing](./security-and-testing.md)

The consumer Turq Wallet UI focuses on balances, transfers, AI assistant approvals, and classic account upgrades. Developer integration guides, provider APIs, and Soroban contract invocation patterns live here and on [docs.turqwallet.xyz/dapp-integration](https://docs.turqwallet.xyz/dapp-integration).

---

## 1. Standalone Reference dApp: TurqPulse

**[TurqPulse](https://pulse.turqwallet.xyz)** is a standalone savings app interacting with the live Protocol 30 `TurqPulse` contract (`CABYA2MOZYUXJ6TNQXZNTD523OLOADBHARPVKB55Z22A4NX735NMPMCT`):

- **Savings Vault:** `deposit(user, token, amount)`, `withdraw(user, token, amount)`, and `balance_of(user, token)` for Native XLM SAC and Circle USDC SAC. (The deployed `TurqPulse` contract bytecode also retains `attest` and `get_attestation`, though `pulse.turqwallet.xyz` focuses on the savings vault.)

Inside Turq Wallet's **Apps** view, TurqPulse is listed as a featured live dApp card linking directly to `https://pulse.turqwallet.xyz`.

Developers testing SEP-60 (`xyz.turqwallet`) discovery or legacy `window.turq` can run live connect, message signing, transaction signing, and disconnect flows directly inline at [docs.turqwallet.xyz/dapp-integration](https://docs.turqwallet.xyz/dapp-integration).

---

## 2. SEP-60 Discovery, SEP-43 Provider & Legacy `window.turq`

The Turq Wallet browser extension (Chrome, Brave, Edge, Opera, and Firefox) operates only on top-level (`frameId === 0`) non-opaque `http://` and `https://` frames (skipping injection on disallowed or opaque `"null"` origins such as sandboxed `iframe`s). It announces a frozen **SEP-60** provider detail alongside the legacy `window.turq` global (`turq#initialized`):

- **SEP-60 handshake:** Listen for `sep0060:announceProvider` before dispatching `sep0060:requestProvider`. Deduplicate by `info.uuid` (rejecting collisions with a different `provider` reference) and match `info.rdns === "xyz.turqwallet"`. Compatible with `@stellar-wallets-kit/sep60` (`Sep60Module`). Render `info.icon` (`96×96` PNG data URI) strictly with `<img>`.
- **SEP-43 methods on `detail.provider`:**
  - `getAddress()` -> `{ address, publicKeyHex, network }`
  - `getNetwork()` -> `{ network, networkPassphrase }` (`"TESTNET"` on Stellar Testnet)
  - `signTransaction(xdr, opts?)` -> `{ signedTxXdr, signerAddress, minResourceFeeStroops }`
  - `signAuthEntry(authEntry, opts?)` -> `{ signedAuthEntry, signerAddress, payloadHex, signatureHex }` (`signedAuthEntry` is base64 of the raw 3,309-byte ML-DSA-65 signature for `@stellar/stellar-sdk` `authorizeEntry`)
  - `signMessage(message, opts?)` -> `{ signedMessage, signerAddress, signatureHex, digestHex, timestamp, publicKeyHex, context, domain, message }` (`signedMessage` is base64 of the raw 3,309-byte signature)
- **SEP-43 error codes:** `-1` (internal / pending queue cap `-32002`), `-2` (upstream RPC/network), `-3` (invalid request, address mismatch, or `signAuthEntry`/`signMessage` passphrase mismatch), `-4` (user rejected `4001` or disconnected `4100`).

### Legacy `window.turq` Provider (Backwards Compatibility)

For integrations targeting `window.turq` directly or supporting pre-SEP-60 extension installs (such as `v0.1.6`), `window.turq` remains available unchanged:

- `request({ method, params? })` -> raw JSON-RPC dispatch helper
- `connect({ appName?, onlyIfTrusted? })` -> `{ cAddress, publicKeyHex, network }`
- `disconnect()` -> `{ disconnected: boolean }`
- `isConnected()` -> `{ connected: boolean }`
- `getAccount()` -> `{ cAddress, publicKeyHex, network } | null`
- `getNetwork()` -> `{ network, networkPassphrase }`
- `signMessage(message, { appName?, summary? })` -> domain-separated `turq:message:v1` ML-DSA-65 proof (rejects any domain prefixed with `turq-admin:` in both TypeScript and Rust)
- `signAuthEntry(preimageXdr, { appName?, summary? })` -> `{ cAddress, payloadHex, signatureHex }` (validates strict base64 without trailing bytes and accepts only `HashIdPreimage::SorobanAuthorization` or CAP-71 `HashIdPreimage::SorobanAuthorizationWithAddress`)
- `signTransaction(unsignedXdr, { networkPassphrase?, appName?, summary? })` -> `{ cAddress, signedXdr, minResourceFeeStroops }` (validates strict base64 without trailing bytes and accepts only a single-operation `invokeHostFunction` `TransactionV1Envelope`)
- Events: `accountsChanged`, `disconnect` (delivered only to top-level frames, `frameId === 0`)

### Connection Gate & Popup Lifecycle

- **Active-connection gate:** `turq:sign_message`, `turq:sign_auth_entry`, and `turq:sign_transaction` require an active site connection and immediately reject with error `4100` without opening an approval popup when the origin is disconnected. Calling `connect({ onlyIfTrusted: true })` on an unconnected site also returns `4100`.
- **Disconnect cancellation:** Disconnecting a site (or disconnecting all sites) immediately cancels any open signing popups for that site with error `4100`. The background worker also re-checks site connection before resolving signing requests and returns `4100` if disconnected.
- **Pending popup queue limits:** The extension allows at most **1** pending approval popup per origin and **5** globally across all origins, with a **5-minute TTL** (expired requests reject with `4001`).

### JSON-RPC Error Codes

| Code     | Meaning                                                                                                                                                                                                                                                                                       |
| :------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `4100`   | Site is not connected, origin is disallowed (non-`http://`/`https://` or opaque `"null"` origin), request came from a subframe (`frameId !== 0`), sender and tab origins do not match (`"Turq Wallet only connects to http:// or https:// sites."`), or site was disconnected during signing. |
| `4001`   | User declined the request, closed the approval popup window, or the 5-minute approval timeout expired.                                                                                                                                                                                        |
| `-32002` | Pending approval popup limit reached (max 1 per origin or 5 globally).                                                                                                                                                                                                                        |
| `-32601` | Unsupported JSON-RPC method.                                                                                                                                                                                                                                                                  |
| `-32603` | Failed to open the approval popup window.                                                                                                                                                                                                                                                     |

### Signing Validation & Security Rules

- **`signAuthEntry` preimage validation:** `inspectSorobanAuthPreimageXdr` rejects malformed base64 and unexpected trailing bytes after the decoded XDR payload, accepts only `HashIdPreimage::SorobanAuthorization` or CAP-71 `HashIdPreimage::SorobanAuthorizationWithAddress`, and fails closed (`ok: false`) if risk scanning exceeds 256 invocation nodes (`MAX_RISK_SCAN_NODES`) or encounters an unparseable contract address. Both the extension and web wallet approval views flag self-calls targeting the user's own Smart Account (`rotate_signer`, `upgrade`, `set_frozen`, `set_max_per_tx`, or other direct calls, including nested sub-invocations), network mismatches, and authorizing-address mismatches.
- **`signTransaction` envelope validation:** `inspectSorobanTransactionEnvelopeXdr` (`packages/wallet-core/src/stellar-xdr.ts`) rejects malformed base64, unexpected trailing bytes after the decoded XDR payload, non-`TransactionV1Envelope` envelopes, zero-operation or multi-operation envelopes, and non-`invokeHostFunction` operations. It decodes the outer host function and every `SorobanAuthorizationEntry` invocation tree, runs `evaluateSorobanAuthRisks` across the outer call, matching wallet auth entries, and `networkPassphrase`, and flags network mismatches, unknown network IDs, and Smart Account self-calls (`rotate_signer`, `upgrade`, `set_frozen`, `set_max_per_tx`, or other direct and nested calls). Both `inspectSorobanTransactionEnvelopeXdr` (returning `ok: false`) and `signAndEnforceEnvelope` (throwing before signing) fail closed when risk scanning exceeds 256 invocation nodes (`MAX_RISK_SCAN_NODES`) or encounters an unparseable contract address. Both the extension and web wallet approval views (`DappApprovalReview` in `packages/wallet-ui/src/components/dapp-approval-review.tsx`) load `@turq/wallet-core/stellar-xdr` asynchronously via `useDappRequestInspection`, keep confirmation disabled while `inspectionLoading` is `true`, render risk warnings via `ApprovalReviewShell` and `RiskBannerList` alongside `SorobanTransactionReviewRows`, display `Could not read transaction request` (or `Could not read approval request` for auth preimage decode errors) and disable confirmation on decode failure, and block signing in `executeDappApproval` when inspection fails.
- **Reserved admin domain blocking:** Off-chain message signing (`signMessage` / `turq:sign_message`) rejects any domain prefixed with `turq-admin:` in both TypeScript (`packages/wallet-core/src/turq-connect.ts`) and Rust (`crates/turq-crypto/src/signing.rs`).

---

## 3. Web Wallet Popup & Deep-Link Handshake

When the browser extension is not installed, web dApps can open `https://app.turqwallet.xyz/connect` or `https://app.turqwallet.xyz/sign` in a popup (`width=460,height=720`). The popup emits `{ type: "turq:ready" }` when mounted and responds to strict-origin JSON-RPC 2.0 `window.postMessage` requests (`turq:connect`, `turq:sign_message`, `turq:sign_auth_entry`, `turq:sign_transaction`).

Redirect-based callers may pass `?request=<base64url(JSON)>&callback=<https_url>`. Turq Wallet blocks non-HTTPS (except `http://localhost` / `http://127.0.0.1`), `javascript:`, and `data:` callbacks, and returns signed payloads in the URL fragment (`#turq_result=<base64url>`).

See `apps/pulse/src/lib/turq-wallet-client.ts`, `apps/pulse/src/lib/pulse-chain.ts`, and `apps/pulse/src/lib/pulse-health.ts` (which separates relayer health checks from Stellar SDK imports) for the complete reference implementation.
