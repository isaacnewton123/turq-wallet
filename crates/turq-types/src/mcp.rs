//! JSON input/output schemas for the 8 Turq MCP tools.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::dapps::DappEntry;
use crate::policy::{ApprovalKind, ApprovalStatus, McpErrorCode, RiskFlag, TokenScope};
use crate::stroops::StroopAmount;

/// Token balance item returned by `turq_get_wallet_overview`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BalanceEntry {
    /// Asset symbol (e.g. `"XLM"`, `"USDC"`).
    pub asset: String,
    /// SAC contract address (`C...`).
    pub sac_address: String,
    /// Raw balance in stroops.
    pub amount_stroops: StroopAmount,
    /// 7-decimal human-readable amount string.
    pub display: String,
}

/// Output schema for `turq_get_wallet_overview`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GetWalletOverviewOutput {
    /// Bound `C...` Smart Account address.
    pub c_address: String,
    /// CAIP-2 network identifier (`"stellar:testnet"`).
    pub network: String,
    /// Whether the Smart Account contract is deployed on-chain.
    pub deployed: bool,
    /// Whether Emergency Freeze is currently active.
    pub is_frozen: bool,
    /// Asset balances held by the Smart Account.
    pub balances: Vec<BalanceEntry>,
}

/// Output schema for `turq_get_policy_status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GetPolicyStatusOutput {
    /// Public token ID (`tok_...`).
    pub token_id: String,
    /// Human-readable agent label.
    pub label: String,
    /// Granted permission scopes.
    pub scopes: Vec<TokenScope>,
    /// Per-transaction stroop limit.
    pub per_tx_limit_stroops: StroopAmount,
    /// Rolling 24h stroop limit.
    pub daily_limit_stroops: StroopAmount,
    /// Rolling 24h spent + pending stroops.
    pub daily_spent_or_pending_stroops: StroopAmount,
    /// Remaining 24h stroop budget.
    pub daily_remaining_stroops: StroopAmount,
    /// Strict recipient allowlist (empty = unrestricted with risk flags).
    pub allowed_recipients: Vec<String>,
    /// Strict contract allowlist (empty = unrestricted with risk flags).
    pub allowed_contracts: Vec<String>,
    /// Whether Emergency Freeze is active.
    pub is_frozen: bool,
    /// RFC-3339 token expiration timestamp.
    pub expires_at: String,
}

/// Input schema for `turq_audit_classic_account`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AuditClassicAccountInput {
    /// Classic Stellar `G...` StrKey address to inspect.
    pub g_address: String,
}

/// Input schema for `turq_list_dapps`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ListDappsInput {
    /// Optional category filter (`"all"`, `"defi"`, `"payments"`, `"oracles"`, `"rwa"`, `"agentic"`).
    #[serde(default)]
    pub category: Option<String>,
}

/// Output schema for `turq_list_dapps`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ListDappsOutput {
    /// Curated Stellar ecosystem and live Testnet Soroban dApps.
    pub dapps: Vec<DappEntry>,
}

/// Input schema for `turq_propose_transfer`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ProposeTransferInput {
    /// Destination `G...` or `C...` StrKey address.
    pub recipient: String,
    /// Asset SAC contract address (`C...`).
    pub asset_sac: String,
    /// Transfer amount in stroops.
    pub amount_stroops: StroopAmount,
    /// Optional human-readable reason or memo.
    #[serde(default)]
    pub memo: Option<String>,
}

/// Typed argument descriptor for `turq_propose_contract_call`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ContractCallArg {
    /// Soroban argument type name (e.g. `"address"`, `"i128"`, `"bytesN32"`, `"string"`, `"symbol"`).
    #[serde(rename = "type")]
    pub arg_type: String,
    /// JSON-encoded argument value.
    pub value: serde_json::Value,
}

/// Input schema for `turq_propose_contract_call`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ProposeContractCallInput {
    /// Target Soroban `C...` contract address.
    pub contract_id: String,
    /// Contract function symbol name.
    pub method: String,
    /// Ordered function arguments.
    #[serde(default)]
    pub args: Vec<ContractCallArg>,
    /// Estimated value at risk in stroops.
    #[serde(default)]
    pub estimated_value_stroops: StroopAmount,
    /// Human-readable reason for the invocation.
    #[serde(default)]
    pub reason: Option<String>,
}

/// Output schema for `turq_propose_transfer` and `turq_propose_contract_call`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ProposeActionOutput {
    /// Unique approval queue ID (`apr_...`).
    pub approval_id: String,
    /// Current approval state (`PENDING_APPROVAL`).
    pub status: ApprovalStatus,
    /// Browser URL where the human owner can inspect and sign with ML-DSA-65.
    pub approval_url: String,
    /// Risk flags triggered by the proposal.
    pub risk_flags: Vec<RiskFlag>,
    /// RFC-3339 expiry timestamp of the unsigned request.
    pub expires_at: String,
    /// Human-readable action summary.
    pub summary: String,
}

