//! Classic Stellar `G...` account quantum exposure & regulated-asset auditor.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use futures::stream::{self, StreamExt};
use reqwest::StatusCode;
use serde::Deserialize;
use stellar_xdr::ScVal;
use turq_types::{
    classify_exposure_tier, compute_xlm_reserve_stroops, validate_g_address, AssetAuditEntry,
    AssetFlags, BlockingReasonDetail, ClassicAuditReport, ExposureTier, StroopAmount,
    ThresholdsSummary, STELLAR_TESTNET_CAIP2, STROOPS_PER_UNIT,
};

use crate::{
    error::AppError,
    stellar_rpc::StellarRpcClient,
    tx_builder::{
        build_invoke_contract_envelope_b64, classic_asset_from_parts, decode_scval_b64,
        derive_sac_address, sc_address_to_strkey,
    },
};

const FLAG_CACHE_TTL: Duration = Duration::from_secs(300);
const FLAG_CACHE_MAX_ENTRIES: usize = 256;
pub(crate) const MAX_CONCURRENT_ISSUER_FETCHES: usize = 8;

#[derive(Debug, Deserialize)]
struct HorizonAccountResponse {
    subentry_count: u32,
    #[serde(default)]
    num_sponsoring: u32,
    #[serde(default)]
    num_sponsored: u32,
    thresholds: HorizonThresholds,
    #[serde(default)]
    flags: HorizonAccountFlags,
    signers: Vec<HorizonSigner>,
    balances: Vec<HorizonBalance>,
}

#[derive(Debug, Deserialize)]
struct HorizonThresholds {
    low_threshold: u32,
    med_threshold: u32,
    high_threshold: u32,
}

#[derive(Debug, Default, Deserialize)]
struct HorizonAccountFlags {
    #[serde(default)]
    auth_required: bool,
    #[serde(default)]
    auth_revocable: bool,
    #[serde(default)]
    auth_immutable: bool,
    #[serde(default)]
    auth_clawback_enabled: bool,
}

#[derive(Debug, Deserialize)]
struct HorizonSigner {
    key: String,
    weight: u32,
    #[serde(rename = "type")]
    signer_type: String,
}

#[derive(Debug, Deserialize)]
struct HorizonBalance {
    asset_type: String,
    asset_code: Option<String>,
    asset_issuer: Option<String>,
    balance: String,
    #[serde(default)]
    selling_liabilities: Option<String>,
    #[serde(default)]
    is_authorized: Option<bool>,
    #[serde(default)]
    is_clawback_enabled: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct HorizonTransactionsPage {
    #[serde(rename = "_embedded")]
    embedded: HorizonTransactionsEmbedded,
}

#[derive(Debug, Deserialize)]
struct HorizonTransactionsEmbedded {
    records: Vec<HorizonTransactionRecord>,
}

#[derive(Debug, Deserialize)]
struct HorizonTransactionRecord {
    source_account: String,
    #[serde(default)]
    successful: bool,
}

#[derive(Debug, Clone)]
struct CachedIssuerFlags {
    flags: AssetFlags,
    fetched_at: Instant,
}

struct ParsedTrustline<'a> {
    code: &'a str,
    issuer: &'a str,
    sac_address: String,
    balance_stroops: StroopAmount,
    selling_liabilities: StroopAmount,
    trustline_authorized: bool,
    balance_clawback_enabled: bool,
}

/// Audits classic Stellar `G...` accounts via Horizon and Soroban RPC.
#[derive(Clone, Debug)]
pub struct ClassicAuditor {
    http: reqwest::Client,
    horizon_url: String,
    network_passphrase: String,
    rpc: StellarRpcClient,
    issuer_cache: Arc<Mutex<HashMap<String, CachedIssuerFlags>>>,
    sac_flags_cache: Arc<Mutex<HashMap<String, CachedIssuerFlags>>>,
}

