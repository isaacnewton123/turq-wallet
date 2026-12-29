//! Unified blockchain-first, server-enriched wallet Activity aggregator.

use std::{collections::HashMap, time::Duration};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::json;
use stellar_xdr::{
    ContractEvent, ContractEventBody, ContractEventType, HostFunction, Limits, OperationBody,
    ReadXdr, ScMap, ScSymbol, ScVal, TransactionEnvelope, TransactionMeta, TransactionResult,
    TransactionResultResult, WriteXdr,
};
use turq_types::{
    ActivityDirection, ActivitySource, ApprovalStatus, StroopAmount, WalletActivityItem,
    WalletActivityKind, NATIVE_XLM_SAC_TESTNET, USDC_SAC_TESTNET,
};

use crate::{
    db::{ActivityLogRow, ApprovalRecord},
    error::AppError,
    state::AppState,
    stellar_rpc::{GetEventsFilter, RpcEventItem},
    tx_builder::{
        contract_strkey, decode_scval_b64, sc_address_to_strkey, scval_to_i128,
        strkey_to_sc_address,
    },
};

const RPC_EVENT_LOOKBACK_LEDGERS: u32 = 500;
const INDEXER_TIMEOUT: Duration = Duration::from_secs(5);
const RPC_EVENTS_TIMEOUT: Duration = Duration::from_secs(4);

/// Parsed semantic summary of a Soroban contract invocation.
#[derive(Debug, Clone)]
pub struct ParsedTxActivity {
    /// Action category.
    pub kind: WalletActivityKind,
    /// Direction relative to the queried Smart Account.
    pub direction: ActivityDirection,
    /// Originating source.
    pub source: ActivitySource,
    /// Human-readable description.
    pub summary: String,
    /// Amount in stroops (`0` when not applicable).
    pub amount_stroops: StroopAmount,
    /// Related SAC token address, if applicable.
    pub asset_sac: Option<String>,
    /// Related token symbol, if known.
    pub symbol: Option<String>,
    /// Invoked contract ID, if known.
    pub contract_id: Option<String>,
    /// Invoked method name, if known.
    pub method: Option<String>,
    /// Counterparty address, if applicable.
    pub counterparty: Option<String>,
}

#[derive(Deserialize)]
struct StellarExpertTxPage {
    #[serde(rename = "_embedded", default)]
    embedded: Option<StellarExpertTxEmbedded>,
}

#[derive(Deserialize)]
struct StellarExpertTxEmbedded {
    #[serde(default)]
    records: Vec<StellarExpertTxRecord>,
}

#[derive(Deserialize)]
struct StellarExpertTxRecord {
    hash: String,
    ledger: u32,
    ts: i64,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    meta: Option<String>,
    #[serde(default)]
    result: Option<String>,
}

struct DecodedEvent {
    contract_id: Option<String>,
    topics: Vec<ScVal>,
    value: ScVal,
    ledger: u32,
    closed_at: String,
    tx_hash: String,
}

fn known_symbol(sac: &str) -> Option<&'static str> {
    if sac == NATIVE_XLM_SAC_TESTNET {
        Some("XLM")
    } else if sac == USDC_SAC_TESTNET {
        Some("USDC")
    } else {
        None
    }
}

fn short_addr(addr: &str) -> String {
    if addr.len() <= 12 {
        return addr.to_owned();
    }
    format!("{}...{}", &addr[..5], &addr[addr.len() - 4..])
}

