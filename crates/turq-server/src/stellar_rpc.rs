//! Async Stellar Soroban JSON-RPC 2.0 and Friendbot HTTP client (Protocol 30).

use std::{collections::HashMap, time::Duration};

use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use stellar_xdr::{LedgerEntryData, Limits, ReadXdr, ScVal};
use turq_crypto::ML_DSA_65_PK_LEN;
use turq_types::StroopAmount;

use crate::{
    error::AppError,
    tx_builder::{
        account_ledger_key_b64, build_invoke_contract_envelope_b64,
        contract_instance_ledger_key_b64, decode_scval_b64, scval_to_i128, strkey_to_sc_address,
    },
};

/// Maximum number of ledger keys sent in a single `getLedgerEntries` RPC call.
pub const MAX_LEDGER_ENTRIES_BATCH: usize = 100;

const MAX_CONCURRENT_LEDGER_BATCHES: usize = 4;

/// Result of RPC `getHealth`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcHealth {
    /// Health status (`"healthy"`).
    pub status: String,
    /// Latest ledger sequence known to RPC.
    pub latest_ledger: Option<u32>,
    /// Oldest retained ledger sequence available for `getEvents`.
    pub oldest_ledger: Option<u32>,
}

/// Filter passed to Soroban RPC `getEvents`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetEventsFilter {
    /// Event type (`"contract"` or `"system"`).
    #[serde(rename = "type")]
    pub event_type: &'static str,
    /// Optional list of emitting contract IDs (`C...`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_ids: Option<Vec<String>>,
    /// Topic filter patterns (base64 `ScVal`, `"*"`, or `"**"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topics: Option<Vec<Vec<String>>>,
}

/// Single event returned by Soroban RPC `getEvents`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcEventItem {
    /// Event type (`"contract"` or `"system"`).
    #[serde(rename = "type")]
    pub event_type: String,
    /// Ledger sequence containing the event.
    pub ledger: u32,
    /// ISO-8601 ledger close timestamp.
    pub ledger_closed_at: String,
    /// Emitting contract ID (`C...`), if any.
    pub contract_id: Option<String>,
    /// Event identifier string.
    pub id: String,
    /// Transaction hash that emitted the event.
    pub tx_hash: String,
    /// Base64-encoded topic `ScVal` entries.
    #[serde(default)]
    pub topic: Vec<String>,
    /// Base64-encoded value `ScVal`.
    pub value: String,
}

/// Result of Soroban RPC `getEvents`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetEventsResult {
    /// Matching events.
    #[serde(default)]
    pub events: Vec<RpcEventItem>,
    /// Latest ledger sequence known to RPC.
    pub latest_ledger: u32,
}

/// Result of RPC `getLatestLedger`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestLedger {
    /// Latest ledger hash.
    pub id: String,
    /// Active Stellar protocol version (e.g. `30`).
    pub protocol_version: u32,
    /// Latest ledger sequence number.
    pub sequence: u32,
}

/// Single entry returned by `getLedgerEntries`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntryItem {
    /// Base64 `LedgerKey` XDR.
    pub key: String,
    /// Base64 `LedgerEntryData` XDR.
    pub xdr: String,
    /// Ledger sequence when entry was last modified.
    pub last_modified_ledger_seq: Option<u32>,
}

/// Result of RPC `getLedgerEntries`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetLedgerEntriesResult {
    /// Matching ledger entries, if any exist.
    #[serde(default)]
    pub entries: Option<Vec<LedgerEntryItem>>,
    /// Latest ledger sequence known to RPC.
    pub latest_ledger: u32,
}

/// Per-invocation simulation result element.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationHostFnResult {
    /// Base64 `ScVal` return value.
    pub xdr: String,
    /// Recorded `SorobanAuthorizationEntry` base64 strings.
    #[serde(default)]
    pub auth: Vec<String>,
}

/// Result of RPC `simulateTransaction`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateTransactionResult {
    /// Latest ledger known to RPC during simulation.
    pub latest_ledger: u32,
    /// Recommended minimum resource fee (stringified integer stroops).
    pub min_resource_fee: Option<String>,
    /// Invocation results (single item for `InvokeHostFunction`).
    pub results: Option<Vec<SimulationHostFnResult>>,
    /// Recommended base64 `SorobanTransactionData` XDR.
    pub transaction_data: Option<String>,
    /// Diagnostic simulation error string, if execution trapped.
    pub error: Option<String>,
}

