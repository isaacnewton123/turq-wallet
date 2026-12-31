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
    db::{ActivityLogRow, ApprovalActivityRow},
    error::AppError,
    state::{short_addr, AppState},
    stellar_rpc::{GetEventsFilter, RpcEventItem},
    tx_builder::{
        contract_strkey, decode_scval_b64, sc_address_to_strkey, scval_to_i128,
        strkey_to_sc_address,
    },
    xdr_guard::{CLIENT_XDR_LIMITS, RPC_XDR_LIMITS},
};

const RPC_EVENT_LOOKBACK_LEDGERS: u32 = 500;
pub(crate) const INDEXER_TIMEOUT: Duration = Duration::from_secs(5);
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
    scval_to_i128(val).or_else(|| extract_map_i128(val, "amount"))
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

enum PulseAction {
    Deposit {
        token: Option<String>,
        raw_amount: i128,
    },
    Withdraw {
        token: Option<String>,
        raw_amount: i128,
    },
    Attest,
}

enum PolicyAction {
    SetFrozen(bool),
    SetMaxPerTx,
    RotateSigner,
}

fn build_pulse_activity(contract_id: &str, action: PulseAction) -> ParsedTxActivity {
    match action {
        PulseAction::Deposit { token, raw_amount } => {
            let amt = raw_amount.max(0);
            let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
            let label = token
                .as_deref()
                .map(|t| sac_asset_label(t, sym.as_deref()))
                .unwrap_or_else(|| "token".to_owned());
            ParsedTxActivity {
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
            }
        }
        PulseAction::Withdraw { token, raw_amount } => {
            let amt = raw_amount.max(0);
            let sym = token.as_deref().and_then(known_symbol).map(str::to_owned);
            let label = token
                .as_deref()
                .map(|t| sac_asset_label(t, sym.as_deref()))
                .unwrap_or_else(|| "token".to_owned());
            ParsedTxActivity {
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
            }
        }
        PulseAction::Attest => ParsedTxActivity {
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
        },
    }
}

fn build_deploy_activity(contract_id: &str) -> ParsedTxActivity {
    ParsedTxActivity {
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
    }
}

fn build_policy_activity(contract_id: &str, action: PolicyAction) -> ParsedTxActivity {
    let (method, summary) = match action {
        PolicyAction::SetFrozen(true) => ("set_frozen", "Paused wallet on-chain"),
        PolicyAction::SetFrozen(false) => ("set_frozen", "Unpaused wallet on-chain"),
        PolicyAction::SetMaxPerTx => ("set_max_per_tx", "Updated on-chain transfer limit"),
        PolicyAction::RotateSigner => ("rotate_signer", "Rotated ML-DSA-65 signer"),
    };
    ParsedTxActivity {
        kind: WalletActivityKind::Policy,
        direction: ActivityDirection::SelfAction,
        source: ActivitySource::OnChain,
        summary: summary.to_owned(),
        amount_stroops: StroopAmount(0),
        asset_sac: None,
        symbol: None,
        contract_id: Some(contract_id.to_owned()),
        method: Some(method.to_owned()),
        counterparty: None,
    }
}