fn format_display_amount(stroops: i128) -> String {
    let raw = StroopAmount(stroops).format_units_7();
    let trimmed = raw.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() {
        "0".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn scval_to_symbol_string(val: &ScVal) -> Option<String> {
    match val {
        ScVal::Symbol(ScSymbol(s)) => s.to_utf8_string().ok(),
        _ => None,
    }
}

fn scval_to_addr_string(val: &ScVal) -> Option<String> {
    match val {
        ScVal::Address(addr) => sc_address_to_strkey(addr),
        _ => None,
    }
}

fn extract_transfer_amount(val: &ScVal) -> Option<i128> {
    if let Some(amt) = scval_to_i128(val) {
        return Some(amt);
    }
    if let ScVal::Map(Some(ScMap(entries))) = val {
        for entry in entries.iter() {
            if scval_to_symbol_string(&entry.key).as_deref() == Some("amount") {
                return scval_to_i128(&entry.val);
            }
        }
    }
    None
}

fn extract_map_i128(val: &ScVal, key_name: &str) -> Option<i128> {
    if let ScVal::Map(Some(ScMap(entries))) = val {
        for entry in entries.iter() {
            if scval_to_symbol_string(&entry.key).as_deref() == Some(key_name) {
                return scval_to_i128(&entry.val);
            }
        }
    }
    None
}

fn extract_map_bool(val: &ScVal, key_name: &str) -> Option<bool> {
    if let ScVal::Map(Some(ScMap(entries))) = val {
        for entry in entries.iter() {
            if scval_to_symbol_string(&entry.key).as_deref() == Some(key_name) {
                if let ScVal::Bool(b) = entry.val {
                    return Some(b);
                }
            }
        }
    }
    None
}

fn sac_asset_label(sac: &str, symbol_hint: Option<&str>) -> String {
    known_symbol(sac)
        .or(symbol_hint)
        .filter(|s| !s.is_empty())
        .unwrap_or("token")
        .to_owned()
}

/// Summarizes a single Soroban `InvokeContract` call relative to `c_address`.
#[must_use]
pub fn summarize_invoke_contract(
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
    contract_id: &str,
    method: &str,
    args: &[ScVal],
) -> ParsedTxActivity {
    if pulse_id.is_some_and(|p| p == contract_id) {
        match method {
            "deposit" => {
                let token = args.get(1).and_then(scval_to_addr_string);
                let amt = args.get(2).and_then(scval_to_i128).unwrap_or(0).max(0);
                let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
                let label = token
                    .as_deref()
                    .map(|t| sac_asset_label(t, sym.as_deref()))
                    .unwrap_or_else(|| "token".to_owned());
                return ParsedTxActivity {
                    kind: WalletActivityKind::ContractCall,
                    direction: ActivityDirection::Out,
                    source: ActivitySource::OnChain,
                    summary: format!(
                        "Deposited {} {label} to TurqPulse",
                        format_display_amount(amt)
                    ),
                    amount_stroops: StroopAmount(amt),
                    asset_sac: token,
                    symbol: sym,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(contract_id.to_owned()),
                };
            }
            "withdraw" => {
                let token = args.get(1).and_then(scval_to_addr_string);
                let amt = args.get(2).and_then(scval_to_i128).unwrap_or(0).max(0);
                let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
                let label = token
                    .as_deref()
                    .map(|t| sac_asset_label(t, sym.as_deref()))
                    .unwrap_or_else(|| "token".to_owned());
                return ParsedTxActivity {
                    kind: WalletActivityKind::ContractCall,
                    direction: ActivityDirection::In,
                    source: ActivitySource::OnChain,
                    summary: format!(
                        "Withdrew {} {label} from TurqPulse",
                        format_display_amount(amt)
                    ),
                    amount_stroops: StroopAmount(amt),
                    asset_sac: token,
                    symbol: sym,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(contract_id.to_owned()),
                };
            }
            "attest" => {
                return ParsedTxActivity {
                    kind: WalletActivityKind::ContractCall,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: "Recorded TurqPulse attestation".to_owned(),
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(contract_id.to_owned()),
                };
            }
            _ => {}
        }
    }

    if factory_id.is_some_and(|f| f == contract_id) && method == "deploy_account" {
        return ParsedTxActivity {
            kind: WalletActivityKind::Deploy,
            direction: ActivityDirection::SelfAction,
            source: ActivitySource::OnChain,
            summary: "Activated Smart Account".to_owned(),
            amount_stroops: StroopAmount(0),
            asset_sac: None,
            symbol: None,
            contract_id: Some(contract_id.to_owned()),
            method: Some(method.to_owned()),
            counterparty: Some(contract_id.to_owned()),
        };
    }

    if contract_id == c_address {
        match method {
            "set_frozen" => {
                let frozen = matches!(args.first(), Some(ScVal::Bool(true)));
                return ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: if frozen {
                        "Paused wallet on-chain".to_owned()
                    } else {
                        "Unpaused wallet on-chain".to_owned()
                    },
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: None,
                };
            }
            "set_max_per_tx" => {
                return ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: "Updated on-chain transfer limit".to_owned(),
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: None,
                };
            }
            "rotate_signer" => {
                return ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: "Rotated ML-DSA-65 signer".to_owned(),
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: None,
                };
            }
            _ => {}
        }
    }

    if method == "transfer" && args.len() >= 3 {
        if let (Some(from), Some(to), Some(amt)) = (
            scval_to_addr_string(&args[0]),
            scval_to_addr_string(&args[1]),
            scval_to_i128(&args[2]),
        ) {
            let amount = amt.max(0);
            let sym = known_symbol(contract_id).map(str::to_owned);
            let label = sac_asset_label(contract_id, sym.as_deref());
            if to == c_address && from == relayer_g && contract_id == NATIVE_XLM_SAC_TESTNET {
                return ParsedTxActivity {
                    kind: WalletActivityKind::Faucet,
                    direction: ActivityDirection::In,
                    source: ActivitySource::Faucet,
                    summary: format!(
                        "Received {} XLM from Testnet faucet",
                        format_display_amount(amount)
                    ),
                    amount_stroops: StroopAmount(amount),
                    asset_sac: Some(contract_id.to_owned()),
                    symbol: Some("XLM".to_owned()),
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(from),
                };
            }
            if to == c_address {
                return ParsedTxActivity {
                    kind: WalletActivityKind::Transfer,
                    direction: ActivityDirection::In,
                    source: ActivitySource::OnChain,
                    summary: format!(
                        "Received {} {label} from {}",
                        format_display_amount(amount),
                        short_addr(&from)
                    ),
                    amount_stroops: StroopAmount(amount),
                    asset_sac: Some(contract_id.to_owned()),
                    symbol: sym,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(from),
                };
            }
            if from == c_address {
                return ParsedTxActivity {
                    kind: WalletActivityKind::Transfer,
                    direction: ActivityDirection::Out,
                    source: ActivitySource::OnChain,
                    summary: format!(
                        "Sent {} {label} to {}",
                        format_display_amount(amount),
                        short_addr(&to)
                    ),
                    amount_stroops: StroopAmount(amount),
                    asset_sac: Some(contract_id.to_owned()),
                    symbol: sym,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some(method.to_owned()),
                    counterparty: Some(to),
                };
            }
        }
    }

    ParsedTxActivity {
        kind: WalletActivityKind::ContractCall,
        direction: ActivityDirection::Out,
        source: ActivitySource::OnChain,
        summary: format!("Called {method} on {}", short_addr(contract_id)),
        amount_stroops: StroopAmount(0),
        asset_sac: known_symbol(contract_id).map(|_| contract_id.to_owned()),
        symbol: known_symbol(contract_id).map(str::to_owned),
        contract_id: Some(contract_id.to_owned()),
        method: Some(method.to_owned()),
        counterparty: Some(contract_id.to_owned()),
    }
}

