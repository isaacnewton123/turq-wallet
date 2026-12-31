//! Agent token scopes, policy guardrails, risk flags, and approval state machine.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::constants::{validate_c_address, validate_recipient_address};
use crate::stroops::StroopAmount;

/// Fine-grained permission scopes assigned to a `turq_tok_...` agent bearer token.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
pub enum TokenScope {
    /// Read Smart Account address, deployment state, and balances.
    #[serde(rename = "read:balances")]
    ReadBalances,
    /// Read token scopes, spending caps, and allowlists.
    #[serde(rename = "read:policy")]
    ReadPolicy,
    /// Audit classic `G...` accounts for quantum exposure and asset flags.
    #[serde(rename = "read:audit")]
    ReadAudit,
    /// List curated Stellar ecosystem and Testnet Soroban dApps.
    #[serde(rename = "read:dapps")]
    ReadDapps,
    /// Poll approval statuses and inspect recent wallet activity.
    #[serde(rename = "read:activity")]
    ReadActivity,
    /// Propose XLM or SEP-41 SAC transfers into the human approval queue.
    #[serde(rename = "propose:transfer")]
    ProposeTransfer,
    /// Propose Soroban smart contract invocations into the human approval queue.
    #[serde(rename = "propose:contract_call")]
    ProposeContractCall,
}

/// Kind of state-changing action queued for human ML-DSA-65 approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalKind {
    /// SEP-41 XLM or token transfer.
    Transfer,
    /// Generic Soroban smart contract call.
    ContractCall,
}

/// Lifecycle state of a queued agent approval request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ApprovalStatus {
    /// Queued and awaiting browser ML-DSA-65 signature.
    PendingApproval,
    /// Owner signature verified and relayer submission is currently in flight.
    Submitting,
    /// Signed by owner and confirmed on Stellar Testnet.
    ApprovedSettled,
    /// Explicitly rejected by the wallet owner.
    Rejected,
    /// Expired before the owner signed.
    Expired,
    /// Owner signed, but simulation or ledger submission failed.
    FailedOnchain,
    /// Cancelled automatically when Emergency Freeze or token revocation occurred.
    CancelledByFreeze,
}

impl ApprovalStatus {
    /// Returns the SCREAMING_SNAKE_CASE wire name for this status.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PendingApproval => "PENDING_APPROVAL",
            Self::Submitting => "SUBMITTING",
            Self::ApprovedSettled => "APPROVED_SETTLED",
            Self::Rejected => "REJECTED",
            Self::Expired => "EXPIRED",
            Self::FailedOnchain => "FAILED_ONCHAIN",
            Self::CancelledByFreeze => "CANCELLED_BY_FREEZE",
        }
    }

    /// Returns `true` if no further state transitions are permitted.
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        !matches!(self, Self::PendingApproval | Self::Submitting)
    }

    /// Validates whether `self -> next` is a permitted state machine transition.
    #[must_use]
    pub const fn can_transition_to(self, next: Self) -> bool {
        matches!(
            (self, next),
            (
                Self::PendingApproval,
                Self::Submitting
                    | Self::ApprovedSettled
                    | Self::Rejected
                    | Self::Expired
                    | Self::FailedOnchain
                    | Self::CancelledByFreeze
            ) | (
                Self::Submitting,
                Self::ApprovedSettled | Self::FailedOnchain | Self::PendingApproval
            )
        )
    }
}

impl std::fmt::Display for ApprovalStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Risk flags attached to queued proposals.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RiskFlag {
    /// Destination address has never received a settled transfer from this Smart Account.
    NewRecipient,
    /// Target contract ID is not in Turq's curated dApp directory.
    UnverifiedContract,
    /// Proposal value is `>= 50%` of `per_tx_limit_stroops`.
    LargeAmount,
    /// Rolling 24h usage (including this proposal) exceeds `80%` of `daily_limit_stroops`.
    HighDailyUtilization,
    /// Target SAC wraps a classic asset with `AUTH_REQUIRED`, `AUTH_REVOCABLE`, or `AUTH_CLAWBACK_ENABLED`.
    RegulatedAssetFlag,
}

