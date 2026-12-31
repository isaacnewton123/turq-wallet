//! Explore / dApps directory schema definitions.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Category tag in the Turq Explore / dApps directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DappCategory {
    /// DeFi AMMs, vaults, and lending protocols.
    Defi,
    /// Payment rails, escrows, and stablecoin transfers.
    Payments,
    /// On-chain price oracles.
    Oracles,
    /// Real-world assets and regulated tokens.
    Rwa,
    /// Agentic payment protocols (x402, MPP) and MCP tooling.
    Agentic,
}

/// Argument specification for an interactive dApp method.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DappArgSpec {
    /// Parameter name.
    pub name: String,
    /// Soroban parameter type (`"address"`, `"i128"`, `"bytesN32"`, `"string"`, etc.).
    #[serde(rename = "type")]
    pub arg_type: String,
    /// Optional autofill hint (e.g. `"active_wallet"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autofill: Option<String>,
    /// Optional default value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    /// Optional display unit (e.g. `"stroops"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Method specification exposed on a directory dApp.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DappMethodSpec {
    /// Contract function name.
    pub name: String,
    /// Human-readable description.
    pub description: String,
    /// Ordered argument specifications.
    pub args: Vec<DappArgSpec>,
}

/// Curated entry in the Turq Explore / dApps directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct DappEntry {
    /// Stable slug identifier (e.g. `"turq-pulse"`).
    pub id: String,
    /// Display name.
    pub name: String,
    /// Directory category.
    pub category: DappCategory,
    /// Short tagline.
    pub tagline: String,
    /// Optional technical and protocol details for developers, power users, and MCP agents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub technical_details: Option<String>,
    /// CAIP-2 network identifier (`"stellar:testnet"`).
    pub network: String,
    /// Primary contract address (`C...`), if deployed on-chain.
    pub contract_id: Option<String>,
    /// Whether the contract is directly executable on Testnet from Turq Wallet.
    pub live_on_testnet: bool,
    /// Whether the contract is verified in Turq's curated directory.
    pub verified: bool,
    /// Explorer or documentation URL.
    pub explorer_url: String,
    /// Live web application URL, if the dApp has a standalone frontend.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_url: Option<String>,
    /// Interactive methods exposed in-wallet or to MCP agents.
    pub methods: Vec<DappMethodSpec>,
}