/// Result of RPC `sendTransaction`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendTransactionResult {
    /// Transaction submission state (`PENDING`, `DUPLICATE`, `TRY_AGAIN_LATER`, `ERROR`).
    pub status: String,
    /// Transaction hash (hex).
    pub hash: Option<String>,
    /// Latest ledger sequence.
    pub latest_ledger: Option<u32>,
    /// Optional XDR `TransactionResult` error string.
    pub error_result_xdr: Option<String>,
}

/// Result of RPC `getTransaction`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetTransactionResult {
    /// Execution status (`SUCCESS`, `FAILED`, `NOT_FOUND`).
    pub status: String,
    /// Confirmed ledger sequence, if settled.
    pub ledger: Option<u32>,
    /// Confirmed transaction hash.
    pub tx_hash: Option<String>,
    /// XDR `TransactionResult` base64 string if failed or settled.
    pub result_xdr: Option<String>,
}

#[derive(Serialize)]
struct JsonRpcRequest<P: Serialize> {
    jsonrpc: &'static str,
    id: u64,
    method: &'static str,
    params: P,
}

#[derive(Serialize)]
struct EmptyObject {}

#[derive(Deserialize)]
struct JsonRpcResponse<T> {
    result: Option<T>,
    error: Option<JsonRpcError>,
}

#[derive(Deserialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

/// Stellar Soroban RPC + Friendbot HTTP client.
#[derive(Clone, Debug)]
pub struct StellarRpcClient {
    http: reqwest::Client,
    rpc_url: String,
    friendbot_url: Option<String>,
}

