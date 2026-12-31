# Post-Quantum Cryptography & Key Custody Specification

> **Related Docs:** [Architecture](./architecture.md) · [Smart Contracts](./smart-contracts.md) · [Security & Testing](./security-and-testing.md)

---

## 1. Cryptographic Rationale

Classical Stellar accounts use **Ed25519** (Curve25519), and many passkey smart wallets use **secp256r1** (NIST P-256). Both rely on the hardness of the Elliptic Curve Discrete Logarithm Problem (ECDLP), which Shor's algorithm solves in polynomial time on a sufficiently large fault-tolerant quantum computer.

Stellar Protocol 30 ("Bell") enacted [CAP-0087](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md) and added native host functions inside Soroban for ML-DSA (Module-Lattice-Based Digital Signature Algorithm, standardized in [NIST FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf)). Turq uses ML-DSA-65 by default.

### Why ML-DSA-65

| Parameter Set   | NIST Security Category    | Public Key Size | Secret Key (Expanded) | Signature Size  | Turq Role                                      |
| :-------------- | :------------------------ | :-------------- | :-------------------- | :-------------- | :--------------------------------------------- |
| `ML-DSA-44`     | Category 2 (~AES-128)     | 1,312 bytes     | 2,560 bytes           | 2,420 bytes     | Not used by default                            |
| **`ML-DSA-65`** | **Category 3 (~AES-192)** | **1,952 bytes** | **4,032 bytes**       | **3,309 bytes** | **Default Turq Smart Account signer**          |
| `ML-DSA-87`     | Category 5 (~AES-256)     | 2,592 bytes     | 4,896 bytes           | 4,627 bytes     | Future upgrade path via `TurqAccount::upgrade` |

