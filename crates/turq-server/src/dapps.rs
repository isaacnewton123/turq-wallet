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
            tagline: "Save XLM and USDC in a quantum-resistant savings vault.".to_owned(),
            technical_details: Some(
                "SEP-41 savings vault smart contract on Stellar Protocol 30 (CAP-0087) with post-quantum ML-DSA-65 authorization."
                    .to_owned(),
            ),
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
            tagline: "Send and receive native XLM on Stellar.".to_owned(),
            technical_details: Some(
                "SEP-41 Stellar Asset Contract (SAC) interface for native Lumens (XLM)."
                    .to_owned(),
            ),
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
            tagline: "Send and receive digital dollars (USDC) on Stellar Testnet.".to_owned(),
            technical_details: Some(
                "SEP-41 Stellar Asset Contract (SAC) interface for Testnet Circle USDC."
                    .to_owned(),
            ),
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
            tagline: "Swap tokens and provide liquidity on Stellar.".to_owned(),
            technical_details: Some(
                "Automated market maker (AMM) and liquidity router smart contracts on Soroban."
                    .to_owned(),
            ),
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
            tagline: "Borrow and lend digital assets on Stellar.".to_owned(),
            technical_details: Some(
                "Isolated lending pools with backstop modules built on Soroban.".to_owned(),
            ),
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
            tagline: "Hold and release milestone payments with built-in escrow.".to_owned(),
            technical_details: Some(
                "Milestone escrow smart contracts deployed on Soroban.".to_owned(),
            ),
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
            tagline: "Live market prices for Stellar apps.".to_owned(),
            technical_details: Some(
                "Decentralized price oracle feeds for Soroban smart contracts.".to_owned(),
            ),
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
            tagline: "Pay-per-request web and AI assistant payments on Stellar.".to_owned(),
            technical_details: Some(
                "HTTP 402 and payment-channel settlement protocols (x402 and MPP) on Stellar."
                    .to_owned(),
            ),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_taglines_use_plain_copy_and_preserve_protocol_metadata_in_technical_details() {
        let entries = build_dapps_directory(Some("CPULSETEST123"));
        assert!(!entries.is_empty());

        let forbidden_tagline_terms = [
            "Stellar Protocol 30",
            "AMM",
            "Soroban",
            "backstop modules",
            "HTTP 402",
        ];

        for entry in &entries {
            for term in forbidden_tagline_terms {
                assert!(
                    !entry.tagline.contains(term),
                    "entry '{}' tagline should not contain jargon '{}': {}",
                    entry.id,
                    term,
                    entry.tagline
                );
            }
            assert!(
                entry
                    .technical_details
                    .as_deref()
                    .is_some_and(|d| !d.trim().is_empty()),
                "entry '{}' should expose technical_details metadata",
                entry.id
            );
        }

        let all_tech: String = entries
            .iter()
            .filter_map(|e| e.technical_details.as_deref())
            .collect::<Vec<_>>()
            .join(" ");
        for term in forbidden_tagline_terms {
            assert!(
                all_tech.contains(term),
                "expected protocol term '{term}' to remain in technical_details metadata"
            );
        }
    }

    #[test]
    fn dapp_entry_technical_details_is_optional_for_backward_compatibility() {
        let mut entry = build_dapps_directory(None)
            .into_iter()
            .next()
            .expect("directory is non-empty");
        entry.technical_details = None;

        let serialized = serde_json::to_value(&entry).expect("serialize DappEntry");
        assert!(
            serialized.get("technical_details").is_none(),
            "technical_details should be omitted when None"
        );

        let roundtrip: DappEntry =
            serde_json::from_value(serialized).expect("deserialize legacy DappEntry without field");
        assert_eq!(roundtrip.technical_details, None);
    }
}