impl StellarRpcClient {
    /// Builds a new Soroban RPC client with bounded timeouts.
    pub fn new(rpc_url: String, friendbot_url: Option<String>) -> Result<Self, AppError> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| AppError::Internal(format!("failed to initialize reqwest client: {e}")))?;

        Ok(Self {
            http,
            rpc_url: rpc_url.trim_end_matches('/').to_owned(),
            friendbot_url,
        })
    }

    async fn call_rpc<P: Serialize, R: for<'de> Deserialize<'de>>(
        &self,
        method: &'static str,
        params: P,
    ) -> Result<R, AppError> {
        let payload = JsonRpcRequest {
            jsonrpc: "2.0",
            id: 1,
            method,
            params,
        };
        let resp = self
            .http
            .post(&self.rpc_url)
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                AppError::UpstreamRpc(format!("Soroban RPC {method} request failed: {e}"))
            })?;

        if !resp.status().is_success() {
            return Err(AppError::UpstreamRpc(format!(
                "Soroban RPC {method} returned HTTP {}",
                resp.status()
            )));
        }

        let decoded: JsonRpcResponse<R> = resp.json().await.map_err(|e| {
            AppError::UpstreamRpc(format!("failed to decode Soroban RPC {method} JSON: {e}"))
        })?;
        if let Some(err) = decoded.error {
            return Err(AppError::UpstreamRpc(format!(
                "Soroban RPC {method} error ({}): {}",
                err.code, err.message
            )));
        }
        decoded.result.ok_or_else(|| {
            AppError::UpstreamRpc(format!(
                "Soroban RPC {method} returned neither result nor error"
            ))
        })
    }

    /// Queries RPC health (`getHealth`).
    pub async fn get_health(&self) -> Result<RpcHealth, AppError> {
        self.call_rpc("getHealth", EmptyObject {}).await
    }

    /// Queries latest ledger and Protocol version (`getLatestLedger`).
    pub async fn get_latest_ledger(&self) -> Result<LatestLedger, AppError> {
        self.call_rpc("getLatestLedger", EmptyObject {}).await
    }

    /// Queries contract events within RPC retention (`getEvents`).
    pub async fn get_events(
        &self,
        start_ledger: u32,
        filters: Vec<GetEventsFilter>,
        limit: u32,
    ) -> Result<GetEventsResult, AppError> {
        #[derive(Serialize)]
        struct Pagination {
            limit: u32,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Params {
            start_ledger: u32,
            filters: Vec<GetEventsFilter>,
            pagination: Pagination,
        }
        self.call_rpc(
            "getEvents",
            Params {
                start_ledger,
                filters,
                pagination: Pagination { limit },
            },
        )
        .await
    }

    /// Queries one or more ledger entries (`getLedgerEntries`).
    pub async fn get_ledger_entries(
        &self,
        keys_xdr: &[String],
    ) -> Result<GetLedgerEntriesResult, AppError> {
        #[derive(Serialize)]
        struct Params<'a> {
            keys: &'a [String],
        }
        self.call_rpc("getLedgerEntries", Params { keys: keys_xdr })
            .await
    }

    /// Fetches a classic `G...` account's current sequence number and native XLM balance.
    pub async fn get_account_seq_and_balance(
        &self,
        g_address: &str,
    ) -> Result<Option<(i64, StroopAmount)>, AppError> {
        let key = account_ledger_key_b64(g_address)?;
        let res = self.get_ledger_entries(&[key]).await?;
        let Some(first) = res.entries.as_deref().and_then(|e| e.first()) else {
            return Ok(None);
        };
        let data = LedgerEntryData::from_xdr_base64(&first.xdr, Limits::none())
            .map_err(|e| AppError::UpstreamRpc(format!("invalid AccountEntry XDR: {e}")))?;
        match data {
            LedgerEntryData::Account(acct) => Ok(Some((
                acct.seq_num.0,
                StroopAmount(i128::from(acct.balance)),
            ))),
            _ => Err(AppError::UpstreamRpc(
                "unexpected LedgerEntryData variant for account key".to_owned(),
            )),
        }
    }

    /// Checks whether a Soroban `C...` contract instance currently exists on ledger.
    pub async fn is_contract_deployed(&self, c_address: &str) -> Result<bool, AppError> {
        let key = contract_instance_ledger_key_b64(c_address)?;
        let res = self.get_ledger_entries(&[key]).await?;
        Ok(res.entries.is_some_and(|list| !list.is_empty()))
    }

    /// Checks whether a Soroban `C...` contract instance currently exists on ledger and, if
    /// present, attempts to extract its 1,952-byte `DataKey::OwnerPk` and on-chain policy
    /// (`DataKey::Frozen`, optional `DataKey::MaxPerTx`) from the same `getLedgerEntries`
    /// response without issuing additional RPC calls.
    pub async fn inspect_contract_instance(
        &self,
        c_address: &str,
    ) -> Result<ContractInstanceInspection, AppError> {
        let key = contract_instance_ledger_key_b64(c_address)?;
        let res = self.get_ledger_entries(&[key]).await?;
        let Some(first) = res.entries.as_deref().and_then(|e| e.first()) else {
            return Ok(ContractInstanceInspection::default());
        };
        let (owner_pk, policy) = LedgerEntryData::from_xdr_base64(&first.xdr, Limits::none())
            .ok()
            .map(|data| decode_contract_instance_from_ledger_entry(&data))
            .unwrap_or((None, None));
        Ok(ContractInstanceInspection {
            deployed: true,
            owner_pk,
            policy,
        })
    }

    /// Reads the authoritative 1,952-byte ML-DSA-65 `DataKey::OwnerPk` from a deployed
    /// `TurqAccount` contract instance ledger entry via `getLedgerEntries`.
    ///
    /// Returns `Ok(None)` when no contract instance exists on-chain for `c_address`.
    /// Fails closed with [`AppError::UpstreamRpc`] if RPC fails or if a deployed instance
    /// contains a missing, malformed, or all-zero `OwnerPk`.
    pub async fn get_account_owner_pk(
        &self,
        c_address: &str,
    ) -> Result<Option<[u8; ML_DSA_65_PK_LEN]>, AppError> {
        let key = contract_instance_ledger_key_b64(c_address)?;
        let res = self.get_ledger_entries(&[key]).await?;
        let Some(first) = res.entries.as_deref().and_then(|e| e.first()) else {
            return Ok(None);
        };
        let data = LedgerEntryData::from_xdr_base64(&first.xdr, Limits::none())
            .map_err(|e| AppError::UpstreamRpc(format!("invalid ContractDataEntry XDR: {e}")))?;
        let pk = extract_owner_pk_from_ledger_entry(&data)?;
        Ok(Some(pk))
    }

    /// Fetches raw contract instance [`LedgerEntryItem`]s for one or more Soroban `C...`
    /// addresses using batched `getLedgerEntries` RPC calls of up to [`MAX_LEDGER_ENTRIES_BATCH`]
    /// keys each.
    ///
    /// Input addresses are deduplicated before querying. Fails closed on invalid addresses or
    /// upstream RPC errors.
    pub async fn get_contract_instance_entries(
        &self,
        c_addresses: &[&str],
    ) -> Result<HashMap<String, LedgerEntryItem>, AppError> {
        let mut addr_to_key: HashMap<String, String> = HashMap::new();
        let mut encoded = Vec::new();

        for &addr in c_addresses {
            if addr_to_key.contains_key(addr) {
                continue;
            }
            let key_b64 = contract_instance_ledger_key_b64(addr)?;
            addr_to_key.insert(addr.to_owned(), key_b64.clone());
            encoded.push(key_b64);
        }

        if encoded.is_empty() {
            return Ok(HashMap::new());
        }

        let mut key_to_item: HashMap<String, LedgerEntryItem> = HashMap::new();
        for chunk in encoded.chunks(MAX_LEDGER_ENTRIES_BATCH) {
            let batch = self.get_ledger_entries(chunk).await?;
            if let Some(entries) = batch.entries {
                for item in entries {
                    key_to_item.insert(item.key.clone(), item);
                }
            }
        }

        let mut found = HashMap::new();
        for (addr, key_b64) in addr_to_key {
            if let Some(item) = key_to_item.get(&key_b64) {
                found.insert(addr, item.clone());
            }
        }

        Ok(found)
    }

    /// Checks whether multiple Soroban `C...` contract instances exist on ledger using batched
    /// `getLedgerEntries` RPC calls of up to [`MAX_LEDGER_ENTRIES_BATCH`] keys each.
    ///
    /// Input addresses are deduplicated. Invalid addresses and failed RPC chunks are treated as
    /// undeployed (`false`) to preserve non-fatal fallback semantics.
    pub async fn are_contracts_deployed(&self, c_addresses: &[String]) -> HashMap<String, bool> {
        let mut deployed = HashMap::new();
        let mut encoded = Vec::new();
        let mut key_to_addr = HashMap::new();

        for addr in c_addresses {
            if deployed.contains_key(addr) {
                continue;
            }
            deployed.insert(addr.clone(), false);
            if let Ok(key_b64) = contract_instance_ledger_key_b64(addr) {
                key_to_addr.insert(key_b64.clone(), addr.clone());
                encoded.push(key_b64);
            }
        }

        if encoded.is_empty() {
            return deployed;
        }

        let key_batches: Vec<Vec<String>> = encoded
            .chunks(MAX_LEDGER_ENTRIES_BATCH)
            .map(<[String]>::to_vec)
            .collect();

        let results = stream::iter(key_batches)
            .map(|keys| async move { self.get_ledger_entries(&keys).await })
            .buffer_unordered(MAX_CONCURRENT_LEDGER_BATCHES)
            .collect::<Vec<_>>()
            .await;

        for res in results {
            let Ok(batch) = res else {
                continue;
            };
            if let Some(entries) = batch.entries {
                for item in entries {
                    if let Some(c_addr) = key_to_addr.get(&item.key) {
                        deployed.insert(c_addr.clone(), true);
                    }
                }
            }
        }

        deployed
    }

    /// Simulates a Soroban transaction with optional `authMode` (`"record"` or `"enforce"`).
    ///
    /// Pass `auth_mode = None` for `ExtendFootprintTTLOp` / `RestoreFootprintOp` per Protocol 30 RPC rules.
    pub async fn simulate_transaction(
        &self,
        tx_xdr: &str,
        auth_mode: Option<&str>,
        use_upgraded_auth: bool,
    ) -> Result<SimulateTransactionResult, AppError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Params<'a> {
            transaction: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            auth_mode: Option<&'a str>,
            #[serde(skip_serializing_if = "std::ops::Not::not")]
            use_upgraded_auth: bool,
        }

        self.call_rpc(
            "simulateTransaction",
            Params {
                transaction: tx_xdr,
                auth_mode,
                use_upgraded_auth,
            },
        )
        .await
    }

    /// Submits a signed `TransactionEnvelope` XDR with bounded retries on `TRY_AGAIN_LATER`.
    pub async fn send_transaction(&self, tx_xdr: &str) -> Result<SendTransactionResult, AppError> {
        #[derive(Serialize)]
        struct Params<'a> {
            transaction: &'a str,
        }

        for attempt in 0..4u8 {
            let res: SendTransactionResult = self
                .call_rpc(
                    "sendTransaction",
                    Params {
                        transaction: tx_xdr,
                    },
                )
                .await?;
            if res.status == "TRY_AGAIN_LATER" && attempt < 3 {
                tokio::time::sleep(Duration::from_millis(400 * u64::from(attempt + 1))).await;
                continue;
            }
            return Ok(res);
        }

        Err(AppError::UpstreamRpc(
            "Soroban RPC sendTransaction remained TRY_AGAIN_LATER".to_owned(),
        ))
    }

    /// Queries a single transaction status (`getTransaction`) without polling.
    pub async fn get_transaction(&self, tx_hash: &str) -> Result<GetTransactionResult, AppError> {
        #[derive(Serialize)]
        struct Params<'a> {
            hash: &'a str,
        }

        self.call_rpc("getTransaction", Params { hash: tx_hash })
            .await
    }

    /// Polls `getTransaction` until `SUCCESS`, `FAILED`, or timeout.
    pub async fn poll_transaction(
        &self,
        tx_hash: &str,
        timeout: Duration,
    ) -> Result<GetTransactionResult, AppError> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let res: GetTransactionResult = self.get_transaction(tx_hash).await?;
            match res.status.as_str() {
                "SUCCESS" | "FAILED" => return Ok(res),
                "NOT_FOUND" => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(AppError::UpstreamRpc(format!(
                            "timed out waiting for transaction {tx_hash} finality"
                        )));
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                other => {
                    return Err(AppError::UpstreamRpc(format!(
                        "unexpected getTransaction status '{other}'"
                    )));
                }
            }
        }
    }

    /// Funds a classic `G...` account using Testnet Friendbot if configured.
    pub async fn fund_via_friendbot(&self, g_address: &str) -> Result<(), AppError> {
        let Some(base_url) = &self.friendbot_url else {
            return Err(AppError::UpstreamRpc(
                "STELLAR_FRIENDBOT_URL is not configured".to_owned(),
            ));
        };
        let url = format!("{}?addr={g_address}", base_url.trim_end_matches('/'));
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| AppError::UpstreamRpc(format!("Friendbot request failed: {e}")))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(AppError::UpstreamRpc(format!(
                "Friendbot funding failed ({status}): {text}"
            )));
        }
        Ok(())
    }

    /// Reads an account's SEP-41 token balance via read-only `simulateTransaction`.
    pub async fn read_sac_balance(
        &self,
        caller_g_address: &str,
        sac_c_address: &str,
        holder_c_address: &str,
    ) -> Result<StroopAmount, AppError> {
        let holder_sc = ScVal::Address(strkey_to_sc_address(holder_c_address)?);
        let sim_tx = build_invoke_contract_envelope_b64(
            caller_g_address,
            1,
            sac_c_address,
            "balance",
            vec![holder_sc],
            Vec::new(),
            100,
        )?;
        let sim = self
            .simulate_transaction(&sim_tx, Some("record"), false)
            .await?;
        if let Some(err) = sim.error {
            return Err(AppError::UpstreamRpc(format!(
                "balance simulation error for {sac_c_address}: {err}"
            )));
        }
        let first = sim
            .results
            .and_then(|r| r.into_iter().next())
            .ok_or_else(|| AppError::UpstreamRpc("missing simulation result for balance".into()))?;
        let val = decode_scval_b64(&first.xdr)?;
        let amt = scval_to_i128(&val)
            .ok_or_else(|| AppError::UpstreamRpc("unexpected ScVal return for balance".into()))?;
        Ok(StroopAmount(amt))
    }

    /// Reads on-chain `(is_frozen, max_per_tx)` from a deployed `TurqAccount` via simulation.
    pub async fn read_turq_account_policy(
        &self,
        caller_g_address: &str,
        c_address: &str,
    ) -> Result<(bool, Option<StroopAmount>), AppError> {
        let frozen_tx = build_invoke_contract_envelope_b64(
            caller_g_address,
            1,
            c_address,
            "is_frozen",
            Vec::new(),
            Vec::new(),
            100,
        )?;
        let cap_tx = build_invoke_contract_envelope_b64(
            caller_g_address,
            1,
            c_address,
            "get_max_per_tx",
            Vec::new(),
            Vec::new(),
            100,
        )?;

        let (frozen_sim, cap_sim) = tokio::try_join!(
            self.simulate_transaction(&frozen_tx, Some("record"), false),
            self.simulate_transaction(&cap_tx, Some("record"), false),
        )?;

        let is_frozen = match frozen_sim.results.and_then(|r| r.into_iter().next()) {
            Some(item) => matches!(decode_scval_b64(&item.xdr)?, ScVal::Bool(true)),
            None => false,
        };
        let max_per_tx = match cap_sim.results.and_then(|r| r.into_iter().next()) {
            Some(item) => match decode_scval_b64(&item.xdr)? {
                ScVal::Void => None,
                other => scval_to_i128(&other).map(StroopAmount),
            },
            None => None,
        };

        Ok((is_frozen, max_per_tx))
    }
}