fn classify_transfer(
    c_address: &str,
    relayer_g: &str,
    contract_id: &str,
    from: String,
    to: String,
    raw_amount: i128,
) -> Option<ParsedTxActivity> {
    let amount = raw_amount.max(0);
    let sym = known_symbol(contract_id).map(str::to_owned);
    let label = sac_asset_label(contract_id, sym.as_deref());

    if to == c_address && from == relayer_g && contract_id == NATIVE_XLM_SAC_TESTNET {
        return Some(ParsedTxActivity {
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
                format_display_amount(amount),
                short_addr(&from)
            ),
            amount_stroops: StroopAmount(amount),
            asset_sac: Some(contract_id.to_owned()),
            symbol: sym,
            contract_id: Some(contract_id.to_owned()),
            method: Some("transfer".to_owned()),
            counterparty: Some(from),
        });
    }
    if from == c_address {
        return Some(ParsedTxActivity {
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
            method: Some("transfer".to_owned()),
            counterparty: Some(to),
        });
    }
    None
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
                let raw_amount = args.get(2).and_then(scval_to_i128).unwrap_or(0);
                return build_pulse_activity(
                    contract_id,
                    PulseAction::Deposit { token, raw_amount },
                );
            }
            "withdraw" => {
                let token = args.get(1).and_then(scval_to_addr_string);
                let raw_amount = args.get(2).and_then(scval_to_i128).unwrap_or(0);
                return build_pulse_activity(
                    contract_id,
                    PulseAction::Withdraw { token, raw_amount },
                );
            }
            "attest" => {
                return build_pulse_activity(contract_id, PulseAction::Attest);
            }
            _ => {}
        }
    }

    if factory_id.is_some_and(|f| f == contract_id) && method == "deploy_account" {
        return build_deploy_activity(contract_id);
    }

    if contract_id == c_address {
        match method {
            "set_frozen" => {
                let frozen = matches!(args.first(), Some(ScVal::Bool(true)));
                return build_policy_activity(contract_id, PolicyAction::SetFrozen(frozen));
            }
            "set_max_per_tx" => {
                return build_policy_activity(contract_id, PolicyAction::SetMaxPerTx);
            }
            "rotate_signer" => {
                return build_policy_activity(contract_id, PolicyAction::RotateSigner);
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
            if let Some(parsed) =
                classify_transfer(c_address, relayer_g, contract_id, from, to, amt)
            {
                return parsed;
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
    let env = TransactionEnvelope::from_xdr_base64(signed_tx_xdr.trim(), CLIENT_XDR_LIMITS).ok()?;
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
    let Ok(res) = TransactionResult::from_xdr_base64(raw.trim(), RPC_XDR_LIMITS) else {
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
        return Some(build_deploy_activity(contract_id));
    }

    if contract_id == c_address {
        match topic0.as_str() {
            "freeze_toggled" | "FreezeToggled" => {
                let frozen = extract_map_bool(&ev.value, "frozen").unwrap_or(false);
                return Some(build_policy_activity(
                    contract_id,
                    PolicyAction::SetFrozen(frozen),
                ));
            }
            "policy_updated" | "PolicyUpdated" => {
                return Some(build_policy_activity(
                    contract_id,
                    PolicyAction::SetMaxPerTx,
                ));
            }
            "signer_rotated" | "SignerRotated" => {
                return Some(build_policy_activity(
                    contract_id,
                    PolicyAction::RotateSigner,
                ));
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
                    let raw_amount = extract_map_i128(&ev.value, "amount").unwrap_or(0);
                    return Some(build_pulse_activity(
                        contract_id,
                        PulseAction::Deposit { token, raw_amount },
                    ));
                }
                "withdrawn" | "Withdrawn" => {
                    let token = ev.topics.get(2).and_then(scval_to_addr_string);
                    let raw_amount = extract_map_i128(&ev.value, "amount").unwrap_or(0);
                    return Some(build_pulse_activity(
                        contract_id,
                        PulseAction::Withdraw { token, raw_amount },
                    ));
                }
                "attested" | "Attested" => {
                    return Some(build_pulse_activity(contract_id, PulseAction::Attest));
                }
                _ => {}
            }
        }
    }

    if topic0 == "transfer" && ev.topics.len() >= 3 {
        let from = scval_to_addr_string(&ev.topics[1])?;
        let to = scval_to_addr_string(&ev.topics[2])?;
        let amt = extract_transfer_amount(&ev.value)?;
        return classify_transfer(c_address, relayer_g, contract_id, from, to, amt);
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

fn resolve_stellar_expert_activity(
    from_body: Option<ParsedTxActivity>,
    decode_meta: impl FnOnce() -> Option<ParsedTxActivity>,
) -> Option<ParsedTxActivity> {
    match from_body {
        Some(body) if !body.summary.starts_with("Called ") => Some(body),
        Some(body) => match decode_meta() {
            // Prefer semantic event summaries over generic fallback invoke summaries.
            Some(meta) if !meta.summary.starts_with("Called ") => Some(meta),
            _ => Some(body),
        },
        None => decode_meta(),
    }
}

async fn fetch_stellar_expert_items(
    client: &reqwest::Client,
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
            .and_then(|b64| TransactionEnvelope::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok())
            .and_then(|env| {
                extract_invoke_from_envelope(&env, c_address, relayer_g, factory_id, pulse_id)
            });

        let Some(parsed) = resolve_stellar_expert_activity(from_body, || {
            rec.meta
                .as_deref()
                .and_then(|b64| TransactionMeta::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok())
                .and_then(|meta| {
                    let decoded: Vec<DecodedEvent> = extract_events_from_meta(&meta)
                        .into_iter()
                        .filter_map(|ev| {
                            decode_contract_event(ev, rec.ledger, &created_at, &rec.hash)
                        })
                        .collect();
                    pick_best_event_summary(&decoded, c_address, relayer_g, factory_id, pulse_id)
                })
        }) else {
            continue;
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

fn approval_to_item(a: ApprovalActivityRow) -> WalletActivityItem {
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
            &state.stellar_expert_http,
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
            .list_approval_activity_for_wallet(c_address, capped as u32),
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

#[cfg(test)]
mod tests {
    use super::*;
    use stellar_xdr::{Int128Parts, ScMapEntry};

    fn test_contract_addr(byte: u8) -> String {
        contract_strkey([byte; 32])
    }

    fn test_account_addr(byte: u8) -> String {
        stellar_strkey::ed25519::PublicKey([byte; 32])
            .to_string()
            .as_str()
            .to_owned()
    }

    fn addr_scval(addr: &str) -> ScVal {
        ScVal::Address(strkey_to_sc_address(addr).expect("valid strkey"))
    }

    fn sym_scval(name: &str) -> ScVal {
        ScVal::Symbol(ScSymbol(name.try_into().expect("valid symbol")))
    }

    fn i128_scval(v: i128) -> ScVal {
        ScVal::I128(Int128Parts {
            hi: (v >> 64) as i64,
            lo: v as u64,
        })
    }

    fn map_scval(entries: Vec<(&str, ScVal)>) -> ScVal {
        let map_entries: Vec<ScMapEntry> = entries
            .into_iter()
            .map(|(k, v)| ScMapEntry {
                key: sym_scval(k),
                val: v,
            })
            .collect();
        ScVal::Map(Some(ScMap(map_entries.try_into().expect("valid map"))))
    }

    fn decoded_event(contract_id: &str, topics: Vec<ScVal>, value: ScVal) -> DecodedEvent {
        DecodedEvent {
            contract_id: Some(contract_id.to_owned()),
            topics,
            value,
            ledger: 100,
            closed_at: "2026-01-01T00:00:00Z".to_owned(),
            tx_hash: "a".repeat(64),
        }
    }

    fn assert_parsed_eq(a: &ParsedTxActivity, b: &ParsedTxActivity) {
        assert_eq!(a.kind, b.kind, "kind mismatch");
        assert_eq!(a.direction, b.direction, "direction mismatch");
        assert_eq!(a.source, b.source, "source mismatch");
        assert_eq!(a.summary, b.summary, "summary mismatch");
        assert_eq!(
            a.amount_stroops, b.amount_stroops,
            "amount_stroops mismatch"
        );
        assert_eq!(a.asset_sac, b.asset_sac, "asset_sac mismatch");
        assert_eq!(a.symbol, b.symbol, "symbol mismatch");
        assert_eq!(a.contract_id, b.contract_id, "contract_id mismatch");
        assert_eq!(a.method, b.method, "method mismatch");
        assert_eq!(a.counterparty, b.counterparty, "counterparty mismatch");
    }

    #[test]
    fn parity_pulse_deposit_withdraw_attest() {
        let wallet = test_contract_addr(1);
        let relayer = test_account_addr(2);
        let factory = test_contract_addr(3);
        let pulse = test_contract_addr(4);

        // 1. Pulse deposit (USDC)
        let invoke_dep = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &pulse,
            "deposit",
            &[
                addr_scval(&wallet),
                addr_scval(USDC_SAC_TESTNET),
                i128_scval(25_000_000),
            ],
        );
        let ev_dep = parse_single_event(
            &decoded_event(
                &pulse,
                vec![
                    sym_scval("Deposited"),
                    addr_scval(&wallet),
                    addr_scval(USDC_SAC_TESTNET),
                ],
                map_scval(vec![("amount", i128_scval(25_000_000))]),
            ),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("pulse deposit event");
        assert_parsed_eq(&invoke_dep, &ev_dep);
        assert_eq!(invoke_dep.summary, "Deposited 2.5 USDC to TurqPulse");
        assert_eq!(invoke_dep.direction, ActivityDirection::Out);
        assert_eq!(invoke_dep.amount_stroops, StroopAmount(25_000_000));
        assert_eq!(invoke_dep.symbol.as_deref(), Some("USDC"));

        // 2. Pulse withdraw (unknown SAC -> "token")
        let custom_sac = test_contract_addr(9);
        let invoke_wd = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &pulse,
            "withdraw",
            &[
                addr_scval(&wallet),
                addr_scval(&custom_sac),
                i128_scval(10_000_000),
            ],
        );
        let ev_wd = parse_single_event(
            &decoded_event(
                &pulse,
                vec![
                    sym_scval("withdrawn"),
                    addr_scval(&wallet),
                    addr_scval(&custom_sac),
                ],
                map_scval(vec![("amount", i128_scval(10_000_000))]),
            ),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("pulse withdraw event");
        assert_parsed_eq(&invoke_wd, &ev_wd);
        assert_eq!(invoke_wd.summary, "Withdrew 1 token from TurqPulse");
        assert_eq!(invoke_wd.direction, ActivityDirection::In);
        assert_eq!(invoke_wd.symbol, None);

        // 3. Pulse attest
        let invoke_att = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &pulse,
            "attest",
            &[addr_scval(&wallet)],
        );
        let ev_att = parse_single_event(
            &decoded_event(
                &pulse,
                vec![sym_scval("Attested"), addr_scval(&wallet)],
                ScVal::Void,
            ),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("pulse attest event");
        assert_parsed_eq(&invoke_att, &ev_att);
        assert_eq!(invoke_att.summary, "Recorded TurqPulse attestation");
        assert_eq!(invoke_att.direction, ActivityDirection::SelfAction);
    }

    #[test]
    fn parity_factory_deploy_and_policy_actions() {
        let wallet = test_contract_addr(1);
        let other = test_contract_addr(8);
        let relayer = test_account_addr(2);
        let factory = test_contract_addr(3);
        let pulse = test_contract_addr(4);

        // 4. Factory deploy_account
        let invoke_deploy = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &factory,
            "deploy_account",
            &[],
        );
        let ev_deploy = parse_single_event(
            &decoded_event(
                &factory,
                vec![sym_scval("account_deployed"), addr_scval(&wallet)],
                ScVal::Void,
            ),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("deploy event");
        assert_parsed_eq(&invoke_deploy, &ev_deploy);
        assert_eq!(invoke_deploy.kind, WalletActivityKind::Deploy);
        assert_eq!(invoke_deploy.summary, "Activated Smart Account");

        // Deploy event for another wallet is ignored
        assert!(parse_single_event(
            &decoded_event(
                &factory,
                vec![sym_scval("account_deployed"), addr_scval(&other)],
                ScVal::Void,
            ),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .is_none());

        // 5. Policy set_frozen (true and false)
        for (frozen, expected_summary) in [
            (true, "Paused wallet on-chain"),
            (false, "Unpaused wallet on-chain"),
        ] {
            let invoke_freeze = summarize_invoke_contract(
                &wallet,
                &relayer,
                Some(&factory),
                Some(&pulse),
                &wallet,
                "set_frozen",
                &[ScVal::Bool(frozen)],
            );
            let ev_freeze = parse_single_event(
                &decoded_event(
                    &wallet,
                    vec![sym_scval("FreezeToggled")],
                    map_scval(vec![("frozen", ScVal::Bool(frozen))]),
                ),
                &wallet,
                &relayer,
                Some(&factory),
                Some(&pulse),
            )
            .expect("freeze event");
            assert_parsed_eq(&invoke_freeze, &ev_freeze);
            assert_eq!(invoke_freeze.kind, WalletActivityKind::Policy);
            assert_eq!(invoke_freeze.summary, expected_summary);
        }

        // 6. Policy set_max_per_tx
        let invoke_limit = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &wallet,
            "set_max_per_tx",
            &[i128_scval(50_000_000)],
        );
        let ev_limit = parse_single_event(
            &decoded_event(&wallet, vec![sym_scval("policy_updated")], ScVal::Void),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("policy_updated event");
        assert_parsed_eq(&invoke_limit, &ev_limit);
        assert_eq!(invoke_limit.summary, "Updated on-chain transfer limit");

        // 7. Policy rotate_signer
        let invoke_rot = summarize_invoke_contract(
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
            &wallet,
            "rotate_signer",
            &[],
        );
        let ev_rot = parse_single_event(
            &decoded_event(&wallet, vec![sym_scval("SignerRotated")], ScVal::Void),
            &wallet,
            &relayer,
            Some(&factory),
            Some(&pulse),
        )
        .expect("signer_rotated event");
        assert_parsed_eq(&invoke_rot, &ev_rot);
        assert_eq!(invoke_rot.summary, "Rotated ML-DSA-65 signer");
    }

    #[test]
    fn parity_transfers_faucet_self_negative_and_unrelated() {
        let wallet = test_contract_addr(1);
        let peer = test_contract_addr(5);
        let other = test_contract_addr(6);
        let relayer = test_account_addr(2);

        // 8a. Faucet transfer (relayer -> wallet on native XLM SAC)
        let invoke_faucet = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            &[
                addr_scval(&relayer),
                addr_scval(&wallet),
                i128_scval(100_000_000),
            ],
        );
        let ev_faucet = parse_single_event(
            &decoded_event(
                NATIVE_XLM_SAC_TESTNET,
                vec![
                    sym_scval("transfer"),
                    addr_scval(&relayer),
                    addr_scval(&wallet),
                ],
                i128_scval(100_000_000),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .expect("faucet event");
        assert_parsed_eq(&invoke_faucet, &ev_faucet);
        assert_eq!(invoke_faucet.kind, WalletActivityKind::Faucet);
        assert_eq!(invoke_faucet.source, ActivitySource::Faucet);
        assert_eq!(invoke_faucet.summary, "Received 10 XLM from Testnet faucet");

        // 8b. Incoming transfer
        let invoke_in = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            USDC_SAC_TESTNET,
            "transfer",
            &[
                addr_scval(&peer),
                addr_scval(&wallet),
                i128_scval(5_000_000),
            ],
        );
        let ev_in = parse_single_event(
            &decoded_event(
                USDC_SAC_TESTNET,
                vec![
                    sym_scval("transfer"),
                    addr_scval(&peer),
                    addr_scval(&wallet),
                ],
                i128_scval(5_000_000),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .expect("incoming transfer event");
        assert_parsed_eq(&invoke_in, &ev_in);
        assert_eq!(invoke_in.kind, WalletActivityKind::Transfer);
        assert_eq!(invoke_in.direction, ActivityDirection::In);
        assert_eq!(
            invoke_in.summary,
            format!("Received 0.5 USDC from {}", short_addr(&peer))
        );

        // 8c. Outgoing transfer
        let invoke_out = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            &[
                addr_scval(&wallet),
                addr_scval(&peer),
                i128_scval(20_000_000),
            ],
        );
        let ev_out = parse_single_event(
            &decoded_event(
                NATIVE_XLM_SAC_TESTNET,
                vec![
                    sym_scval("transfer"),
                    addr_scval(&wallet),
                    addr_scval(&peer),
                ],
                i128_scval(20_000_000),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .expect("outgoing transfer event");
        assert_parsed_eq(&invoke_out, &ev_out);
        assert_eq!(invoke_out.direction, ActivityDirection::Out);
        assert_eq!(
            invoke_out.summary,
            format!("Sent 2 XLM to {}", short_addr(&peer))
        );

        // Self-transfer classifies as incoming (to == c_address checked before from == c_address)
        let invoke_self = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            &[
                addr_scval(&wallet),
                addr_scval(&wallet),
                i128_scval(10_000_000),
            ],
        );
        let ev_self = parse_single_event(
            &decoded_event(
                NATIVE_XLM_SAC_TESTNET,
                vec![
                    sym_scval("transfer"),
                    addr_scval(&wallet),
                    addr_scval(&wallet),
                ],
                i128_scval(10_000_000),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .expect("self transfer event");
        assert_parsed_eq(&invoke_self, &ev_self);
        assert_eq!(invoke_self.direction, ActivityDirection::In);

        // Negative amount clamps to 0
        let invoke_neg = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            &[addr_scval(&wallet), addr_scval(&peer), i128_scval(-42)],
        );
        let ev_neg = parse_single_event(
            &decoded_event(
                NATIVE_XLM_SAC_TESTNET,
                vec![
                    sym_scval("transfer"),
                    addr_scval(&wallet),
                    addr_scval(&peer),
                ],
                i128_scval(-42),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .expect("negative amount event");
        assert_parsed_eq(&invoke_neg, &ev_neg);
        assert_eq!(invoke_neg.amount_stroops, StroopAmount(0));
        assert_eq!(
            invoke_neg.summary,
            format!("Sent 0 XLM to {}", short_addr(&peer))
        );

        // Unrelated transfer returns None from parse_single_event and falls back in summarize_invoke_contract
        assert!(parse_single_event(
            &decoded_event(
                NATIVE_XLM_SAC_TESTNET,
                vec![sym_scval("transfer"), addr_scval(&peer), addr_scval(&other)],
                i128_scval(10_000_000),
            ),
            &wallet,
            &relayer,
            None,
            None,
        )
        .is_none());
        let fallback = summarize_invoke_contract(
            &wallet,
            &relayer,
            None,
            None,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            &[
                addr_scval(&peer),
                addr_scval(&other),
                i128_scval(10_000_000),
            ],
        );
        assert_eq!(fallback.kind, WalletActivityKind::ContractCall);
        assert_eq!(
            fallback.summary,
            format!("Called transfer on {}", short_addr(NATIVE_XLM_SAC_TESTNET))
        );
    }

    #[test]
    fn extract_transfer_amount_supports_i128_and_map() {
        assert_eq!(extract_transfer_amount(&i128_scval(12345)), Some(12345));
        assert_eq!(
            extract_transfer_amount(&map_scval(vec![
                ("to_muxed_id", ScVal::U64(7)),
                ("amount", i128_scval(98765)),
            ])),
            Some(98765)
        );
        assert_eq!(
            extract_transfer_amount(&map_scval(vec![("other", i128_scval(1))])),
            None
        );
        assert_eq!(extract_transfer_amount(&ScVal::Void), None);
    }

    #[test]
    fn short_addr_formats_short_and_long_addresses() {
        assert_eq!(short_addr("SHORT"), "SHORT");
        assert_eq!(short_addr("123456789012"), "123456789012");
        assert_eq!(short_addr("1234567890123"), "12345...0123");
        let long = test_contract_addr(7);
        assert_eq!(
            short_addr(&long),
            format!("{}...{}", &long[..5], &long[long.len() - 4..])
        );
    }

    fn sample_parsed_activity(summary: &str) -> ParsedTxActivity {
        ParsedTxActivity {
            kind: WalletActivityKind::ContractCall,
            direction: ActivityDirection::Out,
            source: ActivitySource::OnChain,
            summary: summary.to_owned(),
            amount_stroops: StroopAmount(0),
            asset_sac: None,
            symbol: None,
            contract_id: None,
            method: None,
            counterparty: None,
        }
    }

    #[test]
    fn resolve_stellar_expert_activity_skips_meta_decode_for_semantic_body() {
        let body = sample_parsed_activity("Sent 2 XLM to CAAAA...AAAA");
        let mut meta_decode_calls = 0usize;

        let resolved = resolve_stellar_expert_activity(Some(body.clone()), || {
            meta_decode_calls += 1;
            Some(sample_parsed_activity("Should never be decoded"))
        })
        .expect("semantic body should resolve");

        assert_eq!(meta_decode_calls, 0);
        assert_parsed_eq(&resolved, &body);
    }

    #[test]
    fn resolve_stellar_expert_activity_decodes_meta_for_generic_body_and_preserves_precedence() {
        let generic_body = sample_parsed_activity("Called swap on CAAAA...AAAA");
        let semantic_meta = sample_parsed_activity("Received 5 USDC from CBBBB...BBBB");
        let generic_meta = sample_parsed_activity("Called fallback on CBBBB...BBBB");

        // Generic body + semantic meta -> decodes meta once and prefers semantic meta.
        let mut calls = 0usize;
        let resolved = resolve_stellar_expert_activity(Some(generic_body.clone()), || {
            calls += 1;
            Some(semantic_meta.clone())
        })
        .expect("should resolve to semantic meta");
        assert_eq!(calls, 1);
        assert_parsed_eq(&resolved, &semantic_meta);

        // Generic body + generic meta -> decodes meta once and keeps body.
        calls = 0;
        let resolved = resolve_stellar_expert_activity(Some(generic_body.clone()), || {
            calls += 1;
            Some(generic_meta)
        })
        .expect("should fall back to generic body");
        assert_eq!(calls, 1);
        assert_parsed_eq(&resolved, &generic_body);

        // Generic body + None meta (missing or malformed) -> decodes meta once and keeps body.
        calls = 0;
        let resolved = resolve_stellar_expert_activity(Some(generic_body.clone()), || {
            calls += 1;
            None
        })
        .expect("should fall back to generic body when meta is None");
        assert_eq!(calls, 1);
        assert_parsed_eq(&resolved, &generic_body);
    }

    #[test]
    fn resolve_stellar_expert_activity_decodes_meta_when_body_is_none() {
        let semantic_meta = sample_parsed_activity("Deposited 1 XLM to TurqPulse");
        let generic_meta = sample_parsed_activity("Called ping on CBBBB...BBBB");

        // None body + semantic meta -> decodes meta once and returns meta.
        let mut calls = 0usize;
        let resolved = resolve_stellar_expert_activity(None, || {
            calls += 1;
            Some(semantic_meta.clone())
        })
        .expect("should resolve from meta");
        assert_eq!(calls, 1);
        assert_parsed_eq(&resolved, &semantic_meta);

        // None body + generic meta -> decodes meta once and returns meta.
        calls = 0;
        let resolved = resolve_stellar_expert_activity(None, || {
            calls += 1;
            Some(generic_meta.clone())
        })
        .expect("should resolve generic meta when body is None");
        assert_eq!(calls, 1);
        assert_parsed_eq(&resolved, &generic_meta);

        // None body + None meta -> decodes meta once and returns None (record skipped).
        calls = 0;
        let resolved = resolve_stellar_expert_activity(None, || {
            calls += 1;
            None
        });
        assert_eq!(calls, 1);
        assert!(resolved.is_none());
    }

    #[test]
    fn benchmark_lazy_vs_eager_meta_decode_over_100_records() {
        use std::time::Instant;
        use stellar_xdr::{
            ContractEventV0, ContractId, ExtensionPoint, Hash, InvokeContractArgs,
            InvokeHostFunctionOp, LedgerEntryChanges, Memo, MuxedAccount, Operation,
            OperationMetaV2, Preconditions, ScString, SequenceNumber, Transaction, TransactionExt,
            TransactionMetaV4, TransactionV1Envelope, Uint256,
        };

        let wallet = test_contract_addr(1);
        let relayer = test_account_addr(2);
        let sender = test_account_addr(3);
        let sender_pk = stellar_strkey::ed25519::PublicKey::from_string(&sender).unwrap();
        let sac_cid = stellar_strkey::Contract::from_string(NATIVE_XLM_SAC_TESTNET).unwrap();

        let make_record = |idx: u32| -> StellarExpertTxRecord {
            let amount = 10_000_000i128 + i128::from(idx) * 1_000_000;
            let tx = Transaction {
                source_account: MuxedAccount::Ed25519(Uint256(sender_pk.0)),
                fee: 100,
                seq_num: SequenceNumber(i64::from(idx) + 1),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: vec![Operation {
                    source_account: None,
                    body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                        host_function: HostFunction::InvokeContract(InvokeContractArgs {
                            contract_address: strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).unwrap(),
                            function_name: "transfer".try_into().unwrap(),
                            args: vec![
                                addr_scval(&sender),
                                addr_scval(&wallet),
                                i128_scval(amount),
                            ]
                            .try_into()
                            .unwrap(),
                        }),
                        auth: Default::default(),
                    }),
                }]
                .try_into()
                .unwrap(),
                ext: TransactionExt::V0,
            };
            let body_b64 = TransactionEnvelope::Tx(TransactionV1Envelope {
                tx,
                signatures: Default::default(),
            })
            .to_xdr_base64(Limits::none())
            .unwrap();

            let ev = ContractEvent {
                ext: ExtensionPoint::V0,
                contract_id: Some(ContractId(Hash(sac_cid.0))),
                type_: ContractEventType::Contract,
                body: ContractEventBody::V0(ContractEventV0 {
                    topics: vec![
                        sym_scval("transfer"),
                        addr_scval(&sender),
                        addr_scval(&wallet),
                        ScVal::String(ScString("native".try_into().unwrap())),
                    ]
                    .try_into()
                    .unwrap(),
                    data: i128_scval(amount),
                }),
            };
            let meta_b64 = TransactionMeta::V4(TransactionMetaV4 {
                ext: ExtensionPoint::V0,
                tx_changes_before: LedgerEntryChanges::default(),
                operations: vec![OperationMetaV2 {
                    ext: ExtensionPoint::V0,
                    changes: LedgerEntryChanges::default(),
                    events: vec![ev.clone(), ev.clone(), ev].try_into().unwrap(),
                }]
                .try_into()
                .unwrap(),
                tx_changes_after: LedgerEntryChanges::default(),
                soroban_meta: None,
                events: Default::default(),
                diagnostic_events: Default::default(),
            })
            .to_xdr_base64(Limits::none())
            .unwrap();

            StellarExpertTxRecord {
                hash: format!("{idx:064x}"),
                ledger: 6_490_000 + idx,
                ts: 1_798_500_000 + i64::from(idx),
                body: Some(body_b64),
                meta: Some(meta_b64),
                result: None,
            }
        };

        let records: Vec<StellarExpertTxRecord> = (0..100).map(make_record).collect();
        let created_at = "2026-12-30T00:00:00+00:00";

        let parse_eager = || -> Vec<ParsedTxActivity> {
            records
                .iter()
                .filter_map(|rec| {
                    let from_body = rec
                        .body
                        .as_deref()
                        .and_then(|b64| {
                            TransactionEnvelope::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok()
                        })
                        .and_then(|env| {
                            extract_invoke_from_envelope(&env, &wallet, &relayer, None, None)
                        });
                    let from_meta = rec
                        .meta
                        .as_deref()
                        .and_then(|b64| {
                            TransactionMeta::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok()
                        })
                        .and_then(|meta| {
                            let decoded: Vec<DecodedEvent> = extract_events_from_meta(&meta)
                                .into_iter()
                                .filter_map(|ev| {
                                    decode_contract_event(ev, rec.ledger, created_at, &rec.hash)
                                })
                                .collect();
                            pick_best_event_summary(&decoded, &wallet, &relayer, None, None)
                        });
                    match (from_body, from_meta) {
                        (Some(body), Some(meta)) => {
                            if body.summary.starts_with("Called ")
                                && !meta.summary.starts_with("Called ")
                            {
                                Some(meta)
                            } else {
                                Some(body)
                            }
                        }
                        (Some(body), None) => Some(body),
                        (None, Some(meta)) => Some(meta),
                        (None, None) => None,
                    }
                })
                .collect()
        };

        let parse_lazy = || -> Vec<ParsedTxActivity> {
            records
                .iter()
                .filter_map(|rec| {
                    let from_body = rec
                        .body
                        .as_deref()
                        .and_then(|b64| {
                            TransactionEnvelope::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok()
                        })
                        .and_then(|env| {
                            extract_invoke_from_envelope(&env, &wallet, &relayer, None, None)
                        });
                    resolve_stellar_expert_activity(from_body, || {
                        rec.meta
                            .as_deref()
                            .and_then(|b64| {
                                TransactionMeta::from_xdr_base64(b64.trim(), RPC_XDR_LIMITS).ok()
                            })
                            .and_then(|meta| {
                                let decoded: Vec<DecodedEvent> = extract_events_from_meta(&meta)
                                    .into_iter()
                                    .filter_map(|ev| {
                                        decode_contract_event(ev, rec.ledger, created_at, &rec.hash)
                                    })
                                    .collect();
                                pick_best_event_summary(&decoded, &wallet, &relayer, None, None)
                            })
                    })
                })
                .collect()
        };

        let eager_out = parse_eager();
        let lazy_out = parse_lazy();
        assert_eq!(eager_out.len(), 100);
        assert_eq!(lazy_out.len(), 100);
        for (a, b) in eager_out.iter().zip(lazy_out.iter()) {
            assert_parsed_eq(a, b);
        }

        let rounds = 5usize;
        let mut eager_ms = Vec::with_capacity(rounds);
        let mut lazy_ms = Vec::with_capacity(rounds);
        for _ in 0..rounds {
            let start = Instant::now();
            let res = parse_eager();
            assert_eq!(res.len(), 100);
            eager_ms.push(start.elapsed().as_secs_f64() * 1000.0);

            let start = Instant::now();
            let res = parse_lazy();
            assert_eq!(res.len(), 100);
            lazy_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        eager_ms.sort_by(|a, b| a.total_cmp(b));
        lazy_ms.sort_by(|a, b| a.total_cmp(b));
        let eager_median = eager_ms[rounds / 2];
        let lazy_median = lazy_ms[rounds / 2];
        eprintln!(
            "stellar expert 100-record parse benchmark: eager_median={eager_median:.3} ms, lazy_median={lazy_median:.3} ms ({:.2}x faster)",
            eager_median / lazy_median
        );
        assert!(
            lazy_median < eager_median,
            "expected lazy decode ({lazy_median:.3} ms) to be faster than eager decode ({eager_median:.3} ms)"
        );
    }
}