/// Parses the single `InvokeContract` operation from a signed base64 transaction envelope.
#[must_use]
pub fn parse_signed_tx_activity(
    signed_tx_xdr: &str,
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
) -> Option<ParsedTxActivity> {
    let env = TransactionEnvelope::from_xdr_base64(signed_tx_xdr.trim(), Limits::none()).ok()?;
    extract_invoke_from_envelope(&env, c_address, relayer_g, factory_id, pulse_id)
}

fn extract_invoke_from_envelope(
    env: &TransactionEnvelope,
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
) -> Option<ParsedTxActivity> {
    let ops = match env {
        TransactionEnvelope::Tx(tx_env) => tx_env.tx.operations.as_slice(),
        TransactionEnvelope::TxFeeBump(bump) => match &bump.tx.inner_tx {
            stellar_xdr::FeeBumpTransactionInnerTx::Tx(inner) => inner.tx.operations.as_slice(),
        },
        TransactionEnvelope::TxV0(v0) => v0.tx.operations.as_slice(),
    };
    let op = ops.first()?;
    let OperationBody::InvokeHostFunction(ihf) = &op.body else {
        return None;
    };
    let HostFunction::InvokeContract(ic) = &ihf.host_function else {
        return None;
    };
    let contract_id = sc_address_to_strkey(&ic.contract_address)?;
    let method = ic.function_name.to_utf8_string().ok()?;
    Some(summarize_invoke_contract(
        c_address,
        relayer_g,
        factory_id,
        pulse_id,
        &contract_id,
        &method,
        ic.args.as_slice(),
    ))
}