/// Extracts and validates the 1,952-byte non-zero `DataKey::OwnerPk` value from a decoded
/// `TurqAccount` contract instance `LedgerEntryData`.
pub fn extract_owner_pk_from_ledger_entry(
    data: &LedgerEntryData,
) -> Result<[u8; ML_DSA_65_PK_LEN], AppError> {
    let LedgerEntryData::ContractData(cd) = data else {
        return Err(AppError::UpstreamRpc(
            "unexpected LedgerEntryData variant for contract instance key".to_owned(),
        ));
    };
    let ScVal::ContractInstance(instance) = &cd.val else {
        return Err(AppError::UpstreamRpc(
            "contract instance ledger entry did not contain ScVal::ContractInstance".to_owned(),
        ));
    };
    let Some(storage) = &instance.storage else {
        return Err(AppError::UpstreamRpc(
            "contract instance storage is empty; missing DataKey::OwnerPk".to_owned(),
        ));
    };

    for entry in storage.0.iter() {
        if !is_owner_pk_data_key(&entry.key) {
            continue;
        }
        let ScVal::Bytes(pk_bytes) = &entry.val else {
            return Err(AppError::UpstreamRpc(
                "on-chain DataKey::OwnerPk value is not ScVal::Bytes".to_owned(),
            ));
        };
        let pk_arr: [u8; ML_DSA_65_PK_LEN] = pk_bytes.as_slice().try_into().map_err(|_| {
            AppError::UpstreamRpc(format!(
                "on-chain DataKey::OwnerPk has invalid length {} (expected {ML_DSA_65_PK_LEN})",
                pk_bytes.len()
            ))
        })?;
        if pk_arr.iter().all(|&b| b == 0) {
            return Err(AppError::UpstreamRpc(
                "on-chain DataKey::OwnerPk is all zeros".to_owned(),
            ));
        }
        return Ok(pk_arr);
    }

    Err(AppError::UpstreamRpc(
        "contract instance storage does not contain DataKey::OwnerPk".to_owned(),
    ))
}

