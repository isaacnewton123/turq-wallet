# Classic Account Quantum Audit & Migration Guide

> **Related Docs:** [Architecture](./architecture.md) · [Cryptography](./cryptography.md) · [MCP Protocol](./mcp-protocol.md) · [UX & Design System](./ux-and-design-system.md)

---

## 1. Why Classic `G...` Accounts Need Auditing

Under Stellar's **SEP-0023** StrKey specification, a classic Stellar `G...` account address directly encodes the **raw 32-byte Ed25519 master public key** (with a `6 << 3` version byte and CRC16-XMODEM checksum). Unlike hash-based addresses on some chains, every `G...` address already reveals its underlying elliptic-curve public key before a single transaction is ever sent.

On top of key exposure, classic accounts often hold **regulated or issuer-controlled assets** carrying compliance flags, open SDEX order-book liabilities, or liquidity pool positions that directly affect whether and how funds can be migrated into a post-quantum **Turq `C...` Smart Account**.

Turq's **Quantum Audit** (`GET /api/v1/audit/{g_address}` and MCP tool `turq_audit_classic_account`) automates both cryptographic exposure analysis and asset-migration readiness checks.

---

## 2. Multi-Source Audit Algorithm

Given any valid StrKey `G...` address:

1. **StrKey Validation:** Decode `G...` via SEP-0023 (`version = AccountId`) to verify checksum integrity and extract the 32-byte raw master key.
2. **Horizon Account Lookup (`GET /accounts/{g_address}`):**
   - If `404 Not Found`: classify as `UNFUNDED` (still note that the `G...` StrKey embeds an Ed25519 public key).
   - Inspect `signers[]` (master key weight, additional Ed25519 / `sha256Hash` / `preAuthTx` / `ed25519SignedPayload` signers) and `thresholds` (`low_threshold`, `med_threshold`, `high_threshold`).
   - Inspect `balances[]` (`native` XLM, issued credit assets, `liquidity_pool_shares`), `subentry_count`, `num_sponsoring`, `num_sponsored`, and `selling_liabilities`.
3. **Horizon Outbound Transaction History (`GET /accounts/{g_address}/transactions?limit=10&order=desc`):**
   - Detect whether outbound Ed25519 signatures have been broadcast on-ledger (`source_account == g_address` and `successful == true`).
4. **Asset Flag & Issuer Inspection (`GET /accounts/{issuer}`):**
   - Query each non-native asset issuer account via `/accounts/{issuer}` (with in-memory TTL caching) and check issuer flags:
     - `auth_required` (`AUTH_REQUIRED`)
     - `auth_revocable` (`AUTH_REVOCABLE`)
     - `auth_clawback_enabled` (`AUTH_CLAWBACK_ENABLED`)
     - `auth_immutable` (`AUTH_IMMUTABLE`)
   - Check trustline `is_authorized` (and `is_clawback_enabled` on the balance entry).
5. **SAC Derivation (`Asset.contractId(networkPassphrase)`):**
   - Compute the deterministic Stellar Asset Contract (`C...`) ID for every held asset and query Soroban RPC `getLedgerEntries` to check whether the asset's SAC is already deployed on Testnet.

---

## 3. Exposure Tiers & Risk Scorecard

### Key Exposure Classifications

| Tier                                    | Condition                                                                                                | Severity          | Meaning                                                                                                                                                    |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------- | :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`EXPOSED_ACTIVE_ED25519`**            | Master weight > 0 and outbound signed txs observed on Horizon, or active Ed25519 secondary signers exist | **Critical**      | Both the raw Ed25519 public key and historical EC/Ed25519 signatures are permanently public on-ledger; vulnerable to future Shor's-algorithm key recovery. |
| **`EXPOSED_MULTISIG_ED25519`**          | Multiple Ed25519 signers with `threshold > master_weight`                                                | **High**          | Multiple Ed25519 keys are exposed in ledger state; any subset meeting the threshold compromises the account under quantum attack.                          |
| **`DORMANT_STRKEY_PUBLIC`**             | Funded `G...` account with zero outbound txs, master weight > 0                                          | **MODERATE**      | Even without outbound signatures, Stellar `G...` addresses encode the raw 32-byte Ed25519 public key directly (unlike hash-based P2PKH).                   |
| **`LOCKED_ISSUER_OR_CONTRACT_MANAGED`** | `master_weight == 0` and no Ed25519 signer combinations can meet `low`/`med`/`high` thresholds           | **Info / Locked** | Account keys are disabled (e.g., locked asset issuer). Not spendable via Ed25519.                                                                          |
| **`UNFUNDED`**                          | Account does not exist on ledger                                                                         | **Low**           | No balances at risk; avoid funding for long-term quantum-safe custody. Use a Turq `C...` Smart Account instead.                                            |

