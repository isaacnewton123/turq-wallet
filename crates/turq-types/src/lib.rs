#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! Shared domain types, stroop accounting, policy rules, MCP schemas,
//! and classic account audit types.

pub mod audit;
pub mod constants;
pub mod dapps;
pub mod error;
pub mod mcp;
pub mod policy;
pub mod sep41;
pub mod stroops;

pub use audit::{
    classify_exposure_tier, compute_xlm_reserve_stroops, AssetAuditEntry, AssetFlags,
    BlockingReasonDetail, ClassicAuditReport, ExposureTier, ThresholdsSummary,
};
pub use constants::{
    validate_c_address, validate_g_address, validate_recipient_address, NATIVE_XLM_SAC_TESTNET,
    STELLAR_TESTNET_CAIP2, STELLAR_TESTNET_FRIENDBOT_URL, STELLAR_TESTNET_HORIZON_URL,
    STELLAR_TESTNET_PASSPHRASE, STELLAR_TESTNET_RPC_URL, STROOPS_PER_UNIT, USDC_ISSUER_TESTNET,
    USDC_SAC_TESTNET,
};
pub use dapps::{DappArgSpec, DappCategory, DappEntry, DappMethodSpec};
pub use error::TypesError;
pub use mcp::{
    ActivityDirection, ActivitySource, AuditClassicAccountInput, BalanceEntry, ContractCallArg,
    GetApprovalStatusInput, GetApprovalStatusOutput, GetPolicyStatusOutput,
    GetWalletOverviewOutput, ListDappsInput, ListDappsOutput, ListRecentActivityInput,
    ListRecentActivityOutput, McpErrorPayload, ProposeActionOutput, ProposeContractCallInput,
    ProposeTransferInput, RecentActivityEntry, WalletActivityItem, WalletActivityKind,
};
pub use policy::{
    validate_contract_call_policy, validate_transfer_policy, ApprovalKind, ApprovalStatus,
    ContractCallEvaluationInput, McpErrorCode, PolicyGuardrails, RiskFlag, TokenScope,
    TransferEvaluationInput,
};
pub use sep41::{is_sep41_value_moving_method, sep41_amount_arg_index, sep41_recipient_arg_index};
pub use stroops::StroopAmount;