/// Decoded on-chain `TurqAccount` policy fields extracted from `ContractInstance` storage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodedAccountPolicy {
    /// Whether the on-chain `DataKey::Frozen` emergency kill switch is active.
    pub is_frozen: bool,
    /// Optional per-transaction stroop cap stored under `DataKey::MaxPerTx`.
    pub max_per_tx: Option<StroopAmount>,
}

/// Result of inspecting a Soroban `C...` contract instance via `getLedgerEntries`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ContractInstanceInspection {
    /// Whether a `LedgerKeyContractInstance` entry exists on ledger.
    pub deployed: bool,
    /// Validated 1,952-byte non-zero `DataKey::OwnerPk`, if present and well-formed.
    pub owner_pk: Option<[u8; ML_DSA_65_PK_LEN]>,
    /// Decoded `(is_frozen, max_per_tx)` policy, if `DataKey::Frozen` is present and valid
    /// and `DataKey::MaxPerTx` (when present) is a valid `ScVal::I128`.
    pub policy: Option<DecodedAccountPolicy>,
}

/// Decodes optional `DataKey::OwnerPk` and optional `TurqAccount` policy (`DataKey::Frozen`,
/// optional `DataKey::MaxPerTx`) in a single pass over `ScVal::ContractInstance` storage.
///
/// Returns `policy: None` whenever `instance.storage` is empty, `DataKey::Frozen` is absent
/// or not `ScVal::Bool`, or `DataKey::MaxPerTx` is present with a non-`i128` value.
pub fn decode_contract_instance_from_ledger_entry(
    data: &LedgerEntryData,
) -> (Option<[u8; ML_DSA_65_PK_LEN]>, Option<DecodedAccountPolicy>) {
    let LedgerEntryData::ContractData(cd) = data else {
        return (None, None);
    };
    let ScVal::ContractInstance(instance) = &cd.val else {
        return (None, None);
    };
    let Some(storage) = &instance.storage else {
        return (None, None);
    };

    let mut owner_pk: Option<[u8; ML_DSA_65_PK_LEN]> = None;
    let mut frozen: Option<bool> = None;
    let mut max_per_tx: Option<StroopAmount> = None;
    let mut policy_malformed = false;

    for entry in storage.0.iter() {
        match data_key_symbol(&entry.key) {
            Some(b"OwnerPk") => {
                if let ScVal::Bytes(pk_bytes) = &entry.val {
                    if let Ok(pk_arr) = <[u8; ML_DSA_65_PK_LEN]>::try_from(pk_bytes.as_slice()) {
                        if !pk_arr.iter().all(|&b| b == 0) {
                            owner_pk = Some(pk_arr);
                        }
                    }
                }
            }
            Some(b"Frozen") => match &entry.val {
                ScVal::Bool(flag) => frozen = Some(*flag),
                _ => policy_malformed = true,
            },
            Some(b"MaxPerTx") => match scval_to_i128(&entry.val) {
                Some(cap) => max_per_tx = Some(StroopAmount(cap)),
                None => policy_malformed = true,
            },
            _ => {}
        }
    }

    let policy = if policy_malformed {
        None
    } else {
        frozen.map(|is_frozen| DecodedAccountPolicy {
            is_frozen,
            max_per_tx,
        })
    };

    (owner_pk, policy)
}

