//! Classic `G...` Stellar account quantum exposure and migration audit types.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::constants::STROOPS_PER_UNIT;
use crate::stroops::StroopAmount;

/// Quantum exposure tier assigned to a classic `G...` account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExposureTier {
    /// Master key active and outbound Ed25519 signatures observed on Horizon, or active Ed25519 signers exist.
    ExposedActiveEd25519,
    /// Multiple Ed25519 signers configured with threshold exceeding master weight.
    ExposedMultisigEd25519,
    /// Funded account with zero outbound txs, though its `G...` StrKey already exposes the 32-byte Ed25519 key.
    DormantStrkeyPublic,
    /// Master weight is zero and no Ed25519 signer subset meets any threshold.
    LockedIssuerOrContractManaged,
    /// Account does not exist on the Stellar ledger.
    Unfunded,
}

/// Classic account signature thresholds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ThresholdsSummary {
    /// Low operation threshold.
    pub low: u32,
    /// Medium operation threshold.
    pub med: u32,
    /// High operation threshold.
    pub high: u32,
}

/// Issuer compliance flags for a classic Stellar credit asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
pub struct AssetFlags {
    /// Trustlines require explicit issuer authorization.
    pub auth_required: bool,
    /// Issuer can freeze balances.
    pub auth_revocable: bool,
    /// Issuer can claw back held balances.
    pub auth_clawback_enabled: bool,
    /// Issuer flags are permanently locked.
    pub auth_immutable: bool,
}

/// Structured blocker code paired with a plain-language explanation for wallet clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BlockingReasonDetail {
    /// Machine-readable blocker code (e.g. `"TRUSTLINE_FROZEN"`).
    pub code: String,
    /// Plain-language explanation of the restriction for end users.
    pub message: String,
}

/// Per-asset balance and migration readiness summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AssetAuditEntry {
    /// Asset code (e.g. `"USDC"`).
    pub code: String,
    /// Classic `G...` issuer address.
    pub issuer: String,
    /// Deterministic Stellar Asset Contract (`C...`) address.
    pub sac_address: String,
    /// Whether the SAC is already deployed on the target network.
    pub sac_deployed: bool,
    /// Held balance in stroops.
    pub balance_stroops: StroopAmount,
    /// Balance available to migrate after liabilities in stroops.
    pub migratable_stroops: StroopAmount,
    /// Issuer compliance flags.
    pub flags: AssetFlags,
    /// Whether the account's trustline is currently authorized.
    pub trustline_authorized: bool,
    /// Machine-readable blockers preventing immediate full migration.
    pub blocking_reasons: Vec<String>,
    /// Plain-language descriptions paired with each machine-readable blocker code.
    #[serde(default)]
    pub blocking_reason_details: Vec<BlockingReasonDetail>,
}

/// Complete quantum exposure and migration report for a classic `G...` account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassicAuditReport {
    /// Audited `G...` StrKey address.
    pub g_address: String,
    /// CAIP-2 network identifier (`"stellar:testnet"`).
    pub network: String,
    /// Computed quantum exposure tier.
    pub exposure_tier: ExposureTier,
    /// Whether held funds are currently protected by classical Ed25519 keys.
    pub quantum_vulnerable: bool,
    /// Master Ed25519 key weight (`0..=255`).
    pub master_key_weight: u32,
    /// Account operation thresholds.
    pub thresholds: ThresholdsSummary,
    /// Count of Ed25519 signers on the account.
    pub ed25519_signers_count: u32,
    /// Number of sampled recent outbound transactions observed on Horizon.
    pub outbound_tx_count_sampled: u32,
    /// Total XLM balance in stroops.
    pub xlm_balance_stroops: StroopAmount,
    /// Minimum XLM base reserve required to keep the account open in stroops.
    pub xlm_reserve_stroops: StroopAmount,
    /// XLM available to migrate above base reserves in stroops.
    pub xlm_migratable_stroops: StroopAmount,
    /// Non-native credit assets held by the account.
    pub assets: Vec<AssetAuditEntry>,
    /// Recommended next step for migration.
    pub recommended_action: String,
    /// Plain-language summary of the recommended next step for wallet users.
    #[serde(default)]
    pub recommended_action_plain: String,
}

/// Classifies the quantum exposure tier for a classic Stellar account.
#[must_use]
pub fn classify_exposure_tier(
    exists_on_ledger: bool,
    master_key_weight: u32,
    ed25519_signers_count: u32,
    max_possible_ed25519_weight: u32,
    thresholds: ThresholdsSummary,
    outbound_tx_count_sampled: u32,
) -> ExposureTier {
    if !exists_on_ledger {
        return ExposureTier::Unfunded;
    }

    let min_nonzero_threshold = [thresholds.low, thresholds.med, thresholds.high]
        .into_iter()
        .filter(|&t| t > 0)
        .min()
        .unwrap_or(0);

    let spendable_by_ed25519 = max_possible_ed25519_weight > 0
        && (min_nonzero_threshold == 0 || max_possible_ed25519_weight >= min_nonzero_threshold);

    if !spendable_by_ed25519 {
        return ExposureTier::LockedIssuerOrContractManaged;
    }

    if ed25519_signers_count > 1 && thresholds.med > master_key_weight {
        return ExposureTier::ExposedMultisigEd25519;
    }

    if outbound_tx_count_sampled > 0 || (ed25519_signers_count > 0 && master_key_weight == 0) {
        return ExposureTier::ExposedActiveEd25519;
    }

    ExposureTier::DormantStrkeyPublic
}

/// Computes Stellar classic XLM base reserve floor in stroops:
/// `(2 + subentry_count + num_sponsoring - num_sponsored).max(0) * 5_000_000`.
#[must_use]
pub fn compute_xlm_reserve_stroops(
    subentry_count: u32,
    num_sponsoring: u32,
    num_sponsored: u32,
) -> StroopAmount {
    let entries = 2_i128 + i128::from(subentry_count) + i128::from(num_sponsoring)
        - i128::from(num_sponsored);
    let clamped = entries.max(0);
    StroopAmount(clamped.saturating_mul(STROOPS_PER_UNIT / 2))
}