/// Standard Turq MCP and policy error codes.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, thiserror::Error,
)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum McpErrorCode {
    /// Missing or invalid `turq_tok_...` bearer token.
    #[error("UNAUTHORIZED")]
    Unauthorized,
    /// Scoped agent token has been revoked by the owner.
    #[error("TOKEN_REVOKED")]
    TokenRevoked,
    /// Scoped agent token has passed its expiration timestamp.
    #[error("TOKEN_EXPIRED")]
    TokenExpired,
    /// Scoped agent token lacks the required permission scope.
    #[error("INSUFFICIENT_SCOPE")]
    InsufficientScope,
    /// Wallet Emergency Freeze is active.
    #[error("WALLET_FROZEN")]
    WalletFrozen,
    /// Proposal exceeds per-transaction or rolling 24h daily budget.
    #[error("POLICY_LIMIT_EXCEEDED")]
    PolicyLimitExceeded,
    /// Recipient is absent from a non-empty strict recipient allowlist.
    #[error("RECIPIENT_NOT_ALLOWLISTED")]
    RecipientNotAllowlisted,
    /// Target contract is absent from a non-empty strict contract allowlist.
    #[error("CONTRACT_NOT_ALLOWLISTED")]
    ContractNotAllowlisted,
    /// Soroban RPC Recording Mode simulation failed.
    #[error("SIMULATION_FAILED")]
    SimulationFailed,
    /// Requested approval or resource was not found.
    #[error("NOT_FOUND")]
    NotFound,
    /// Browser-to-server administrative proof nonce was already consumed.
    #[error("ADMIN_PROOF_REPLAYED")]
    AdminProofReplayed,
    /// Request failed structural or numeric input validation.
    #[error("INVALID_INPUT")]
    InvalidInput,
}

/// Configured guardrails for a scoped agent token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PolicyGuardrails {
    /// Whether the bound Smart Account currently has Emergency Freeze enabled.
    pub is_frozen: bool,
    /// Whether the token has been revoked.
    pub is_revoked: bool,
    /// Whether the token has passed its expiry timestamp.
    pub is_expired: bool,
    /// Granted scopes on the token.
    pub scopes: Vec<TokenScope>,
    /// Maximum stroops allowed per single proposal.
    pub per_tx_limit_stroops: StroopAmount,
    /// Maximum rolling 24h stroops allowed across settled and pending proposals.
    pub daily_limit_stroops: StroopAmount,
    /// Current rolling 24h settled + pending stroop total.
    pub daily_spent_or_pending_stroops: StroopAmount,
    /// Optional strict recipient allowlist (`G...` or `C...`); empty allows any valid address with risk flags.
    pub allowed_recipients: Vec<String>,
    /// Optional strict Soroban contract allowlist (`C...`); empty allows any valid contract with risk flags.
    pub allowed_contracts: Vec<String>,
}

/// Context needed to evaluate a `turq_propose_transfer` request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransferEvaluationInput {
    /// Destination `G...` or `C...` address.
    pub recipient: String,
    /// Proposed amount in stroops.
    pub amount_stroops: StroopAmount,
    /// Whether `recipient` has previously received a settled transfer from this wallet.
    pub is_known_recipient: bool,
    /// Whether the target SAC wraps a classic asset with `AUTH_REQUIRED`/`AUTH_REVOCABLE`/`AUTH_CLAWBACK_ENABLED`.
    pub is_regulated_asset: bool,
}

/// Context needed to evaluate a `turq_propose_contract_call` request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContractCallEvaluationInput {
    /// Target `C...` Soroban contract address.
    pub contract_id: String,
    /// Estimated value at risk in stroops (`0` for non-value calls such as `attest`).
    pub estimated_value_stroops: StroopAmount,
    /// Whether `contract_id` appears in Turq's curated verified dApp directory.
    pub is_verified_dapp: bool,
    /// Destination or spender addresses extracted from top-level or nested SEP-41 calls.
    pub recipients: Vec<String>,
    /// Whether any extracted SEP-41 recipient has not previously received a settled transfer.
    pub has_unknown_recipient: bool,
    /// Whether any invoked SEP-41 SAC wraps a classic asset with compliance flags.
    pub is_regulated_asset: bool,
}

fn check_common_gates(
    policy: &PolicyGuardrails,
    required_scope: TokenScope,
) -> Result<(), McpErrorCode> {
    if policy.is_revoked {
        return Err(McpErrorCode::TokenRevoked);
    }
    if policy.is_expired {
        return Err(McpErrorCode::TokenExpired);
    }
    if policy.is_frozen {
        return Err(McpErrorCode::WalletFrozen);
    }
    if !policy.scopes.contains(&required_scope) {
        return Err(McpErrorCode::InsufficientScope);
    }
    Ok(())
}