fn data_key_symbol(key: &ScVal) -> Option<&[u8]> {
    match key {
        // `#[contracttype] pub enum DataKey { OwnerPk, Frozen, MaxPerTx }` encodes unit
        // variants as a 1-element `ScVec` containing `ScVal::Symbol(<variant>)`.
        ScVal::Vec(Some(vec)) if vec.0.len() == 1 => match &vec.0[0] {
            ScVal::Symbol(sym) => Some(sym.0.as_slice()),
            _ => None,
        },
        _ => None,
    }
}

fn is_owner_pk_data_key(key: &ScVal) -> bool {
    data_key_symbol(key) == Some(b"OwnerPk")
}

#[cfg(test)]
mod tests {
    use stellar_xdr::{
        ContractDataDurability, ContractDataEntry, ContractExecutable, ContractId, ExtensionPoint,
        Hash, ScAddress, ScBytes, ScContractInstance, ScMap, ScMapEntry, ScSymbol, ScVec,
    };

    use super::*;
    use crate::tx_builder::i128_to_scval;

    fn make_instance_entry(storage: Option<Vec<ScMapEntry>>) -> LedgerEntryData {
        let storage_map = storage.map(|entries| ScMap(entries.try_into().expect("ScMap")));
        LedgerEntryData::ContractData(ContractDataEntry {
            ext: ExtensionPoint::V0,
            contract: ScAddress::Contract(ContractId(Hash([1u8; 32]))),
            key: ScVal::LedgerKeyContractInstance,
            durability: ContractDataDurability::Persistent,
            val: ScVal::ContractInstance(ScContractInstance {
                executable: ContractExecutable::Wasm(Hash([2u8; 32])),
                storage: storage_map,
            }),
        })
    }

