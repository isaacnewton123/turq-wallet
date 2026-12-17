//! Classic Stellar `G...` account quantum exposure & regulated-asset auditor.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use reqwest::StatusCode;
use serde::Deserialize;
use stellar_xdr::ScVal;
use tokio::sync::Mutex;
use turq_types::{
    classify_exposure_tier, compute_xlm_reserve_stroops, validate_g_address, AssetAuditEntry,
    AssetFlags, ClassicAuditReport, ExposureTier, StroopAmount, ThresholdsSummary,
    STELLAR_TESTNET_CAIP2,
};

use crate::{
    error::AppError,
    stellar_rpc::StellarRpcClient,
    tx_builder::{
        build_invoke_contract_envelope_b64, classic_asset_from_parts, decode_scval_b64,
        derive_sac_address, sc_address_to_strkey,
    },
};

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
        {
            let cache = self.sac_flags_cache.lock().await;
            if let Some(entry) = cache.get(sac_c_address) {
                if entry.fetched_at.elapsed() < Duration::from_secs(300) {
                    return entry.flags.auth_required
                        || entry.flags.auth_revocable
                        || entry.flags.auth_clawback_enabled;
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
        let Some(first) = sim.results.and_then(|r| r.into_iter().next()) else {
            return false;
        };
        let Ok(ScVal::Address(addr)) = decode_scval_b64(&first.xdr) else {
            return false;
        };
        let Some(issuer) = sc_address_to_strkey(&addr) else {
            return false;
        };
        if !issuer.starts_with('G') {
            return false;
        }
        let Ok(flags) = self.fetch_issuer_flags(&issuer).await else {
            return false;
        };
        let mut cache = self.sac_flags_cache.lock().await;
        cache.insert(
            sac_c_address.to_owned(),
            CachedIssuerFlags {
                flags,
                fetched_at: Instant::now(),
            },
        );
        flags.auth_required || flags.auth_revocable || flags.auth_clawback_enabled
    }

    /// Performs a full quantum-exposure and asset migration audit of `g_address`.
    pub async fn audit(&self, g_address: &str) -> Result<ClassicAuditReport, AppError> {
        validate_g_address(g_address)?;
        let acct_url = format!("{}/accounts/{g_address}", self.horizon_url);
        let resp = self
            .http
            .get(&acct_url)
            .send()
            .await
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
                recommended_action: "Account is unfunded on ledger. Create and fund a post-quantum Turq Smart Account (C...) directly instead of initializing an Ed25519 G... keypair.".to_owned(),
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

        let outbound_tx_count_sampled = self.count_recent_outbound_txs(g_address).await?;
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
        let mut assets = Vec::new();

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

            let code = bal.asset_code.clone().unwrap_or_default();
            let issuer = bal.asset_issuer.clone().unwrap_or_default();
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
                classic_asset_from_parts(&bal.asset_type, Some(&code), Some(&issuer))?;
            let sac_address = derive_sac_address(&self.network_passphrase, &classic_asset)?;
            let sac_deployed = self
                .rpc
                .is_contract_deployed(&sac_address)
                .await
                .unwrap_or(false);

            let issuer_flags = self.fetch_issuer_flags(&issuer).await.unwrap_or_default();
            let trustline_authorized = bal.is_authorized.unwrap_or(true);
            let clawback =
                bal.is_clawback_enabled.unwrap_or(false) || issuer_flags.auth_clawback_enabled;
            let flags = AssetFlags {
                auth_required: issuer_flags.auth_required,
                auth_revocable: issuer_flags.auth_revocable,
                auth_clawback_enabled: clawback,
                auth_immutable: issuer_flags.auth_immutable,
            };

            let mut blocking_reasons = Vec::new();
            if !trustline_authorized {
                blocking_reasons.push("TRUSTLINE_FROZEN".to_owned());
            }
            if flags.auth_clawback_enabled {
                blocking_reasons.push("CLAWBACK_ENABLED".to_owned());
            }
            if flags.auth_required {
                blocking_reasons.push("AUTH_REQUIRED".to_owned());
            }
            if selling_liabilities.as_i128() > 0 {
                blocking_reasons.push("LIABILITIES_LOCKED".to_owned());
            }
            if !sac_deployed {
                blocking_reasons.push("SAC_NOT_DEPLOYED".to_owned());
            }

            let migratable_stroops = if !trustline_authorized || flags.auth_required {
                StroopAmount::ZERO
            } else {
                let raw = balance_stroops.as_i128() - selling_liabilities.as_i128();
                StroopAmount(raw.max(0))
            };

            {
                let mut sac_cache = self.sac_flags_cache.lock().await;
                sac_cache.insert(
                    sac_address.clone(),
                    CachedIssuerFlags {
                        flags,
                        fetched_at: Instant::now(),
                    },
                );
            }

            assets.push(AssetAuditEntry {
                code,
                issuer,
                sac_address,
                sac_deployed,
                balance_stroops,
                migratable_stroops,
                flags,
                trustline_authorized,
                blocking_reasons,
            });
        }

        let xlm_locked = xlm_reserve_stroops
            .as_i128()
            .saturating_add(xlm_selling_liabilities.as_i128());
        let xlm_migratable = (xlm_balance_stroops.as_i128() - xlm_locked).max(0);
        let xlm_migratable_stroops = StroopAmount(xlm_migratable);

        let recommended_action =
            build_recommendation(exposure_tier, xlm_migratable_stroops, &assets);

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
        if resp.status() == StatusCode::NOT_FOUND {
            return Ok(0);
        }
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
        {
            let cache = self.issuer_cache.lock().await;
            if let Some(entry) = cache.get(issuer) {
                if entry.fetched_at.elapsed() < Duration::from_secs(300) {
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
        let mut cache = self.issuer_cache.lock().await;
        cache.insert(
            issuer.to_owned(),
            CachedIssuerFlags {
                flags,
                fetched_at: Instant::now(),
            },
        );
        Ok(flags)
    }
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
            "MODERATE: Account has zero outbound transactions, though the G... StrKey already encodes the raw Ed25519 public key. Migrate {} XLM proactively to post-quantum custody.",
            xlm_migratable.format_units_7()
        ),
        ExposureTier::LockedIssuerOrContractManaged => {
            "INFO: Account weights are locked below threshold (issuer/escrow/contract-managed); no classical Ed25519 spend key is active.".to_owned()
        }
        ExposureTier::Unfunded => {
            "INFO: Account is unfunded; initialize a Turq Smart Account directly.".to_owned()
        }
    }
}