fn check_budget_and_risk_flags(
    policy: &PolicyGuardrails,
    amount: StroopAmount,
    flags: &mut Vec<RiskFlag>,
) -> Result<(), McpErrorCode> {
    if amount.as_i128() < 0
        || policy.per_tx_limit_stroops.as_i128() < 0
        || policy.daily_limit_stroops.as_i128() < 0
        || policy.daily_spent_or_pending_stroops.as_i128() < 0
    {
        return Err(McpErrorCode::InvalidInput);
    }

    if amount > policy.per_tx_limit_stroops {
        return Err(McpErrorCode::PolicyLimitExceeded);
    }

    let new_daily = policy
        .daily_spent_or_pending_stroops
        .checked_add(amount)
        .map_err(|_| McpErrorCode::PolicyLimitExceeded)?;
    if new_daily > policy.daily_limit_stroops {
        return Err(McpErrorCode::PolicyLimitExceeded);
    }

    // Integer comparison avoids float rounding:
    // amount >= 50% of per_tx_limit <=> amount * 2 >= per_tx_limit (when per_tx_limit > 0)
    if policy.per_tx_limit_stroops.as_i128() > 0 {
        let amt_u = amount.as_i128() as u128;
        let cap_u = policy.per_tx_limit_stroops.as_i128() as u128;
        if amt_u.saturating_mul(2) >= cap_u {
            flags.push(RiskFlag::LargeAmount);
        }
    }

    // new_daily > 80% of daily_limit <=> new_daily * 5 > daily_limit * 4
    if policy.daily_limit_stroops.as_i128() > 0 {
        let new_u = new_daily.as_i128() as u128;
        let daily_u = policy.daily_limit_stroops.as_i128() as u128;
        if new_u.saturating_mul(5) > daily_u.saturating_mul(4) {
            flags.push(RiskFlag::HighDailyUtilization);
        }
    }

    Ok(())
}

/// Validates a transfer proposal against policy guardrails and computes risk flags.
pub fn validate_transfer_policy(
    policy: &PolicyGuardrails,
    input: &TransferEvaluationInput,
) -> Result<Vec<RiskFlag>, McpErrorCode> {
    check_common_gates(policy, TokenScope::ProposeTransfer)?;
    validate_recipient_address(&input.recipient).map_err(|_| McpErrorCode::InvalidInput)?;
    if input.amount_stroops.as_i128() <= 0 {
        return Err(McpErrorCode::InvalidInput);
    }

    if !policy.allowed_recipients.is_empty()
        && !policy.allowed_recipients.contains(&input.recipient)
    {
        return Err(McpErrorCode::RecipientNotAllowlisted);
    }

    let mut flags = Vec::new();
    if !input.is_known_recipient {
        flags.push(RiskFlag::NewRecipient);
    }
    check_budget_and_risk_flags(policy, input.amount_stroops, &mut flags)?;
    if input.is_regulated_asset {
        flags.push(RiskFlag::RegulatedAssetFlag);
    }
    Ok(flags)
}

/// Validates a contract-call proposal against policy guardrails and computes risk flags.
pub fn validate_contract_call_policy(
    policy: &PolicyGuardrails,
    input: &ContractCallEvaluationInput,
) -> Result<Vec<RiskFlag>, McpErrorCode> {
    check_common_gates(policy, TokenScope::ProposeContractCall)?;
    validate_c_address(&input.contract_id).map_err(|_| McpErrorCode::InvalidInput)?;

    if !policy.allowed_contracts.is_empty()
        && !policy.allowed_contracts.contains(&input.contract_id)
    {
        return Err(McpErrorCode::ContractNotAllowlisted);
    }

    for recipient in &input.recipients {
        validate_recipient_address(recipient).map_err(|_| McpErrorCode::InvalidInput)?;
        if !policy.allowed_recipients.is_empty() && !policy.allowed_recipients.contains(recipient) {
            return Err(McpErrorCode::RecipientNotAllowlisted);
        }
    }

    let mut flags = Vec::new();
    if !input.recipients.is_empty() && input.has_unknown_recipient {
        flags.push(RiskFlag::NewRecipient);
    }
    if !input.is_verified_dapp {
        flags.push(RiskFlag::UnverifiedContract);
    }
    check_budget_and_risk_flags(policy, input.estimated_value_stroops, &mut flags)?;
    if input.is_regulated_asset {
        flags.push(RiskFlag::RegulatedAssetFlag);
    }
    Ok(flags)
}