    fn data_key(variant: &str) -> ScVal {
        ScVal::Vec(Some(ScVec(
            vec![ScVal::Symbol(ScSymbol(variant.try_into().expect("sym")))]
                .try_into()
                .expect("ScVec"),
        )))
    }

    fn owner_pk_key() -> ScVal {
        data_key("OwnerPk")
    }

    #[test]
    fn extract_owner_pk_succeeds_for_valid_instance_storage() {
        let expected = [0x42u8; ML_DSA_65_PK_LEN];
        let entry = make_instance_entry(Some(vec![ScMapEntry {
            key: owner_pk_key(),
            val: ScVal::Bytes(ScBytes(expected.to_vec().try_into().expect("bytes"))),
        }]));
        let actual = extract_owner_pk_from_ledger_entry(&entry).expect("valid OwnerPk");
        assert_eq!(actual, expected);
    }

    #[test]
    fn extract_owner_pk_rejects_all_zero_and_malformed_values() {
        let zero_entry = make_instance_entry(Some(vec![ScMapEntry {
            key: owner_pk_key(),
            val: ScVal::Bytes(ScBytes(
                vec![0u8; ML_DSA_65_PK_LEN].try_into().expect("bytes"),
            )),
        }]));
        assert!(extract_owner_pk_from_ledger_entry(&zero_entry).is_err());

        let short_entry = make_instance_entry(Some(vec![ScMapEntry {
            key: owner_pk_key(),
            val: ScVal::Bytes(ScBytes(vec![1u8; 32].try_into().expect("bytes"))),
        }]));
        assert!(extract_owner_pk_from_ledger_entry(&short_entry).is_err());

        let missing_entry = make_instance_entry(None);
        assert!(extract_owner_pk_from_ledger_entry(&missing_entry).is_err());
    }