impl ClassicAuditor {
    /// Creates a new `ClassicAuditor` targeting the given Horizon and Soroban RPC endpoints.
    pub fn new(
        horizon_url: String,
        network_passphrase: String,
        rpc: StellarRpcClient,
    ) -> Result<Self, AppError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| {
                AppError::Internal(format!("failed to create auditor HTTP client: {e}"))
            })?;
        Ok(Self {
            http,
            horizon_url: horizon_url.trim_end_matches('/').to_owned(),
            network_passphrase,
            rpc,
            issuer_cache: Arc::new(Mutex::new(HashMap::new())),
            sac_flags_cache: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    /// Queries an asset SAC and issuer flags to detect whether an asset enforces classic compliance flags.
    pub async fn is_sac_regulated_asset(
        &self,
        caller_g_address: &str,
        sac_c_address: &str,
    ) -> bool {
        if let Ok(cache) = self.sac_flags_cache.lock() {
            if let Some(entry) = cache.get(sac_c_address) {
                if entry.fetched_at.elapsed() < FLAG_CACHE_TTL {
                    return has_regulated_flags(entry.flags);
                }
            }
        }

        let Ok(sim_tx) = build_invoke_contract_envelope_b64(
            caller_g_address,
            1,
            sac_c_address,
            "admin",
            Vec::new(),
            Vec::new(),
            100,
        ) else {
            return false;
        };
        let Ok(sim) = self
            .rpc
            .simulate_transaction(&sim_tx, Some("record"), false)
            .await
        else {
            return false;
        };
        if sim.error.is_some() {
            return false;
        }
        let Some(first) = sim.results.and_then(|r| r.into_iter().next()) else {
            return false;
        };
        let Ok(val) = decode_scval_b64(&first.xdr) else {
            return false;
        };
        let issuer = match val {
            ScVal::Address(addr) => match sc_address_to_strkey(&addr) {
                Some(issuer) if issuer.starts_with('G') => issuer,
                _ => {
                    insert_cached_flags(
                        &self.sac_flags_cache,
                        sac_c_address.to_owned(),
                        AssetFlags::default(),
                    );
                    return false;
                }
            },
            _ => {
                insert_cached_flags(
                    &self.sac_flags_cache,
                    sac_c_address.to_owned(),
                    AssetFlags::default(),
                );
                return false;
            }
        };
        let Ok(flags) = self.fetch_issuer_flags(&issuer).await else {
            return false;
        };
        insert_cached_flags(&self.sac_flags_cache, sac_c_address.to_owned(), flags);
        has_regulated_flags(flags)
    }

    /// Performs a full quantum-exposure and asset migration audit of `g_address`.
    pub async fn audit(&self, g_address: &str) -> Result<ClassicAuditReport, AppError> {
        validate_g_address(g_address)?;
        let acct_url = format!("{}/accounts/{g_address}", self.horizon_url);
        let (acct_res, txs_res) = tokio::join!(
            self.http.get(&acct_url).send(),
            self.count_recent_outbound_txs(g_address),
        );
        let resp = acct_res
            .map_err(|e| AppError::UpstreamRpc(format!("Horizon account query failed: {e}")))?;

        if resp.status() == StatusCode::NOT_FOUND {
            return Ok(ClassicAuditReport {
                g_address: g_address.to_owned(),
                network: STELLAR_TESTNET_CAIP2.to_owned(),
                exposure_tier: ExposureTier::Unfunded,
                quantum_vulnerable: false,
                master_key_weight: 0,
                thresholds: ThresholdsSummary {
                    low: 0,
                    med: 0,
                    high: 0,
                },
                ed25519_signers_count: 0,
                outbound_tx_count_sampled: 0,
                xlm_balance_stroops: StroopAmount::ZERO,
                xlm_reserve_stroops: StroopAmount::ZERO,
                xlm_migratable_stroops: StroopAmount::ZERO,
                assets: Vec::new(),
                recommended_action: build_recommendation(
                    ExposureTier::Unfunded,
                    StroopAmount::ZERO,
                    &[],
                ),
                recommended_action_plain: build_plain_recommendation(
                    ExposureTier::Unfunded,
                    StroopAmount::ZERO,
                    &[],
                ),
            });
        }

        if !resp.status().is_success() {
            return Err(AppError::UpstreamRpc(format!(
                "Horizon account lookup returned HTTP {}",
                resp.status()
            )));
        }

        let account: HorizonAccountResponse = resp
            .json()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("invalid Horizon account JSON: {e}")))?;

        let thresholds = ThresholdsSummary {
            low: account.thresholds.low_threshold,
            med: account.thresholds.med_threshold,
            high: account.thresholds.high_threshold,
        };

        let mut master_key_weight = 0_u32;
        let mut ed25519_signers_count = 0_u32;
        let mut max_possible_ed25519_weight = 0_u32;
        for signer in &account.signers {
            if signer.signer_type == "ed25519_public_key" && signer.weight > 0 {
                ed25519_signers_count = ed25519_signers_count.saturating_add(1);
                max_possible_ed25519_weight =
                    max_possible_ed25519_weight.saturating_add(signer.weight);
                if signer.key == g_address {
                    master_key_weight = signer.weight;
                }
            }
        }

        let outbound_tx_count_sampled = txs_res?;
        let exposure_tier = classify_exposure_tier(
            true,
            master_key_weight,
            ed25519_signers_count,
            max_possible_ed25519_weight,
            thresholds,
            outbound_tx_count_sampled,
        );
        let quantum_vulnerable = matches!(
            exposure_tier,
            ExposureTier::ExposedActiveEd25519
                | ExposureTier::ExposedMultisigEd25519
                | ExposureTier::DormantStrkeyPublic
        );

        let xlm_reserve_stroops = compute_xlm_reserve_stroops(
            account.subentry_count,
            account.num_sponsoring,
            account.num_sponsored,
        );

        let mut xlm_balance_stroops = StroopAmount::ZERO;
        let mut xlm_selling_liabilities = StroopAmount::ZERO;
        let mut parsed_trustlines = Vec::new();

        for bal in &account.balances {
            if bal.asset_type == "native" {
                xlm_balance_stroops = StroopAmount::parse_units_7(&bal.balance).map_err(|e| {
                    AppError::UpstreamRpc(format!("invalid Horizon XLM balance: {e}"))
                })?;
                if let Some(liab) = bal.selling_liabilities.as_deref() {
                    xlm_selling_liabilities =
                        StroopAmount::parse_units_7(liab).unwrap_or(StroopAmount::ZERO);
                }
                continue;
            }
            if bal.asset_type == "liquidity_pool_shares" {
                continue;
            }

            let (Some(code), Some(issuer)) =
                (bal.asset_code.as_deref(), bal.asset_issuer.as_deref())
            else {
                continue;
            };
            if code.is_empty() || issuer.is_empty() {
                continue;
            }

            let balance_stroops =
                StroopAmount::parse_units_7(&bal.balance).unwrap_or(StroopAmount::ZERO);
            let selling_liabilities = bal
                .selling_liabilities
                .as_deref()
                .and_then(|s| StroopAmount::parse_units_7(s).ok())
                .unwrap_or(StroopAmount::ZERO);

            let classic_asset =
                classic_asset_from_parts(&bal.asset_type, Some(code), Some(issuer))?;
            let sac_address = derive_sac_address(&self.network_passphrase, &classic_asset)?;

            parsed_trustlines.push(ParsedTrustline {
                code,
                issuer,
                sac_address,
                balance_stroops,
                selling_liabilities,
                trustline_authorized: bal.is_authorized.unwrap_or(true),
                balance_clawback_enabled: bal.is_clawback_enabled.unwrap_or(false),
            });
        }

        let mut issuer_flags_map: HashMap<String, AssetFlags> = HashMap::new();
        let mut uncached_issuers = Vec::new();
        {
            let cache = self.issuer_cache.lock().ok();
            let mut seen_issuers = HashSet::new();
            for tl in &parsed_trustlines {
                if !seen_issuers.insert(tl.issuer) {
                    continue;
                }
                if let Some(entry) = cache
                    .as_ref()
                    .and_then(|guard| guard.get(tl.issuer))
                    .filter(|entry| entry.fetched_at.elapsed() < FLAG_CACHE_TTL)
                {
                    issuer_flags_map.insert(tl.issuer.to_owned(), entry.flags);
                } else {
                    uncached_issuers.push(tl.issuer.to_owned());
                }
            }
        }

        let sac_addresses: Vec<String> = parsed_trustlines
            .iter()
            .map(|tl| tl.sac_address.clone())
            .collect();

        let (sac_deployed_map, fetched_issuers) = tokio::join!(
            self.rpc.are_contracts_deployed(&sac_addresses),
            stream::iter(uncached_issuers)
                .map(|issuer| async move {
                    let flags = self.fetch_issuer_flags(&issuer).await.unwrap_or_default();
                    (issuer, flags)
                })
                .buffer_unordered(MAX_CONCURRENT_ISSUER_FETCHES)
                .collect::<Vec<_>>(),
        );

        for (issuer, flags) in fetched_issuers {
            issuer_flags_map.insert(issuer, flags);
        }

        let mut assets = Vec::with_capacity(parsed_trustlines.len());
        for tl in parsed_trustlines {
            let sac_deployed = sac_deployed_map
                .get(&tl.sac_address)
                .copied()
                .unwrap_or(false);
            let issuer_flags = issuer_flags_map.get(tl.issuer).copied().unwrap_or_default();
            let clawback = tl.balance_clawback_enabled || issuer_flags.auth_clawback_enabled;
            let flags = AssetFlags {
                auth_required: issuer_flags.auth_required,
                auth_revocable: issuer_flags.auth_revocable,
                auth_clawback_enabled: clawback,
                auth_immutable: issuer_flags.auth_immutable,
            };

            let mut blocking_reasons = Vec::new();
            let mut blocking_reason_details = Vec::new();
            if !tl.trustline_authorized {
                push_blocking_reason(
                    &mut blocking_reasons,
                    &mut blocking_reason_details,
                    "TRUSTLINE_FROZEN",
                );
            }
            if flags.auth_clawback_enabled {
                push_blocking_reason(
                    &mut blocking_reasons,
                    &mut blocking_reason_details,
                    "CLAWBACK_ENABLED",
                );
            }
            if flags.auth_required {
                push_blocking_reason(
                    &mut blocking_reasons,
                    &mut blocking_reason_details,
                    "AUTH_REQUIRED",
                );
            }
            if tl.selling_liabilities.as_i128() > 0 {
                push_blocking_reason(
                    &mut blocking_reasons,
                    &mut blocking_reason_details,
                    "LIABILITIES_LOCKED",
                );
            }
            if !sac_deployed {
                push_blocking_reason(
                    &mut blocking_reasons,
                    &mut blocking_reason_details,
                    "SAC_NOT_DEPLOYED",
                );
            }

            let migratable_stroops = if !tl.trustline_authorized || flags.auth_required {
                StroopAmount::ZERO
            } else {
                let raw = tl.balance_stroops.as_i128() - tl.selling_liabilities.as_i128();
                StroopAmount(raw.max(0))
            };

            insert_cached_flags(&self.sac_flags_cache, tl.sac_address.clone(), flags);

            assets.push(AssetAuditEntry {
                code: tl.code.to_owned(),
                issuer: tl.issuer.to_owned(),
                sac_address: tl.sac_address,
                sac_deployed,
                balance_stroops: tl.balance_stroops,
                migratable_stroops,
                flags,
                trustline_authorized: tl.trustline_authorized,
                blocking_reasons,
                blocking_reason_details,
            });
        }

        let xlm_locked = xlm_reserve_stroops
            .as_i128()
            .saturating_add(xlm_selling_liabilities.as_i128());
        let xlm_migratable = (xlm_balance_stroops.as_i128() - xlm_locked).max(0);
        let xlm_migratable_stroops = StroopAmount(xlm_migratable);

        let recommended_action =
            build_recommendation(exposure_tier, xlm_migratable_stroops, &assets);
        let recommended_action_plain =
            build_plain_recommendation(exposure_tier, xlm_migratable_stroops, &assets);

        Ok(ClassicAuditReport {
            g_address: g_address.to_owned(),
            network: STELLAR_TESTNET_CAIP2.to_owned(),
            exposure_tier,
            quantum_vulnerable,
            master_key_weight,
            thresholds,
            ed25519_signers_count,
            outbound_tx_count_sampled,
            xlm_balance_stroops,
            xlm_reserve_stroops,
            xlm_migratable_stroops,
            assets,
            recommended_action,
            recommended_action_plain,
        })
    }

    async fn count_recent_outbound_txs(&self, g_address: &str) -> Result<u32, AppError> {
        let url = format!(
            "{}/accounts/{g_address}/transactions?limit=10&order=desc",
            self.horizon_url
        );
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("Horizon tx query failed: {e}")))?;
        if !resp.status().is_success() {
            return Ok(0);
        }
        let page: HorizonTransactionsPage = resp
            .json()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("invalid Horizon tx JSON: {e}")))?;

        let count = page
            .embedded
            .records
            .iter()
            .filter(|r| r.source_account == g_address && r.successful)
            .count();
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    async fn fetch_issuer_flags(&self, issuer: &str) -> Result<AssetFlags, AppError> {
        if let Ok(cache) = self.issuer_cache.lock() {
            if let Some(entry) = cache.get(issuer) {
                if entry.fetched_at.elapsed() < FLAG_CACHE_TTL {
                    return Ok(entry.flags);
                }
            }
        }

        let url = format!("{}/accounts/{issuer}", self.horizon_url);
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("Horizon issuer lookup failed: {e}")))?;
        if !resp.status().is_success() {
            return Ok(AssetFlags::default());
        }
        let acct: HorizonAccountResponse = resp
            .json()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("invalid issuer Horizon JSON: {e}")))?;

        let flags = AssetFlags {
            auth_required: acct.flags.auth_required,
            auth_revocable: acct.flags.auth_revocable,
            auth_clawback_enabled: acct.flags.auth_clawback_enabled,
            auth_immutable: acct.flags.auth_immutable,
        };
        insert_cached_flags(&self.issuer_cache, issuer.to_owned(), flags);
        Ok(flags)
    }
}