ML-DSA-65 provides NIST Category 3 quantum security with a ~5.3 KB single-signer auth footprint and ~2.74M CPU instructions inside the `CAP-0087` `verify_sig_ml_dsa_65` host function (invoked in Rust via `soroban-sdk` 30's `env.crypto().ml_dsa_65_verify`).

---

## 2. Deterministic Key Derivation Pipeline

Turq derives an ML-DSA-65 keypair and deterministic `C...` Smart Account address from a 24-word BIP-39 English mnemonic, so restoring those 24 words reproduces the same wallet on any browser or device:

```text
  256-bit CSPRNG Entropy (browser crypto.getRandomValues)
           │
           ▼  BIP-39 (English wordlist, 8-bit checksum)
  24-Word Mnemonic Phrase (UTF-8 NFKD)
           │
           ▼  PBKDF2-HMAC-SHA512 (2,048 rounds, salt = "mnemonic", empty passphrase)
  64-byte Master Seed S_bip39
           │
           ▼  HKDF-SHA256
              • salt = b"turq-wallet-stellar-mldsa65-v1"
              • info = b"m/turq/65'/148'/0'"
  32-byte ML-DSA Seed ξ (xi)
           │
           ▼  FIPS 204 KeyGen_internal(ξ) (RustCrypto ml-dsa::SigningKey::<MlDsa65>::from_seed)
  ┌────────┴───────────────────────────────────────┐
  ▼                                                ▼
  ML-DSA-65 Signing Key (4,032 B, zeroized)        ML-DSA-65 Public Key pk (1,952 B)
                                                   │
                                                   ▼  SHA-256("turq:account:v1" || pk)
                                                   32-byte Factory Deploy Salt
                                                   │
                                                   ▼  Stellar StrKey Contract Address
                                                   Deterministic C... Smart Account
```

### Normative Constants

- **Entropy Length:** Exactly `32 bytes` (`256 bits`) yielding `24 words`. (12-word / 128-bit phrases are rejected to preserve post-quantum preimage resistance against Grover's algorithm).
- **HKDF Salt:** `"turq-wallet-stellar-mldsa65-v1"` (`30` ASCII bytes).
- **HKDF Info Path:** `"m/turq/65'/148'/0'"` (`18` ASCII bytes, encoding algorithm `65'`, Stellar SLIP-0044 coin type `148'`, and account index `0'`).
- **Deterministic Salt:** `SHA-256(b"turq:account:v1" || pk_1952)` passed to `TurqFactory` (`env.deployer().with_current_contract(salt)`).

---

## 3. Signing Payloads & FIPS 204 Context Separation

NIST FIPS 204 Pure ML-DSA accepts a domain-separation **context string** `ctx` (`0..=255` bytes). As documented in Stellar's CAP-0087 specification, the VM host function `verify_sig_ml_dsa_65` (exposed in `soroban-sdk` 30 as `env.crypto().ml_dsa_65_verify(public_key, message, signature, context)`) enforces an exact byte-for-byte match between signer `ctx` and verifier `ctx`.

Turq defines **three separate contexts** so a signature from one protocol cannot replay in another:

### 3.1 On-Chain Soroban Authorization (`CONTEXT_ONCHAIN_AUTH`)

- **Context String:** `b"turq:soroban-auth:v1"` (`20` bytes)
- **Signed Message (`32 bytes`):** The host-computed `signature_payload: Hash<32>`, which is `SHA-256` of the XDR `HashIdPreimage` (`ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS` / V2 credentials) binding:
  1. `network_id` (`SHA-256("Test SDF Network ; September 2015")`)
  2. `nonce` (host-enforced replay protection)
  3. `signature_expiration_ledger` (short-lived window, default `latestLedger + 60` ledgers ≈ 5 minutes)
  4. `invocation` (exact `SorobanAuthorizedInvocation` call tree and arguments)
- **Signing Mode:** Deterministic FIPS 204 signing (`SigningKey::sign_deterministic(&signature_payload, b"turq:soroban-auth:v1")`) over the raw 32-byte digest (pure ML-DSA, not HashML-DSA).

### 3.2 Off-Chain Message Signing (`CONTEXT_OFFCHAIN_MSG`)

- **Context String:** `b"turq:message:v1"` (`15` bytes)
- **Preimage Construction:**

```text
msg_digest = SHA-256(
    b"Turq Signed Message:\n"
    || (domain.len() as u16).to_be_bytes()
    || domain.as_bytes()          -- e.g. "app.turqwallet.xyz" or "pulse.turqwallet.xyz"
    || c_address.as_bytes()       -- 56-byte C... StrKey
    || timestamp_unix_secs.to_be_bytes()  -- 8-byte u64 big-endian
    || (payload.len() as u32).to_be_bytes()
    || payload_bytes
)
```

- **Reserved Domain Guard:** `sign_offchain_message` rejects `"turq-admin:v1"` and any `"turq-admin:"` prefix (trimmed, case-insensitive) with `CryptoError::InvalidProof`, preventing off-chain dApp or personal message signing from crafting admin-domain payloads.
- **Use Cases:** User-initiated message signing in Turq Wallet and `Turq Connect` external dApp authentication challenges.
- **Verification:** Verifiable offline by any client using `turq-crypto` or `@noble/post-quantum` (`ml_dsa65.verify(pk, msg_digest, sig, { context: utf8("turq:message:v1") })`).

### 3.3 Administrative Proofs (`CONTEXT_ADMIN_PROOF`)

#### Browser-to-Server Administrative Proofs (Replay-Protected)

- **Context String:** `b"turq:admin-proof:v1"` (`19` bytes)
- **Domain Label:** `ADMIN_PROOF_DOMAIN = "turq-admin:v1"`

Privileged API calls to `turq-server` (`POST/GET/DELETE /api/v1/tokens*`, `GET /api/v1/approvals/{c_address}`, `GET /api/v1/approvals/{c_address}/stream`, `GET /api/v1/approvals/item/{approval_id}`, `POST /api/v1/approvals/{id}/reject`, `POST /api/v1/wallets/{c_address}/freeze`, `POST /api/v1/pairing/{pairing_id}/approve`, `POST /api/v1/pairing/{pairing_id}/reject`, and `POST /api/v1/tx/sponsor` for footprint-only `ExtendFootprintTtl` / `RestoreFootprint` operations) compute the same `Turq Signed Message` digest with `domain = "turq-admin:v1"` and sign it under `CONTEXT_ADMIN_PROOF` (`b"turq:admin-proof:v1"`), binding the exact HTTP request and a single-use nonce:

```text
admin_payload =
    UPPERCASE(http_method)            -- e.g. "POST", "GET", "DELETE"
    || "\n"
    || canonical_path_and_query       -- e.g. "/api/v1/tokens"
    || "\n"
    || hex_lower(SHA-256(raw_body))   -- 64-char hex (SHA-256("") for empty body)
    || "\n"
    || nonce                          -- 128-bit random single-use nonce (UUIDv4 / 32-hex)
```

Requests carry `X-Turq-Address`, `X-Turq-Timestamp`, `X-Turq-Nonce`, and `X-Turq-Signature` headers. `turq-server`:

1. Validates header formats, enforces `|server_now - timestamp| <= 60` seconds, checks `X-Turq-Nonce` length/ASCII bounds (`8..=128`), and decodes the 3,309-byte ML-DSA-65 signature (prior to querying RPC to prevent unauthenticated RPC amplification),
2. Resolves the wallet's live on-chain `OwnerPk` via `resolve_active_wallet_pk` and atomically syncs any rotated key into SQLite (`wallets.ml_dsa_pk_hex`),
3. Recomputes `SHA-256(raw_body)` and reconstructs `admin_payload` from the live HTTP method, canonical path/query, body hash, and `X-Turq-Nonce`,
4. Verifies the 3,309-byte ML-DSA-65 signature under `CONTEXT_ADMIN_PROOF` (`b"turq:admin-proof:v1"`) against the live on-chain `OwnerPk`, and
5. Only after signature verification passes, atomically inserts `(c_address, nonce, expires_at)` into SQLite `admin_nonces` (`db.consume_admin_nonce`), rejecting any duplicate `(c_address, nonce)` within the 60s window (`401 Unauthorized` / `ADMIN_PROOF_REPLAYED`).

---

## 4. Browser Key Custody & Memory Hygiene (`turq-crypto` WASM)

### Encrypted IndexedDB Vault

When the user creates or imports a wallet and sets a local unlock passphrase:

1. A fresh `16-byte` random salt and `12-byte` AES-GCM nonce are sampled from `crypto.getRandomValues`.
2. **Argon2id** (`m = 65536 KiB`, `t = 3`, `p = 1`, output `32 bytes`) derives the vault encryption key `KEK` (validated on encrypt/decrypt within `8 MiB..=256 MiB`, `t = 1..=16`, `p = 1..=4` to prevent browser WASM OOM/freeze DoS from tampered vault metadata).
3. **AES-256-GCM** encrypts the 24-word mnemonic (and cached `ml_dsa_pk_hex` / `c_address` metadata as AAD) into IndexedDB.
4. `KEK`, plaintext mnemonic bytes, `S_bip39`, `ξ`, and the 4,032-byte `SigningKey` are wrapped in `zeroize::Zeroizing` / `ZeroizeOnDrop` structs. While a wallet session is unlocked, `WasmUnlockedSigner` (`crates/turq-crypto/src/wasm.rs`) caches the expanded `TurqKeypair` inside WASM linear memory in the Web Worker (`packages/wallet-core/src/crypto/crypto.worker.ts`) so repeated signing calls avoid re-running Argon2id and key expansion; calling `lock()` (explicit lock) or hitting the default 15-minute inactivity auto-lock timer immediately drops and zeroizes the cached keypair. In `apps/extension`, `apps/extension/entrypoints/background.ts` restricts `browser.storage.session` to `TRUSTED_CONTEXTS` and `apps/extension/lib/session-seal.ts` seals both the unlock passphrase and the 32-byte ML-DSA-65 seed (`ξ`) in a v3 AAD-bound AES-256-GCM envelope (`SEALED_SESSION_ENVELOPE_VERSION = 3`, AAD prefix `turq-session:v3|`, rejecting envelopes containing `keyB64`) using a non-extractable AES-256-GCM `CryptoKey` persisted in IndexedDB (`turq_session_seal_v1`, store `session_keys`, record `active`) via `createIndexedDbSessionKeyStore()`, which `clearSessionKey()` clears inside `clearSessionEnvelope()` on explicit lock, auto-lock alarm expiry (`onAlarm`), extension install (`onInstalled`), and browser startup (`onStartup`); when rehydrating an unlocked session across views, `HYDRATE_SESSION` in `packages/wallet-core/src/crypto/crypto.worker.ts` calls `WasmUnlockedSigner::from_seed()` (`crates/turq-crypto/src/wasm.rs`) to restore the unlocked signer directly from the sealed 32-byte seed without re-running Argon2id.

### WebAssembly Side-Channel Posture

Browser JavaScript/WASM JIT runtimes do not provide hardware-enforced constant-time execution guarantees due to dynamic compilation and shared CPU caches. Turq mitigates exposure by:

- Executing `crates/turq-crypto` inside a dedicated **Web Worker** (`packages/wallet-core/src/crypto/crypto.worker.ts`) isolated from third-party page scripts,
- Caching the expanded `TurqKeypair` inside `WasmUnlockedSigner` in WASM linear memory only while the session is unlocked, and immediately dropping and zeroizing it on explicit lock (`WasmUnlockedSigner::lock()`) or when the 15-minute inactivity auto-lock timer expires, and
- Enforcing a per-request 128-bit cryptographic nonce CSP (`script-src 'nonce-...' 'strict-dynamic' 'wasm-unsafe-eval' 'report-sample'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, `form-action 'self'`, `worker-src 'self'`, `report-to csp-endpoint`), report-only Trusted Types (`require-trusted-types-for 'script'`) reporting to `/api/csp-report` via `Reporting-Endpoints` (where `apps/web/src/app/api/csp-report/route.ts` enforces a 16 KiB body cap via `MAX_CSP_REPORT_BYTES` and a 20-report batch cap via `MAX_REPORTS_PER_BATCH`, strips URL queries and hashes, redacts `Bearer` tokens, `turq_tok_` tokens, and Stellar `G...`/`C...` addresses, and logs structured `csp_violation_report` JSON via `console.warn`), and route-conditional `Cross-Origin-Opener-Policy: same-origin-allow-popups` (omitted on `/connect` and `/sign` popup-opener routes) in `apps/web/src/proxy.ts` (alongside `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff`, with `apps/web/next.config.ts` setting only static non-CSP headers and `crates/turq-server/src/routes.rs` setting `Content-Security-Policy: frame-ancestors 'none'`); `apps/web/src/app/layout.tsx` passes `x-nonce` to the inline theme script, and `packages/wallet-core/src/qr.ts` renders declarative SVG QR matrices (`generateQrMatrix`).

---

## 5. Cryptographic Honesty: Protocol 30 Stage 1 vs. Stage 2

Stellar's Quantum Preparedness Plan rolls out in three stages:

1. **Stage 1 (Live in Protocol 30 / CAP-0087):** Smart contract accounts (`C...`) verify `ML-DSA-44/65/87` natively inside `__check_auth`.
2. **Stage 2 (Planned):** Classic `G...` accounts gain native post-quantum signers without changing addresses.
3. **Stage 3 (Future):** Deprecation of Ed25519 transaction authorization network-wide.

**What this means for Turq today:**

- **Post-Quantum Protected:** All custody of XLM, USDC, and Soroban assets inside a user's Turq `C...` Smart Account, all dApp authorizations, and all signer-rotation / freeze policies are **ML-DSA-65 protected**.
- **Classical Layer:** Because Soroban `C...` contracts cannot act as the outer transaction `source_account` or pay XLM gas directly on Stellar Protocol 30, `turq-server`'s fee-payer relayer uses a classic `G...` account signed with **Ed25519** to wrap and sponsor transactions. Compromising the relayer's Ed25519 key **cannot** forge a `TurqAccount::__check_auth` call or drain user funds.