fn extract_events_from_meta(meta: &TransactionMeta) -> Vec<&ContractEvent> {
    match meta {
        TransactionMeta::V4(v4) => {
            let mut out = Vec::new();
            for op_meta in v4.operations.iter() {
                for ev in op_meta.events.iter() {
                    out.push(ev);
                }
            }
            out
        }
        TransactionMeta::V3(v3) => v3
            .soroban_meta
            .as_ref()
            .map(|sm| sm.events.iter().collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn event_tx_succeeded(result_b64: Option<&str>) -> ApprovalStatus {
    let Some(raw) = result_b64 else {
        return ApprovalStatus::ApprovedSettled;
    };
    let Ok(res) = TransactionResult::from_xdr_base64(raw.trim(), Limits::none()) else {
        return ApprovalStatus::ApprovedSettled;
    };
    match res.result {
        TransactionResultResult::TxSuccess(_)
        | TransactionResultResult::TxFeeBumpInnerSuccess(_) => ApprovalStatus::ApprovedSettled,
        _ => ApprovalStatus::FailedOnchain,
    }
}

fn event_priority(kind: WalletActivityKind) -> u8 {
    match kind {
        WalletActivityKind::Deploy | WalletActivityKind::Policy => 4,
        WalletActivityKind::ContractCall => 3,
        WalletActivityKind::Faucet => 2,
        WalletActivityKind::Transfer => 1,
    }
}

fn parse_single_event(
    ev: &DecodedEvent,
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
) -> Option<ParsedTxActivity> {
    let topic0 = ev.topics.first().and_then(scval_to_symbol_string)?;
    let contract_id = ev.contract_id.as_deref()?;

    if factory_id.is_some_and(|f| f == contract_id) && topic0 == "account_deployed" {
        let acct = ev.topics.get(1).and_then(scval_to_addr_string)?;
        if acct != c_address {
            return None;
        }
        return Some(ParsedTxActivity {
            kind: WalletActivityKind::Deploy,
            direction: ActivityDirection::SelfAction,
            source: ActivitySource::OnChain,
            summary: "Activated Smart Account".to_owned(),
            amount_stroops: StroopAmount(0),
            asset_sac: None,
            symbol: None,
            contract_id: Some(contract_id.to_owned()),
            method: Some("deploy_account".to_owned()),
            counterparty: Some(contract_id.to_owned()),
        });
    }

    if contract_id == c_address {
        match topic0.as_str() {
            "freeze_toggled" | "FreezeToggled" => {
                let frozen = extract_map_bool(&ev.value, "frozen").unwrap_or(false);
                return Some(ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: if frozen {
                        "Paused wallet on-chain".to_owned()
                    } else {
                        "Unpaused wallet on-chain".to_owned()
                    },
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some("set_frozen".to_owned()),
                    counterparty: None,
                });
            }
            "policy_updated" | "PolicyUpdated" => {
                return Some(ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: "Updated on-chain transfer limit".to_owned(),
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some("set_max_per_tx".to_owned()),
                    counterparty: None,
                });
            }
            "signer_rotated" | "SignerRotated" => {
                return Some(ParsedTxActivity {
                    kind: WalletActivityKind::Policy,
                    direction: ActivityDirection::SelfAction,
                    source: ActivitySource::OnChain,
                    summary: "Rotated ML-DSA-65 signer".to_owned(),
                    amount_stroops: StroopAmount(0),
                    asset_sac: None,
                    symbol: None,
                    contract_id: Some(contract_id.to_owned()),
                    method: Some("rotate_signer".to_owned()),
                    counterparty: None,
                });
            }
            _ => {}
        }
    }

    if pulse_id.is_some_and(|p| p == contract_id) {
        let user = ev.topics.get(1).and_then(scval_to_addr_string);
        if user.as_deref() == Some(c_address) {
            match topic0.as_str() {
                "deposited" | "Deposited" => {
                    let token = ev.topics.get(2).and_then(scval_to_addr_string);
                    let amt = extract_map_i128(&ev.value, "amount").unwrap_or(0).max(0);
                    let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
                    let label = token
                        .as_deref()
                        .map(|t| sac_asset_label(t, sym.as_deref()))
                        .unwrap_or_else(|| "token".to_owned());
                    return Some(ParsedTxActivity {
                        kind: WalletActivityKind::ContractCall,
                        direction: ActivityDirection::Out,
                        source: ActivitySource::OnChain,
                        summary: format!(
                            "Deposited {} {label} to TurqPulse",
                            format_display_amount(amt)
                        ),
                        amount_stroops: StroopAmount(amt),
                        asset_sac: token,
                        symbol: sym,
                        contract_id: Some(contract_id.to_owned()),
                        method: Some("deposit".to_owned()),
                        counterparty: Some(contract_id.to_owned()),
                    });
                }
                "withdrawn" | "Withdrawn" => {
                    let token = ev.topics.get(2).and_then(scval_to_addr_string);
                    let amt = extract_map_i128(&ev.value, "amount").unwrap_or(0).max(0);
                    let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
                    let label = token
                        .as_deref()
                        .map(|t| sac_asset_label(t, sym.as_deref()))
                        .unwrap_or_else(|| "token".to_owned());
                    return Some(ParsedTxActivity {
                        kind: WalletActivityKind::ContractCall,
                        direction: ActivityDirection::In,
                        source: ActivitySource::OnChain,
                        summary: format!(
                            "Withdrew {} {label} from TurqPulse",
                            format_display_amount(amt)
                        ),
                        amount_stroops: StroopAmount(amt),
                        asset_sac: token,
                        symbol: sym,
                        contract_id: Some(contract_id.to_owned()),
                        method: Some("withdraw".to_owned()),
                        counterparty: Some(contract_id.to_owned()),
                    });
                }
                "attested" | "Attested" => {
                    return Some(ParsedTxActivity {
                        kind: WalletActivityKind::ContractCall,
                        direction: ActivityDirection::SelfAction,
                        source: ActivitySource::OnChain,
                        summary: "Recorded TurqPulse attestation".to_owned(),
                        amount_stroops: StroopAmount(0),
                        asset_sac: None,
                        symbol: None,
                        contract_id: Some(contract_id.to_owned()),
                        method: Some("attest".to_owned()),
                        counterparty: Some(contract_id.to_owned()),
                    });
                }
                _ => {}
            }
        }
    }

    if topic0 == "transfer" && ev.topics.len() >= 3 {
        let from = scval_to_addr_string(&ev.topics[1])?;
        let to = scval_to_addr_string(&ev.topics[2])?;
        let amt = extract_transfer_amount(&ev.value)?.max(0);
        if from != c_address && to != c_address {
            return None;
        }
        let sym = known_symbol(contract_id).map(str::to_owned);
        let label = sac_asset_label(contract_id, sym.as_deref());
        if to == c_address && from == relayer_g && contract_id == NATIVE_XLM_SAC_TESTNET {
            return Some(ParsedTxActivity {
                kind: WalletActivityKind::Faucet,
                direction: ActivityDirection::In,
                source: ActivitySource::Faucet,
                summary: format!(
                    "Received {} XLM from Testnet faucet",
                    format_display_amount(amt)
                ),
                amount_stroops: StroopAmount(amt),
                asset_sac: Some(contract_id.to_owned()),
                symbol: Some("XLM".to_owned()),
                contract_id: Some(contract_id.to_owned()),
                method: Some("transfer".to_owned()),
                counterparty: Some(from),
            });
        }
        if to == c_address {
            return Some(ParsedTxActivity {
                kind: WalletActivityKind::Transfer,
                direction: ActivityDirection::In,
                source: ActivitySource::OnChain,
                summary: format!(
                    "Received {} {label} from {}",
                    format_display_amount(amt),
                    short_addr(&from)
                ),
                amount_stroops: StroopAmount(amt),
                asset_sac: Some(contract_id.to_owned()),
                symbol: sym,
                contract_id: Some(contract_id.to_owned()),
                method: Some("transfer".to_owned()),
                counterparty: Some(from),
            });
        }
        return Some(ParsedTxActivity {
            kind: WalletActivityKind::Transfer,
            direction: ActivityDirection::Out,
            source: ActivitySource::OnChain,
            summary: format!(
                "Sent {} {label} to {}",
                format_display_amount(amt),
                short_addr(&to)
            ),
            amount_stroops: StroopAmount(amt),
            asset_sac: Some(contract_id.to_owned()),
            symbol: sym,
            contract_id: Some(contract_id.to_owned()),
            method: Some("transfer".to_owned()),
            counterparty: Some(to),
        });
    }

    None
}

fn pick_best_event_summary(
    events: &[DecodedEvent],
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
) -> Option<ParsedTxActivity> {
    let mut best: Option<(u8, ParsedTxActivity)> = None;
    for ev in events {
        let Some(parsed) = parse_single_event(ev, c_address, relayer_g, factory_id, pulse_id)
        else {
            continue;
        };
        let prio = event_priority(parsed.kind);
        match &best {
            None => best = Some((prio, parsed)),
            Some((best_prio, _)) if prio > *best_prio => best = Some((prio, parsed)),
            _ => {}
        }
    }
    best.map(|(_, parsed)| parsed)
}

fn parsed_to_item(
    tx_hash: String,
    ledger: Option<u32>,
    status: ApprovalStatus,
    created_at: String,
    parsed: ParsedTxActivity,
) -> WalletActivityItem {
    let hash_lower = tx_hash.to_ascii_lowercase();
    WalletActivityItem {
        id: format!("tx_{hash_lower}"),
        kind: parsed.kind,
        direction: parsed.direction,
        source: parsed.source,
        status,
        summary: parsed.summary,
        amount_stroops: parsed.amount_stroops,
        asset_sac: parsed.asset_sac,
        symbol: parsed.symbol,
        contract_id: parsed.contract_id,
        method: parsed.method,
        counterparty: parsed.counterparty,
        tx_hash: Some(hash_lower),
        ledger,
        approval_id: None,
        on_chain: true,
        created_at,
    }
}

fn decode_rpc_event(ev: RpcEventItem) -> Option<DecodedEvent> {
    if ev.event_type != "contract" {
        return None;
    }
    let mut topics = Vec::with_capacity(ev.topic.len());
    for raw in ev.topic {
        topics.push(decode_scval_b64(&raw).ok()?);
    }
    let value = decode_scval_b64(&ev.value).ok()?;
    Some(DecodedEvent {
        contract_id: ev.contract_id,
        topics,
        value,
        ledger: ev.ledger,
        closed_at: ev.ledger_closed_at,
        tx_hash: ev.tx_hash,
    })
}

fn decode_contract_event(
    ev: &ContractEvent,
    ledger: u32,
    closed_at: &str,
    tx_hash: &str,
) -> Option<DecodedEvent> {
    if ev.type_ != ContractEventType::Contract {
        return None;
    }
    let ContractEventBody::V0(v0) = &ev.body;
    Some(DecodedEvent {
        contract_id: ev.contract_id.as_ref().map(|c| contract_strkey(c.0 .0)),
        topics: v0.topics.to_vec(),
        value: v0.data.clone(),
        ledger,
        closed_at: closed_at.to_owned(),
        tx_hash: tx_hash.to_owned(),
    })
}

async fn fetch_stellar_expert_items(
    base_url: Option<&str>,
    c_address: &str,
    relayer_g: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
    limit: usize,
) -> Vec<WalletActivityItem> {
    let Some(base) = base_url else {
        return Vec::new();
    };
    let fetch_limit = limit.clamp(1, 100);
    let url = format!(
        "{}/tx?account={c_address}&order=desc&limit={fetch_limit}",
        base.trim_end_matches('/')
    );
    let Ok(client) = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(INDEXER_TIMEOUT)
        .build()
    else {
        return Vec::new();
    };

    let resp = match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            tracing::warn!(status = %r.status(), c_address = %c_address, "StellarExpert activity lookup returned non-2xx");
            return Vec::new();
        }
        Err(e) => {
            tracing::warn!(error = %e, c_address = %c_address, "StellarExpert activity lookup failed");
            return Vec::new();
        }
    };

    let page: StellarExpertTxPage = match resp.json().await {
        Ok(p) => p,
        Err(e) => {
            tracing::warn!(error = %e, c_address = %c_address, "invalid StellarExpert activity JSON");
            return Vec::new();
        }
    };

    let mut out = Vec::new();
    for rec in page.embedded.map(|e| e.records).unwrap_or_default() {
        let status = event_tx_succeeded(rec.result.as_deref());
        let created_at = DateTime::<Utc>::from_timestamp(rec.ts, 0)
            .unwrap_or_else(Utc::now)
            .to_rfc3339();

        let from_body = rec
            .body
            .as_deref()
            .and_then(|b64| TransactionEnvelope::from_xdr_base64(b64.trim(), Limits::none()).ok())
            .and_then(|env| {
                extract_invoke_from_envelope(&env, c_address, relayer_g, factory_id, pulse_id)
            });

        let from_meta = rec
            .meta
            .as_deref()
            .and_then(|b64| TransactionMeta::from_xdr_base64(b64.trim(), Limits::none()).ok())
            .and_then(|meta| {
                let decoded: Vec<DecodedEvent> = extract_events_from_meta(&meta)
                    .into_iter()
                    .filter_map(|ev| decode_contract_event(ev, rec.ledger, &created_at, &rec.hash))
                    .collect();
                pick_best_event_summary(&decoded, c_address, relayer_g, factory_id, pulse_id)
            });

        let parsed = match (from_body, from_meta) {
            (Some(body), Some(meta)) => {
                // Prefer semantic event summaries over generic fallback invoke summaries.
                if body.summary.starts_with("Called ") && !meta.summary.starts_with("Called ") {
                    meta
                } else {
                    body
                }
            }
            (Some(body), None) => body,
            (None, Some(meta)) => meta,
            (None, None) => continue,
        };

        out.push(parsed_to_item(
            rec.hash,
            Some(rec.ledger),
            status,
            created_at,
            parsed,
        ));
    }
    out
}