fn has_regulated_flags(flags: AssetFlags) -> bool {
    flags.auth_required || flags.auth_revocable || flags.auth_clawback_enabled
}

fn insert_cached_flags(
    cache: &Mutex<HashMap<String, CachedIssuerFlags>>,
    key: String,
    flags: AssetFlags,
) {
    let Ok(mut guard) = cache.lock() else {
        return;
    };
    let now = Instant::now();
    if guard.len() >= FLAG_CACHE_MAX_ENTRIES && !guard.contains_key(&key) {
        guard.retain(|_, v| now.saturating_duration_since(v.fetched_at) < FLAG_CACHE_TTL);
        if guard.len() >= FLAG_CACHE_MAX_ENTRIES {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }
    }
    guard.insert(
        key,
        CachedIssuerFlags {
            flags,
            fetched_at: now,
        },
    );
}

fn build_recommendation(
    tier: ExposureTier,
    xlm_migratable: StroopAmount,
    assets: &[AssetAuditEntry],
) -> String {
    let has_regulated_blockers = assets.iter().any(|a| {
        a.blocking_reasons
            .iter()
            .any(|r| r == "TRUSTLINE_FROZEN" || r == "AUTH_REQUIRED" || r == "CLAWBACK_ENABLED")
    });

    match tier {
        ExposureTier::ExposedActiveEd25519 => {
            if has_regulated_blockers {
                format!(
                    "CRITICAL: Ed25519 public key is already exposed on-chain. Sweep {} XLM immediately to your ML-DSA-65 Turq Smart Account, and review issuer compliance blockers before migrating restricted assets.",
                    xlm_migratable.format_units_7()
                )
            } else {
                format!(
                    "CRITICAL: Ed25519 public key is exposed in historical Stellar transactions. Migrate {} XLM and eligible SAC balances to your post-quantum Turq Smart Account.",
                    xlm_migratable.format_units_7()
                )
            }
        }
        ExposureTier::ExposedMultisigEd25519 => format!(
            "HIGH: Multisig Ed25519 signers are quantum-vulnerable. Coordinate signer approval to sweep {} XLM to a Turq ML-DSA-65 Smart Account.",
            xlm_migratable.format_units_7()
        ),
        ExposureTier::DormantStrkeyPublic => format!(
            "MODERATE: Account has zero outbound transactions, though the G... StrKey already encodes the raw Ed25519 public key. Migrate {} XLM to post-quantum custody.",
            xlm_migratable.format_units_7()
        ),
        ExposureTier::LockedIssuerOrContractManaged => {
            "INFO: Account weights are locked below threshold (issuer/escrow/contract-managed); no classical Ed25519 spend key is active.".to_owned()
        }
        ExposureTier::Unfunded => {
            "INFO: Account is unfunded on ledger. Create and fund a Turq Smart Account (C...) directly instead of initializing an Ed25519 G... keypair.".to_owned()
        }
    }
}