### Asset & Migration Readiness Flags

| Flag                     | Cause                                                             | Migration Impact                                                                                                        |
| :----------------------- | :---------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `CLAWBACK_ENABLED`       | Issuer holds `AUTH_CLAWBACK_ENABLED`                              | Issuer can claw back funds even after transfer to a `C...` contract account. Surfaced explicitly to the user.           |
| `AUTH_REQUIRED`          | Issuer holds `AUTH_REQUIRED`                                      | Regulated asset; destination `C...` contract balance may require issuer/SEP-0008 authorization before receiving tokens. |
| `AUTH_REVOCABLE`         | Issuer holds `AUTH_REVOCABLE`                                     | Issuer can freeze balances (`set_authorized(false)`).                                                                   |
| `TRUSTLINE_FROZEN`       | Holder's trustline has `is_authorized == false`                   | Asset cannot be transferred until the issuer re-authorizes the trustline.                                               |
| `LIABILITIES_LOCKED`     | `selling_liabilities > 0`                                         | Open SDEX sell offers lock part of the balance. Cancel offers before migrating full balance.                            |
| `SAC_NOT_DEPLOYED`       | `sac_deployed == false` on Soroban RPC `getLedgerEntries`         | The asset's Stellar Asset Contract is not yet deployed on-ledger; deploy the SAC before executing a SAC transfer.       |
| `XLM_BASE_RESERVE_FLOOR` | `(2 + subentry_count + num_sponsoring - num_sponsored) * 0.5 XLM` | Minimum XLM required to keep the `G...` account open unless merging (`AccountMerge`) after clearing subentries.         |

---

## 4. Audit Report JSON Shape

```json
{
  "g_address": "G...",
  "network": "stellar:testnet",
  "exposure_tier": "EXPOSED_ACTIVE_ED25519",
  "quantum_vulnerable": true,
  "master_key_weight": 1,
  "thresholds": { "low": 0, "med": 0, "high": 0 },
  "ed25519_signers_count": 1,
  "outbound_tx_count_sampled": 5,
  "xlm_balance_stroops": "985000000",
  "xlm_reserve_stroops": "15000000",
  "xlm_migratable_stroops": "970000000",
  "assets": [
    {
      "code": "USDC",
      "issuer": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      "sac_address": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      "sac_deployed": true,
      "balance_stroops": "250000000",
      "migratable_stroops": "250000000",
      "flags": {
        "auth_required": false,
        "auth_revocable": false,
        "auth_clawback_enabled": false,
        "auth_immutable": false
      },
      "trustline_authorized": true,
      "blocking_reasons": [],
      "blocking_reason_details": []
    }
  ],
  "recommended_action": "Migrate 97.0000000 XLM and 25.0000000 USDC via SAC transfer to your Turq ML-DSA-65 Smart Account (C...).",
  "recommended_action_plain": "This account's signing key is already visible from past Stellar transactions. Move 97 XLM and any eligible tokens to your Turq wallet for stronger protection."
}
```

---

## 5. Guided Migration Flow (`G...` → Turq `C...`)

`TurqAccount` (`C...`) holds balances natively inside Stellar Asset Contracts (SACs) without requiring classic trustlines. Migration runs inside **Turq Wallet → Upgrade (Safety Check & Upgrade)**:

1. **Step 1: Inspect & Clear Blockers:** Display the audit report, highlight any `CLAWBACK_ENABLED` / `AUTH_REQUIRED` warnings, and verify `xlm_migratable_stroops > 0` (leaving at least the base reserve `xlm_reserve_stroops` on the `G...` account unless the user performs a full cleanup).
2. **Step 2: Build Unsigned Transfer XDR:** Construct an unsigned Stellar transaction from the source `G...` account invoking `sac.transfer(from: G..., to: C..., amount)` (for XLM, `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`).
   - **Important Custody Rule:** Turq Wallet **never** asks users to paste a classic `S...` secret key into `turq-server`. Copy the unsigned XDR and sign it in Stellar Lab Transaction Import (or another external wallet), or expand the local `stellar contract invoke` CLI command and run it on your machine.
3. **Step 3: Verify Post-Quantum Custody:** Once the migration transaction settles, refresh your `C...` Smart Account balance and inspect it on StellarExpert Testnet. Migrated funds sit under `TurqAccount::__check_auth` (`ML-DSA-65`).