/// Input schema for `turq_get_approval_status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GetApprovalStatusInput {
    /// Approval queue ID (`apr_...`).
    pub approval_id: String,
}

/// Output schema for `turq_get_approval_status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct GetApprovalStatusOutput {
    /// Approval queue ID (`apr_...`).
    pub approval_id: String,
    /// Current lifecycle status.
    pub status: ApprovalStatus,
    /// Settled Stellar Testnet transaction hash, if executed.
    pub tx_hash: Option<String>,
    /// Stellar Lab verification link, if settled.
    pub stellar_lab_url: Option<String>,
    /// Error diagnostic if rejected, expired, or failed on-chain.
    pub error_message: Option<String>,
}

/// Input schema for `turq_list_recent_activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ListRecentActivityInput {
    /// Maximum number of recent records to return (default 20).
    #[serde(default)]
    pub limit: Option<u32>,
}

/// Activity record returned by `turq_list_recent_activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct RecentActivityEntry {
    /// Optional approval ID when originating from an agent proposal.
    pub approval_id: Option<String>,
    /// Action kind (`transfer` or `contract_call`).
    pub kind: ApprovalKind,
    /// Current status.
    pub status: ApprovalStatus,
    /// Human-readable summary.
    pub summary: String,
    /// Amount in stroops involved, if applicable.
    pub amount_stroops: StroopAmount,
    /// Settled transaction hash, if any.
    pub tx_hash: Option<String>,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
}

/// Output schema for `turq_list_recent_activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ListRecentActivityOutput {
    /// Ordered recent wallet proposals, approvals, rejections, and settled actions.
    pub items: Vec<RecentActivityEntry>,
}

/// Structured error payload returned by Turq MCP tools (`isError: true`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct McpErrorPayload {
    /// Turq MCP error code.
    pub error_code: McpErrorCode,
    /// Human- and agent-readable diagnostic message.
    pub message: String,
    /// Optional structured diagnostic details.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

/// High-level category for unified wallet Activity items.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WalletActivityKind {
    /// SEP-41 / SAC token transfer.
    Transfer,
    /// Testnet Native XLM SAC faucet drip.
    Faucet,
    /// Soroban smart contract invocation (e.g., TurqPulse deposit/withdraw).
    ContractCall,
    /// Deterministic Smart Account deployment via TurqFactory.
    Deploy,
    /// On-chain Smart Account policy change (freeze/unfreeze, max_per_tx, signer rotation).
    Policy,
}

/// Direction of an Activity entry relative to the queried Smart Account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityDirection {
    /// Value or assets moved into the Smart Account.
    In,
    /// Value or assets moved out of the Smart Account.
    Out,
    /// Account-level action targeting the Smart Account itself.
    #[serde(rename = "self")]
    SelfAction,
}

/// Originating source shown for unified wallet Activity items.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivitySource {
    /// Direct on-chain transaction sourced from Stellar RPC, indexer, or owner log.
    OnChain,
    /// Action proposed through a scoped AI Assistant MCP token.
    AiAssistant,
    /// Testnet faucet drip from the Turq relayer.
    Faucet,
}

/// Unified blockchain-first, server-enriched wallet Activity entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct WalletActivityItem {
    /// Deterministic item ID (`tx_<hash>` for on-chain txs, approval ID otherwise).
    pub id: String,
    /// High-level action category.
    pub kind: WalletActivityKind,
    /// Direction relative to the queried Smart Account.
    pub direction: ActivityDirection,
    /// Originating actor/source label.
    pub source: ActivitySource,
    /// Lifecycle status (`APPROVED_SETTLED`, `PENDING_APPROVAL`, `REJECTED`, etc.).
    pub status: ApprovalStatus,
    /// Human-readable activity summary.
    pub summary: String,
    /// Base-10 integer amount in stroops (`0` when not applicable).
    pub amount_stroops: StroopAmount,
    /// Related SAC token contract address (`C...`), if applicable.
    pub asset_sac: Option<String>,
    /// Related token symbol (e.g., `"XLM"`, `"USDC"`), if known.
    pub symbol: Option<String>,
    /// Target Soroban contract ID (`C...`), if applicable.
    pub contract_id: Option<String>,
    /// Invoked contract method name, if known.
    pub method: Option<String>,
    /// Counterparty `G...` or `C...` address, if applicable.
    pub counterparty: Option<String>,
    /// Confirmed or attempted Stellar transaction hash, if any.
    pub tx_hash: Option<String>,
    /// Confirmed Stellar ledger sequence, if on-chain.
    pub ledger: Option<u32>,
    /// Linked AI Assistant approval request ID, if any.
    pub approval_id: Option<String>,
    /// Whether this record originates from confirmed/attempted on-chain data.
    pub on_chain: bool,
    /// RFC-3339 timestamp for sorting and display.
    pub created_at: String,
}