fn push_blocking_reason(
    codes: &mut Vec<String>,
    details: &mut Vec<BlockingReasonDetail>,
    code: &'static str,
) {
    codes.push(code.to_owned());
    details.push(BlockingReasonDetail {
        code: code.to_owned(),
        message: blocking_reason_plain_message(code).to_owned(),
    });
}

fn blocking_reason_plain_message(code: &str) -> &'static str {
    match code {
        "TRUSTLINE_FROZEN" => {
            "This token balance is currently frozen by its issuer and cannot be moved."
        }
        "CLAWBACK_ENABLED" => {
            "The issuer can reclaim this token, so review issuer rules before moving it."
        }
        "AUTH_REQUIRED" => {
            "The issuer must approve your Turq wallet before you can move this token."
        }
        "LIABILITIES_LOCKED" => {
            "Part of this balance is locked in open offers and cannot be moved until those offers are cancelled."
        }
        "SAC_NOT_DEPLOYED" => {
            "This token is not yet set up for smart-wallet transfers on this network."
        }
        _ => "This token has a transfer restriction set by its issuer.",
    }
}

fn format_whole_with_commas(whole: u128) -> String {
    let digits = whole.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (digits.len() - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn format_friendly_xlm(amount: StroopAmount) -> String {
    let sign = if amount.as_i128() < 0 { "-" } else { "" };
    let abs = amount.as_i128().unsigned_abs();
    let unit = STROOPS_PER_UNIT as u128;
    let whole = format_whole_with_commas(abs / unit);
    let frac = abs % unit;
    if frac == 0 {
        return format!("{sign}{whole}");
    }
    let frac_padded = format!("{frac:07}");
    let frac_trimmed = frac_padded.trim_end_matches('0');
    format!("{sign}{whole}.{frac_trimmed}")
}

fn build_plain_recommendation(
    tier: ExposureTier,
    xlm_migratable: StroopAmount,
    assets: &[AssetAuditEntry],
) -> String {
    let has_regulated_blockers = assets.iter().any(|a| {
        a.blocking_reasons
            .iter()
            .any(|r| r == "TRUSTLINE_FROZEN" || r == "AUTH_REQUIRED" || r == "CLAWBACK_ENABLED")
    });
    let has_xlm = xlm_migratable.as_i128() > 0;
    let formatted_xlm = format_friendly_xlm(xlm_migratable);

    match tier {
        ExposureTier::ExposedActiveEd25519 => {
            if has_regulated_blockers {
                if has_xlm {
                    format!(
                        "This account's signing key is already visible on Stellar. Move {formatted_xlm} XLM to your Turq wallet soon, and review the issuer restrictions below before moving restricted tokens."
                    )
                } else {
                    "This account's signing key is already visible on Stellar. Review the issuer restrictions below before moving any remaining tokens to your Turq wallet.".to_owned()
                }
            } else if has_xlm {
                format!(
                    "This account's signing key is already visible from past Stellar transactions. Move {formatted_xlm} XLM and any eligible tokens to your Turq wallet for stronger protection."
                )
            } else {
                "This account's signing key is already visible from past Stellar transactions. Move any eligible tokens to your Turq wallet for stronger protection.".to_owned()
            }
        }
        ExposureTier::ExposedMultisigEd25519 => {
            if has_xlm {
                format!(
                    "This shared account uses classic signing keys that are visible on Stellar. Coordinate with the other signers to move {formatted_xlm} XLM to your Turq wallet."
                )
            } else {
                "This shared account uses classic signing keys that are visible on Stellar. Coordinate with the other signers to move any eligible balances to your Turq wallet.".to_owned()
            }
        }
        ExposureTier::DormantStrkeyPublic => {
            if has_xlm {
                format!(
                    "This account has no recent outgoing transactions, so immediate risk is lower. You can move {formatted_xlm} XLM to your Turq wallet when ready."
                )
            } else {
                "This account has no recent outgoing transactions, so immediate risk is lower. No XLM above the minimum reserve is available to move right now.".to_owned()
            }
        }
        ExposureTier::LockedIssuerOrContractManaged => {
            "Classic signing is disabled on this account, so no funds can be moved with a classic key.".to_owned()
        }
        ExposureTier::Unfunded => {
            "This classic account has not been activated on Stellar yet. Fund your Turq wallet directly instead of activating an older account.".to_owned()
        }
    }
}
