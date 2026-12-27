//! Curated Stellar ecosystem and live Testnet Soroban dApps directory.

use turq_types::{
    DappArgSpec, DappCategory, DappEntry, DappMethodSpec, McpErrorCode, NATIVE_XLM_SAC_TESTNET,
    STELLAR_TESTNET_CAIP2, USDC_SAC_TESTNET,
};

/// Builds the curated directory dynamically injecting the active Testnet `TurqPulse` contract ID.
#[must_use]
pub fn build_dapps_directory(pulse_contract_id: Option<&str>) -> Vec<DappEntry> {
    vec![
        DappEntry {
            id: "turq-pulse".to_owned(),
            name: "TurqPulse".to_owned(),
            category: DappCategory::Defi,
            tagline: "Post-quantum SEP-41 savings vault and on-chain SHA-256 attestation registry."
                .to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: pulse_contract_id.map(ToOwned::to_owned),
            live_on_testnet: pulse_contract_id.is_some(),
            verified: true,
            explorer_url: pulse_contract_id
                .map(|id| format!("https://stellar.expert/explorer/testnet/contract/{id}"))
                .unwrap_or_else(|| "https://stellar.expert/explorer/testnet".to_owned()),
            app_url: Some("https://pulse.turqwallet.xyz".to_owned()),
            methods: vec![
                DappMethodSpec {
                    name: "attest".to_owned(),
                    description:
                        "Record an ML-DSA-65 authenticated 32-byte digest and note on-chain."
                            .to_owned(),
                    args: vec![
                        DappArgSpec {
                            name: "author".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: Some("active_wallet".to_owned()),
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "digest".to_owned(),
                            arg_type: "bytesN32".to_owned(),
                            autofill: None,
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "note".to_owned(),
                            arg_type: "string".to_owned(),
                            autofill: None,
                            default: None,
                            unit: None,
                        },
                    ],
                },
                DappMethodSpec {
                    name: "deposit".to_owned(),
                    description: "Deposit SEP-41 tokens into your TurqPulse savings vault balance."
                        .to_owned(),
                    args: vec![
                        DappArgSpec {
                            name: "user".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: Some("active_wallet".to_owned()),
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "token".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: None,
                            default: Some(NATIVE_XLM_SAC_TESTNET.to_owned()),
                            unit: None,
                        },
                        DappArgSpec {
                            name: "amount".to_owned(),
                            arg_type: "i128".to_owned(),
                            autofill: None,
                            default: Some("10000000".to_owned()),
                            unit: Some("stroops".to_owned()),
                        },
                    ],
                },
                DappMethodSpec {
                    name: "withdraw".to_owned(),
                    description:
                        "Withdraw deposited SEP-41 tokens from TurqPulse back to your wallet."
                            .to_owned(),
                    args: vec![
                        DappArgSpec {
                            name: "user".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: Some("active_wallet".to_owned()),
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "token".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: None,
                            default: Some(NATIVE_XLM_SAC_TESTNET.to_owned()),
                            unit: None,
                        },
                        DappArgSpec {
                            name: "amount".to_owned(),
                            arg_type: "i128".to_owned(),
                            autofill: None,
                            default: None,
                            unit: Some("stroops".to_owned()),
                        },
                    ],
                },
            ],
        },
        DappEntry {
            id: "native-xlm-sac".to_owned(),
            name: "Native XLM (SAC)".to_owned(),
            category: DappCategory::Payments,
            tagline: "Stellar Asset Contract interface for native Lumens (XLM).".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: Some(NATIVE_XLM_SAC_TESTNET.to_owned()),
            live_on_testnet: true,
            verified: true,
            explorer_url: format!(
                "https://stellar.expert/explorer/testnet/contract/{NATIVE_XLM_SAC_TESTNET}"
            ),
            app_url: None,
            methods: vec![
                DappMethodSpec {
                    name: "transfer".to_owned(),
                    description: "Transfer native XLM via SEP-41.".to_owned(),
                    args: vec![
                        DappArgSpec {
                            name: "from".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: Some("active_wallet".to_owned()),
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "to".to_owned(),
                            arg_type: "address".to_owned(),
                            autofill: None,
                            default: None,
                            unit: None,
                        },
                        DappArgSpec {
                            name: "amount".to_owned(),
                            arg_type: "i128".to_owned(),
                            autofill: None,
                            default: None,
                            unit: Some("stroops".to_owned()),
                        },
                    ],
                },
                DappMethodSpec {
                    name: "approve".to_owned(),
                    description: "Approve a spender allowance in XLM stroops.".to_owned(),
                    args: vec![],
                },
            ],
        },
        DappEntry {
            id: "circle-usdc-sac".to_owned(),
            name: "Circle USDC (SAC)".to_owned(),
            category: DappCategory::Payments,
            tagline: "SEP-41 Stellar Asset Contract bridge for Testnet USDC.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: Some(USDC_SAC_TESTNET.to_owned()),
            live_on_testnet: true,
            verified: true,
            explorer_url: format!(
                "https://stellar.expert/explorer/testnet/contract/{USDC_SAC_TESTNET}"
            ),
            app_url: None,
            methods: vec![DappMethodSpec {
                name: "transfer".to_owned(),
                description: "Transfer Testnet USDC via SEP-41.".to_owned(),
                args: vec![],
            }],
        },
        DappEntry {
            id: "soroswap".to_owned(),
            name: "Soroswap".to_owned(),
            category: DappCategory::Defi,
            tagline: "AMM and liquidity router on Soroban.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: None,
            live_on_testnet: false,
            verified: true,
            explorer_url: "https://soroswap.finance".to_owned(),
            app_url: Some("https://soroswap.finance".to_owned()),
            methods: vec![],
        },
        DappEntry {
            id: "blend-protocol".to_owned(),
            name: "Blend Protocol".to_owned(),
            category: DappCategory::Defi,
            tagline: "Isolated lending pools with backstop modules on Soroban.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: None,
            live_on_testnet: false,
            verified: true,
            explorer_url: "https://blend.capital".to_owned(),
            app_url: Some("https://blend.capital".to_owned()),
            methods: vec![],
        },
        DappEntry {
            id: "trustless-work".to_owned(),
            name: "Trustless Work".to_owned(),
            category: DappCategory::Payments,
            tagline: "Milestone escrow contracts on Soroban.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: None,
            live_on_testnet: false,
            verified: true,
            explorer_url: "https://www.trustlesswork.com".to_owned(),
            app_url: Some("https://www.trustlesswork.com".to_owned()),
            methods: vec![],
        },
        DappEntry {
            id: "reflector-network".to_owned(),
            name: "Reflector Network".to_owned(),
            category: DappCategory::Oracles,
            tagline: "Price oracle feeds for Soroban contracts.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: None,
            live_on_testnet: false,
            verified: true,
            explorer_url: "https://reflector.network".to_owned(),
            app_url: Some("https://reflector.network".to_owned()),
            methods: vec![],
        },
        DappEntry {
            id: "stellar-x402-mpp".to_owned(),
            name: "Stellar x402 & MPP".to_owned(),
            category: DappCategory::Agentic,
            tagline: "HTTP 402 and payment-channel settlement protocols on Stellar.".to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            contract_id: None,
            live_on_testnet: false,
            verified: true,
            explorer_url: "https://developers.stellar.org".to_owned(),
            app_url: None,
            methods: vec![],
        },
    ]
}

