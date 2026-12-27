# Explore / dApps Directory & External Signing Connector

> **Related Docs:** [Architecture](./architecture.md) · [Smart Contracts](./smart-contracts.md) · [UX & Design System](./ux-and-design-system.md) · [Security & Testing](./security-and-testing.md)

---

## 1. Soroban Account Abstraction & Generic dApp Execution

In Stellar Protocol 30, every Soroban protocol that authorizes user actions via `Address::require_auth()` (including SEP-41 tokens, Stellar Asset Contracts, AMMs, lending pools, escrow vaults, and attestation registries) is natively compatible with `TurqAccount` (`C...`) addresses. When a contract calls `user.require_auth()`, the Soroban host delegates verification directly to `TurqAccount::__check_auth`, which validates the user's **ML-DSA-65** signature.

Because Turq ships as a **standalone Web Wallet** (requiring no browser extension), it provides three complementary ways to interact with Soroban dApps:

1. **Curated Explore / dApps Directory:** Discover Stellar ecosystem protocols categorized across DeFi, Payments, RWA, Oracles, and Agentic/x402 infrastructure.
2. **Built-In Vault & Attestations (`TurqPulse`) & Generic Contract Invoker:** Execute live Soroban invocations directly from the wallet UI with simulation previews and ML-DSA-65 signing.
3. **`Turq Connect` External Signing Connector:** A zero-extension URL deep-link and `window.postMessage` handshake allowing third-party web dApps to request ML-DSA-65 transaction or message signatures from Turq Wallet.

---

## 2. Explore / dApps Directory Schema

The directory is served by `GET /api/v1/dapps` (and exposed to agents via `turq_list_dapps`). Each entry distinguishes **in-app executable contracts** from **curated ecosystem protocols** (linking to documentation, explorer contracts, and ABI descriptors):

| Category | Featured Ecosystem Protocols | Live Testnet In-Wallet Actions |
| :--- | :--- | :--- |
| **Vaults & Attestations** | **Turq Pulse** (`TurqPulse`), **Native XLM SAC** (`CDLZ...`) | `deposit`, `withdraw`, `attest`, `transfer`, `approve` |
| **DeFi (AMMs & Lending)** | Soroswap, Blend Protocol, Aquarius, DeFindex, Phoenix | Contract Inspector / Custom Invocation + Ecosystem Links |
| **Payments & Escrow** | Trustless Work, Circle USDC SAC (`CBIE...`), Stellar Ramps | USDC SAC `transfer`, `approve`, Custom Escrow Invocation |
| **Oracles** | Reflector Network (`SEP-40`), RedStone, Chainlink Data Feeds, Pyth Pro | Read-only price feed simulation (`lastprice` / `latest_round`) |
| **RWA & Stablecoins** | Circle USDC/EURC, Franklin Templeton, Ondo, WisdomTree | Asset SAC inspection & compliance flag check |
| **AI & Agentic Rails** | Stellar **x402** & **MPP** (Charge / Session), Turq MCP | Scoped agent pairing & x402 / SAC payment inspection |

### Directory Entry Schema

```json
{
  "id": "turq-pulse",
  "name": "Turq Pulse",
  "category": "defi",
  "tagline": "Post-quantum XLM savings vault & on-chain attestation registry",
  "network": "stellar:testnet",
  "contract_id": "C...",
  "live_on_testnet": true,
  "verified": true,
  "explorer_url": "https://stellar.expert/explorer/testnet/contract/C...",
  "methods": [
    {
      "name": "deposit",
      "description": "Deposit XLM into the TurqPulse vault using ML-DSA-65 authorization",
      "args": [
        { "name": "user", "type": "address", "autofill": "active_wallet" },
        { "name": "token", "type": "address", "default": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" },
        { "name": "amount", "type": "i128", "unit": "stroops" }
      ]
    },
    {
      "name": "attest",
      "description": "Publish a 32-byte digest and note attested by your ML-DSA-65 Smart Account",
      "args": [
        { "name": "author", "type": "address", "autofill": "active_wallet" },
        { "name": "digest", "type": "bytesN32" },
        { "name": "note", "type": "string" }
      ]
    }
  ]
}
```

---

## 3. Generic Soroban Contract Invoker

From **Explore → Custom Contract Call**, a user or developer can paste any Testnet `C...` contract ID:

1. **ABI / Spec Introspection (`SEP-0048`):** Uses `@stellar/stellar-sdk` `contract.Client` / contract WASM `contractspecv0` metadata to inspect exported functions, parameter names, and `ScVal` types dynamically.
2. **Typed Argument Builder:** Maps inputs cleanly to `Address` (`G...` or `C...`), `i128` / `u128` / `u64` / `u32`, `Symbol`, `String`, `BytesN<32>`, and `Vec`/`Map` values without hand-encoding XDR.
3. **Recording Mode Simulation Preview:** Displays predicted return values, emitted diagnostic events, sub-contract auth invocations (e.g., an inner `XLM.transfer` inside `TurqPulse.deposit`), and estimated fee before the user signs.
4. **ML-DSA-65 Approval Modal & Enforcing Submission:** Signs all `SorobanAuthorizationEntry` items matching the user's `C...` address with `ctx = b"turq:soroban-auth:v1"`, runs Enforcing Mode simulation, sponsors via `turq-server`, and displays the Stellar Lab transaction link.

---

## 4. `Turq Connect` & Browser Extension (`window.turq`)

External web dApps can request connections and signatures from Turq Wallet either through the injected `window.turq` provider in the **Turq Wallet browser extension** (Chrome, Brave, Edge, Opera, and Firefox) or directly against `https://app.turqwallet.xyz` using **Popup `postMessage`** or **URL Deep-Link Redirects**.

### 4.1 Supported Methods

| Method | Request Payload | Response Payload |
| :--- | :--- | :--- |
| `turq:connect` | `{ origin, appName, network: "stellar:testnet" }` | `{ cAddress, publicKeyHex, network }` |
| `turq:sign_auth_entry` | `{ origin, preimageXdr, networkPassphrase, summary? }` | `{ cAddress, payloadHex, signatureHex }` |
| `turq:sign_transaction` | `{ origin, unsignedXdr, networkPassphrase }` | `{ cAddress, signedXdr, minResourceFeeStroops }` |
| `turq:sign_message` | `{ origin, message }` | `{ signatureHex, digestHex, timestamp, cAddress, publicKeyHex, context, domain, message }` |

### 4.2 Deep-Link Flow (`/connect` and `/sign`)

An external dApp encodes a JSON request object into URL-safe Base64 (`?request=<base64url>&callback=<https://dapp.example/callback>`) and opens:

```text
http://localhost:3000/sign?request=eyJ...&callback=https%3A%2F%2Fdapp.example%2Fcb
```

1. Turq Wallet decodes the request, displays the requesting `callback` origin verbatim, simulates any XDR payload in Recording Mode to extract exact balance changes and contract targets, and presents the **ML-DSA-65 Approval Modal**.
2. Upon approval, Turq redirects back to `callback` with `#turq_result=<base64url>` (fragment-encoded so signatures never hit server access logs) or displays a one-click copyable signed payload when no `callback` is provided.

### 4.3 Popup `window.postMessage` Handshake

```typescript
// Minimal external dApp integration snippet (TypeScript)
export async function requestTurqConnection(walletUrl = "http://localhost:3000") {
  const popup = window.open(`${walletUrl}/connect?origin=${encodeURIComponent(window.location.origin)}`, "turq-connect", "width=460,height=720");
  if (!popup) throw new Error("Popup blocked");

  return new Promise<{ cAddress: string }>((resolve, reject) => {
    const id = crypto.randomUUID();

    function onMessage(event: MessageEvent) {
      if (event.origin !== new URL(walletUrl).origin) return; // Strict origin check
      if (event.data?.id !== id) return;
      window.removeEventListener("message", onMessage);
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.result);
    }

    window.addEventListener("message", onMessage);
    popup.postMessage({ jsonrpc: "2.0", id, method: "turq:connect", params: { appName: document.title } }, walletUrl);
  });
}
```

### Connector Security Rules

- Turq Wallet **rejects** `<iframe>` embedding (`X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`) to prevent clickjacking.
- Turq Wallet binds every `postMessage` session to `event.origin` (never using wildcard `"*"` target origins) and displays the verified origin prominently above the **Approve & Sign (ML-DSA)** button.
- `callback` URLs must use `https:` (or `http://localhost` / `http://127.0.0.1` for local development) and never `javascript:` or `data:` schemes.
- Deep-link requests pass `?request=<base64url(JSON)>&callback=<https_url>` to `/connect` or `/sign`.