async fn fetch_rpc_event_items(
    state: &AppState,
    c_address: &str,
    factory_id: Option<&str>,
    pulse_id: Option<&str>,
    limit: usize,
) -> Vec<WalletActivityItem> {
    let Ok(health) = tokio::time::timeout(RPC_EVENTS_TIMEOUT, state.rpc.get_health()).await else {
        tracing::warn!(c_address = %c_address, "RPC getHealth timed out for activity");
        return Vec::new();
    };
    let Ok(health) = health else {
        return Vec::new();
    };
    let Some(latest) = health.latest_ledger else {
        return Vec::new();
    };
    let oldest = health.oldest_ledger.unwrap_or(1);
    let start_ledger = oldest.max(latest.saturating_sub(RPC_EVENT_LOOKBACK_LEDGERS));

    let Ok(addr_xdr) = ScVal::Address(match strkey_to_sc_address(c_address) {
        Ok(a) => a,
        Err(_) => return Vec::new(),
    })
    .to_xdr_base64(Limits::none()) else {
        return Vec::new();
    };
    let Ok(transfer_sym_xdr) =
        ScVal::Symbol(ScSymbol("transfer".try_into().unwrap())).to_xdr_base64(Limits::none())
    else {
        return Vec::new();
    };

    let sac_ids = vec![
        NATIVE_XLM_SAC_TESTNET.to_owned(),
        USDC_SAC_TESTNET.to_owned(),
    ];
    let mut filters = vec![
        GetEventsFilter {
            event_type: "contract",
            contract_ids: Some(sac_ids.clone()),
            topics: Some(vec![vec![
                transfer_sym_xdr.clone(),
                addr_xdr.clone(),
                "**".to_owned(),
            ]]),
        },
        GetEventsFilter {
            event_type: "contract",
            contract_ids: Some(sac_ids),
            topics: Some(vec![vec![
                transfer_sym_xdr,
                "*".to_owned(),
                addr_xdr.clone(),
                "**".to_owned(),
            ]]),
        },
        GetEventsFilter {
            event_type: "contract",
            contract_ids: Some(vec![c_address.to_owned()]),
            topics: None,
        },
    ];
    if let Some(pid) = pulse_id {
        filters.push(GetEventsFilter {
            event_type: "contract",
            contract_ids: Some(vec![pid.to_owned()]),
            topics: Some(vec![vec![
                "*".to_owned(),
                addr_xdr.clone(),
                "**".to_owned(),
            ]]),
        });
    }
    if let Some(fid) = factory_id {
        filters.push(GetEventsFilter {
            event_type: "contract",
            contract_ids: Some(vec![fid.to_owned()]),
            topics: Some(vec![vec!["*".to_owned(), addr_xdr, "**".to_owned()]]),
        });
    }

    let event_limit = (limit * 3).clamp(20, 200) as u32;
    let res = match tokio::time::timeout(
        RPC_EVENTS_TIMEOUT,
        state.rpc.get_events(start_ledger, filters, event_limit),
    )
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            tracing::warn!(error = %e, c_address = %c_address, "RPC getEvents failed for activity");
            return Vec::new();
        }
        Err(_) => {
            tracing::warn!(c_address = %c_address, "RPC getEvents timed out for activity");
            return Vec::new();
        }
    };

    let mut grouped: HashMap<String, Vec<DecodedEvent>> = HashMap::new();
    for ev in res.events.into_iter().filter_map(decode_rpc_event) {
        grouped
            .entry(ev.tx_hash.to_ascii_lowercase())
            .or_default()
            .push(ev);
    }

    let relayer_g = state.relayer.g_address();
    let mut out = Vec::new();
    for (tx_hash, events) in grouped {
        let Some(first) = events.first() else {
            continue;
        };
        let ledger = first.ledger;
        let created_at = first.closed_at.clone();
        let Some(parsed) =
            pick_best_event_summary(&events, c_address, relayer_g, factory_id, pulse_id)
        else {
            continue;
        };
        out.push(parsed_to_item(
            tx_hash,
            Some(ledger),
            ApprovalStatus::ApprovedSettled,
            created_at,
            parsed,
        ));
    }
    out
}