/// Filters curated directory entries by optional category (`"all"`, `"defi"`, `"payments"`, `"oracles"`, `"rwa"`, `"agentic"`).
pub fn filter_dapps(
    pulse_contract_id: Option<&str>,
    category: Option<&str>,
) -> Result<Vec<DappEntry>, McpErrorCode> {
    let Some(raw) = category.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(build_dapps_directory(pulse_contract_id));
    };
    if raw.eq_ignore_ascii_case("all") {
        return Ok(build_dapps_directory(pulse_contract_id));
    }

    let wanted = if raw.eq_ignore_ascii_case("defi") {
        DappCategory::Defi
    } else if raw.eq_ignore_ascii_case("payments") {
        DappCategory::Payments
    } else if raw.eq_ignore_ascii_case("oracles") {
        DappCategory::Oracles
    } else if raw.eq_ignore_ascii_case("rwa") {
        DappCategory::Rwa
    } else if raw.eq_ignore_ascii_case("agentic") {
        DappCategory::Agentic
    } else {
        return Err(McpErrorCode::InvalidInput);
    };
    Ok(build_dapps_directory(pulse_contract_id)
        .into_iter()
        .filter(|entry| entry.category == wanted)
        .collect())
}

/// Returns `true` if `contract_id` matches a verified contract in Turq's curated directory.
#[must_use]
pub fn is_verified_contract(pulse_contract_id: Option<&str>, contract_id: &str) -> bool {
    matches!(contract_id, NATIVE_XLM_SAC_TESTNET | USDC_SAC_TESTNET)
        || pulse_contract_id == Some(contract_id)
}