    #[test]
    fn decode_contract_instance_extracts_owner_pk_frozen_and_max_per_tx() {
        let expected_pk = [0x55u8; ML_DSA_65_PK_LEN];
        let entry = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("OwnerPk"),
                val: ScVal::Bytes(ScBytes(expected_pk.to_vec().try_into().expect("bytes"))),
            },
            ScMapEntry {
                key: data_key("Frozen"),
                val: ScVal::Bool(true),
            },
            ScMapEntry {
                key: data_key("MaxPerTx"),
                val: i128_to_scval(750_000_000),
            },
        ]));

        let (owner_pk, policy) = decode_contract_instance_from_ledger_entry(&entry);
        assert_eq!(owner_pk, Some(expected_pk));
        assert_eq!(
            policy,
            Some(DecodedAccountPolicy {
                is_frozen: true,
                max_per_tx: Some(StroopAmount(750_000_000)),
            })
        );
    }

    #[test]
    fn decode_contract_instance_treats_absent_max_per_tx_as_none() {
        let expected_pk = [0x33u8; ML_DSA_65_PK_LEN];
        let entry = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("OwnerPk"),
                val: ScVal::Bytes(ScBytes(expected_pk.to_vec().try_into().expect("bytes"))),
            },
            ScMapEntry {
                key: data_key("Frozen"),
                val: ScVal::Bool(false),
            },
        ]));

        let (owner_pk, policy) = decode_contract_instance_from_ledger_entry(&entry);
        assert_eq!(owner_pk, Some(expected_pk));
        assert_eq!(
            policy,
            Some(DecodedAccountPolicy {
                is_frozen: false,
                max_per_tx: None,
            })
        );
    }

    #[test]
    fn decode_contract_instance_returns_none_policy_on_empty_missing_or_malformed_fields() {
        let valid_pk = [0x77u8; ML_DSA_65_PK_LEN];

        // storage: None
        let none_storage = make_instance_entry(None);
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&none_storage),
            (None, None)
        );

        // storage: Some([])
        let empty_storage = make_instance_entry(Some(vec![]));
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&empty_storage),
            (None, None)
        );

        // Missing DataKey::Frozen (even when OwnerPk and MaxPerTx are present)
        let missing_frozen = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("OwnerPk"),
                val: ScVal::Bytes(ScBytes(valid_pk.to_vec().try_into().expect("bytes"))),
            },
            ScMapEntry {
                key: data_key("MaxPerTx"),
                val: i128_to_scval(100_000_000),
            },
        ]));
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&missing_frozen),
            (Some(valid_pk), None)
        );

        // Malformed DataKey::Frozen (non-Bool)
        let bad_frozen = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("OwnerPk"),
                val: ScVal::Bytes(ScBytes(valid_pk.to_vec().try_into().expect("bytes"))),
            },
            ScMapEntry {
                key: data_key("Frozen"),
                val: ScVal::U32(1),
            },
            ScMapEntry {
                key: data_key("MaxPerTx"),
                val: i128_to_scval(100_000_000),
            },
        ]));
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&bad_frozen),
            (Some(valid_pk), None)
        );

        // Malformed DataKey::MaxPerTx (non-i128)
        let bad_max_per_tx = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("OwnerPk"),
                val: ScVal::Bytes(ScBytes(valid_pk.to_vec().try_into().expect("bytes"))),
            },
            ScMapEntry {
                key: data_key("Frozen"),
                val: ScVal::Bool(false),
            },
            ScMapEntry {
                key: data_key("MaxPerTx"),
                val: ScVal::Void,
            },
        ]));
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&bad_max_per_tx),
            (Some(valid_pk), None)
        );

        let bad_max_per_tx_u64 = make_instance_entry(Some(vec![
            ScMapEntry {
                key: data_key("Frozen"),
                val: ScVal::Bool(true),
            },
            ScMapEntry {
                key: data_key("MaxPerTx"),
                val: ScVal::U64(500),
            },
        ]));
        assert_eq!(
            decode_contract_instance_from_ledger_entry(&bad_max_per_tx_u64),
            (None, None)
        );
    }
}