fn activity_log_to_item(row: ActivityLogRow) -> Option<WalletActivityItem> {
    let tx_hash = row.tx_hash?.to_ascii_lowercase();
    let meta: serde_json::Value =
        serde_json::from_str(&row.metadata_json).unwrap_or_else(|_| json!({}));
    let amount = row
        .amount_stroops
        .as_deref()
        .and_then(|s| s.parse::<StroopAmount>().ok())
        .unwrap_or(StroopAmount(0));
    let ledger = meta
        .get("ledger")
        .and_then(serde_json::Value::as_u64)
        .and_then(|n| u32::try_from(n).ok());
    let asset_sac = meta
        .get("asset_sac")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned);
    let symbol = meta
        .get("symbol")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
        .or_else(|| {
            asset_sac
                .as_deref()
                .and_then(known_symbol)
                .map(str::to_owned)
        });
    let contract_id = meta
        .get("contract_id")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned);
    let method = meta
        .get("method")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned);
    let counterparty = meta
        .get("counterparty")
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned);

    let (kind, direction, source, summary) = match row.action.as_str() {
        "deploy" => (
            WalletActivityKind::Deploy,
            ActivityDirection::SelfAction,
            ActivitySource::OnChain,
            "Activated Smart Account".to_owned(),
        ),
        "faucet" => (
            WalletActivityKind::Faucet,
            ActivityDirection::In,
            ActivitySource::Faucet,
            format!(
                "Received {} XLM from Testnet faucet",
                format_display_amount(amount.as_i128())
            ),
        ),
        "sponsored_tx" => {
            let k = meta
                .get("kind")
                .and_then(|v| serde_json::from_value::<WalletActivityKind>(v.clone()).ok())
                .unwrap_or(WalletActivityKind::ContractCall);
            let d = meta
                .get("direction")
                .and_then(|v| serde_json::from_value::<ActivityDirection>(v.clone()).ok())
                .unwrap_or(ActivityDirection::Out);
            let s = meta
                .get("summary")
                .and_then(serde_json::Value::as_str)
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| "Submitted Soroban transaction".to_owned());
            (k, d, ActivitySource::OnChain, s)
        }
        _ => return None,
    };

    Some(WalletActivityItem {
        id: format!("tx_{tx_hash}"),
        kind,
        direction,
        source,
        status: ApprovalStatus::ApprovedSettled,
        summary,
        amount_stroops: amount,
        asset_sac,
        symbol,
        contract_id,
        method,
        counterparty,
        tx_hash: Some(tx_hash),
        ledger,
        approval_id: None,
        on_chain: true,
        created_at: row.created_at,
    })
}

fn approval_to_item(a: ApprovalRecord) -> WalletActivityItem {
    let kind = match a.kind {
        turq_types::ApprovalKind::Transfer => WalletActivityKind::Transfer,
        turq_types::ApprovalKind::ContractCall => WalletActivityKind::ContractCall,
    };
    let asset_sac = if known_symbol(&a.asset_or_contract).is_some()
        || matches!(a.kind, turq_types::ApprovalKind::Transfer)
    {
        Some(a.asset_or_contract.clone())
    } else {
        None
    };
    let symbol = known_symbol(&a.asset_or_contract).map(str::to_owned);
    WalletActivityItem {
        id: a.approval_id.clone(),
        kind,
        direction: ActivityDirection::Out,
        source: ActivitySource::AiAssistant,
        status: a.status,
        summary: a.summary,
        amount_stroops: a.amount_stroops,
        asset_sac,
        symbol,
        contract_id: Some(a.asset_or_contract),
        method: Some(a.method),
        counterparty: a.recipient,
        tx_hash: a.tx_hash.map(|h| h.to_ascii_lowercase()),
        ledger: None,
        approval_id: Some(a.approval_id),
        on_chain: false,
        created_at: if a.updated_at.is_empty() {
            a.created_at
        } else {
            a.updated_at
        },
    }
}

/// Fetches unified blockchain-first, server-enriched wallet Activity for `c_address`.
pub async fn fetch_wallet_activity(
    state: &AppState,
    c_address: &str,
    limit: usize,
) -> Result<Vec<WalletActivityItem>, AppError> {
    let capped = limit.clamp(1, 100);
    let factory_id = state.relayer.current_factory_id().await.ok().flatten();
    let pulse_id = state.relayer.current_pulse_id().await.ok().flatten();

    let (indexer_items, rpc_items, approvals_res, logs_res) = tokio::join!(
        fetch_stellar_expert_items(
            state.config.stellar_expert_api_url.as_deref(),
            c_address,
            state.relayer.g_address(),
            factory_id.as_deref(),
            pulse_id.as_deref(),
            capped,
        ),
        fetch_rpc_event_items(
            state,
            c_address,
            factory_id.as_deref(),
            pulse_id.as_deref(),
            capped,
        ),
        state
            .db
            .list_approvals_for_wallet(c_address, None, capped as u32),
        state
            .db
            .list_activity_log_for_wallet(c_address, capped as u32),
    );

    let approvals = approvals_res.unwrap_or_default();
    let logs = logs_res.unwrap_or_default();

    let mut by_tx_hash: HashMap<String, WalletActivityItem> = HashMap::new();
    let mut non_tx_items: Vec<WalletActivityItem> = Vec::new();

    // 1. StellarExpert full history (canonical timestamps and ledger seq).
    for item in indexer_items {
        if let Some(ref h) = item.tx_hash {
            by_tx_hash.entry(h.clone()).or_insert(item);
        }
    }

    // 2. Soroban RPC recent getEvents (zero-lag coverage before indexer catches up).
    for item in rpc_items {
        if let Some(ref h) = item.tx_hash {
            by_tx_hash.entry(h.clone()).or_insert(item);
        }
    }

    // 3. Server activity_log (just-settled txs if RPC/indexer haven't surfaced them yet).
    for row in logs {
        if let Some(item) = activity_log_to_item(row) {
            if let Some(ref h) = item.tx_hash {
                by_tx_hash.entry(h.clone()).or_insert(item);
            }
        }
    }

    // 4. AI Assistant approval requests (enrich matching tx_hash or include off-chain items).
    for approval in approvals {
        let tx_key = approval.tx_hash.as_deref().map(str::to_ascii_lowercase);
        if let Some(key) = tx_key {
            if let Some(existing) = by_tx_hash.get_mut(&key) {
                existing.source = ActivitySource::AiAssistant;
                existing.approval_id = Some(approval.approval_id);
                if !approval.summary.trim().is_empty() {
                    existing.summary = approval.summary;
                }
                continue;
            }
        }
        non_tx_items.push(approval_to_item(approval));
    }

    let mut merged: Vec<WalletActivityItem> = by_tx_hash.into_values().collect();
    merged.extend(non_tx_items);

    merged.sort_by(|a, b| {
        let ts_a = DateTime::parse_from_rfc3339(&a.created_at)
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(0);
        let ts_b = DateTime::parse_from_rfc3339(&b.created_at)
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(0);
        ts_b.cmp(&ts_a)
            .then_with(|| b.ledger.unwrap_or(0).cmp(&a.ledger.unwrap_or(0)))
            .then_with(|| b.id.cmp(&a.id))
    });
    merged.truncate(capped);

    Ok(merged)
}
