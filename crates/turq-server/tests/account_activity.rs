//! Integration tests for unified blockchain-first wallet Activity aggregation
//! (`GET /api/v1/accounts/{c_address}/activity`).

mod common;

use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};

use axum::{routing::get, routing::post, Json, Router};
use reqwest::StatusCode;
use serde_json::{json, Value};
use stellar_xdr::{
    AccountId, ContractEvent, ContractEventBody, ContractEventType, ContractEventV0, ContractId,
    ExtensionPoint, Hash, HostFunction, Int128Parts, InvokeContractArgs, InvokeHostFunctionOp,
    LedgerEntryChanges, Limits, Memo, MuxedAccount, Operation, OperationBody, OperationMetaV2,
    Preconditions, PublicKey, ScMap, ScMapEntry, ScString, ScSymbol, ScVal, SequenceNumber,
    Transaction, TransactionEnvelope, TransactionExt, TransactionMeta, TransactionMetaV4,
    TransactionResult, TransactionResultExt, TransactionResultResult, TransactionV1Envelope,
    Uint256, WriteXdr,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use turq_server::{
    db::{NewApprovalParams, NewScopedTokenParams},
    tx_builder::strkey_to_sc_address,
};
use turq_types::{ApprovalKind, ApprovalStatus, StroopAmount, TokenScope, NATIVE_XLM_SAC_TESTNET};

use common::{generate_test_keypair, spawn_test_server};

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

fn make_transfer_tx_xdr(source_g: &str, sac: &str, from: &str, to: &str, amount: i128) -> String {
    let pk = stellar_strkey::ed25519::PublicKey::from_string(source_g).unwrap();
    let tx = Transaction {
        source_account: MuxedAccount::Ed25519(Uint256(pk.0)),
        fee: 100,
        seq_num: SequenceNumber(1),
        cond: Preconditions::None,
        memo: Memo::None,
        operations: vec![Operation {
            source_account: None,
            body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                host_function: HostFunction::InvokeContract(InvokeContractArgs {
                    contract_address: strkey_to_sc_address(sac).unwrap(),
                    function_name: "transfer".try_into().unwrap(),
                    args: vec![addr_scval(from), addr_scval(to), i128_scval(amount)]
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
    TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .unwrap()
}

fn make_success_result_xdr() -> String {
    TransactionResult {
        fee_charged: 100,
        result: TransactionResultResult::TxSuccess(Default::default()),
        ext: TransactionResultExt::V0,
    }
    .to_xdr_base64(Limits::none())
    .unwrap()
}

fn make_meta_v4_with_event(contract_id: &str, topics: Vec<ScVal>, data: ScVal) -> String {
    let cid = stellar_strkey::Contract::from_string(contract_id).unwrap();
    let ev = ContractEvent {
        ext: ExtensionPoint::V0,
        contract_id: Some(ContractId(Hash(cid.0))),
        type_: ContractEventType::Contract,
        body: ContractEventBody::V0(ContractEventV0 {
            topics: topics.try_into().unwrap(),
            data,
        }),
    };
    TransactionMeta::V4(TransactionMetaV4 {
        ext: ExtensionPoint::V0,
        tx_changes_before: LedgerEntryChanges::default(),
        operations: vec![OperationMetaV2 {
            ext: ExtensionPoint::V0,
            changes: LedgerEntryChanges::default(),
            events: vec![ev].try_into().unwrap(),
        }]
        .try_into()
        .unwrap(),
        tx_changes_after: LedgerEntryChanges::default(),
        soroban_meta: None,
        events: Default::default(),
        diagnostic_events: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .unwrap()
}

#[tokio::test]
async fn merges_indexer_rpc_events_activity_log_and_ai_approvals_without_duplicates() {
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());
    let sender_g = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([0x44; 32])));
    let sender_g_str = stellar_strkey::ed25519::PublicKey([0x44; 32])
        .to_string()
        .as_str()
        .to_owned();
    let _ = sender_g;

    let hash_indexed_dup = "aa".repeat(32);
    let hash_incoming_se = "bb".repeat(32);
    let hash_ai_settled = "cc".repeat(32);
    let hash_pulse_rpc = "dd".repeat(32);
    let hash_log_only = "ee".repeat(32);

    // Spawn mock StellarExpert HTTP server.
    let hash_indexed_dup_c = hash_indexed_dup.clone();
    let hash_incoming_se_c = hash_incoming_se.clone();
    let sender_g_c = sender_g_str.clone();
    let se_router = Router::new().route(
        "/tx",
        get(
            move |axum::extract::Query(q): axum::extract::Query<
                std::collections::HashMap<String, String>,
            >| {
                let acct = q.get("account").cloned().unwrap_or_default();
                let dup_hash = hash_indexed_dup_c.clone();
                let inc_hash = hash_incoming_se_c.clone();
                let sender = sender_g_c.clone();
                async move {
                    let inc_body = make_transfer_tx_xdr(
                        &sender,
                        NATIVE_XLM_SAC_TESTNET,
                        &sender,
                        &acct,
                        25_000_000,
                    );
                    let dup_body = make_transfer_tx_xdr(
                        &sender,
                        NATIVE_XLM_SAC_TESTNET,
                        &acct,
                        &sender,
                        50_000_000,
                    );
                    let res_xdr = make_success_result_xdr();
                    let inc_meta = make_meta_v4_with_event(
                        NATIVE_XLM_SAC_TESTNET,
                        vec![
                            sym_scval("transfer"),
                            addr_scval(&sender),
                            addr_scval(&acct),
                            ScVal::String(ScString("native".try_into().unwrap())),
                        ],
                        i128_scval(25_000_000),
                    );
                    Json(json!({
                        "_embedded": {
                            "records": [
                                {
                                    "hash": inc_hash,
                                    "ledger": 6490010,
                                    "ts": 1_798_500_100i64,
                                    "body": inc_body,
                                    "meta": inc_meta,
                                    "result": res_xdr,
                                },
                                {
                                    "hash": dup_hash,
                                    "ledger": 6490005,
                                    "ts": 1_798_500_050i64,
                                    "body": dup_body,
                                    "result": res_xdr,
                                }
                            ]
                        }
                    }))
                }
            },
        ),
    );
    let se_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let se_addr: SocketAddr = se_listener.local_addr().unwrap();
    let _se_task = tokio::spawn(async move {
        let _ = axum::serve(se_listener, se_router).await;
    });

    let se_url = format!("http://{se_addr}");
    let harness = spawn_test_server(|cfg| {
        cfg.stellar_expert_api_url = Some(se_url);
    })
    .await;

    // Deploy wallet and fetch live contract IDs.
    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_addr = deploy["c_address"].as_str().unwrap().to_owned();
    let pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .unwrap()
        .unwrap();

    // Seed a mock TurqPulse deposit event pair + a duplicate transfer event in RPC getEvents.
    // We swap a tiny RPC shim onto config? Wait: harness.state.rpc points to mock stellar which
    // doesn't emit events directly via internal API, so let's also test RPC getEvents via a dedicated
    // mock RPC server in the second test below. Here we test StellarExpert + activity_log + approvals.

    // Faucet drip creates an activity_log row on the server.
    let fund: Value = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_addr}/fund",
            harness.base_url
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let faucet_hash = fund["tx_hash"].as_str().unwrap().to_ascii_lowercase();

    // Seed duplicate activity_log row for hash_indexed_dup (must NOT duplicate StellarExpert row).
    harness
        .state
        .db
        .insert_activity_log(
            &c_addr,
            "owner",
            "sponsored_tx",
            Some(&hash_indexed_dup),
            Some("50000000"),
            &json!({
                "kind": "transfer",
                "direction": "out",
                "summary": "Duplicate local log should lose to indexer",
                "asset_sac": NATIVE_XLM_SAC_TESTNET,
                "symbol": "XLM",
                "ledger": 6490005,
            })
            .to_string(),
        )
        .await
        .unwrap();

    // Seed log-only settled tx + AI settled tx + pending AI approval.
    harness
        .state
        .db
        .insert_activity_log(
            &c_addr,
            "owner",
            "sponsored_tx",
            Some(&hash_log_only),
            Some("10000000"),
            &json!({
                "kind": "contract_call",
                "direction": "out",
                "summary": "Deposited 1 XLM to TurqPulse",
                "asset_sac": NATIVE_XLM_SAC_TESTNET,
                "symbol": "XLM",
                "contract_id": pulse_id,
                "method": "deposit",
                "ledger": 6490020,
            })
            .to_string(),
        )
        .await
        .unwrap();

    harness
        .state
        .db
        .insert_activity_log(
            &c_addr,
            "owner",
            "sponsored_tx",
            Some(&hash_ai_settled),
            Some("7500000"),
            &json!({
                "kind": "transfer",
                "direction": "out",
                "summary": "Sent 0.75 XLM",
                "asset_sac": NATIVE_XLM_SAC_TESTNET,
                "symbol": "XLM",
                "ledger": 6490025,
            })
            .to_string(),
        )
        .await
        .unwrap();

    let token = harness
        .state
        .db
        .create_scoped_token(
            NewScopedTokenParams {
                c_address: c_addr.clone(),
                label: "Test Agent".to_owned(),
                scopes: vec![TokenScope::ProposeTransfer],
                per_tx_limit_stroops: StroopAmount(500_000_000),
                daily_limit_stroops: StroopAmount(1_000_000_000),
                allowed_recipients: vec![],
                allowed_contracts: vec![],
                ttl_seconds: 3600,
            },
            "hash_test_token_1",
        )
        .await
        .unwrap();

    let settled_apr = harness
        .state
        .db
        .insert_approval(NewApprovalParams {
            c_address: c_addr.clone(),
            token_id: token.token_id.clone(),
            kind: ApprovalKind::Transfer,
            asset_or_contract: NATIVE_XLM_SAC_TESTNET.to_owned(),
            method: "transfer".to_owned(),
            recipient: Some(sender_g_str.clone()),
            amount_stroops: StroopAmount(7_500_000),
            args_json: json!([]),
            unsigned_xdr: "AAAA".to_owned(),
            risk_flags: vec![],
            summary: "Agent paid invoice #9 (0.75 XLM)".to_owned(),
            ttl_secs: 600,
        })
        .await
        .unwrap();
    harness
        .state
        .db
        .transition_approval(
            &settled_apr.approval_id,
            ApprovalStatus::ApprovedSettled,
            Some(hash_ai_settled.clone()),
            None,
            "owner",
        )
        .await
        .unwrap();

    let pending_apr = harness
        .state
        .db
        .insert_approval(NewApprovalParams {
            c_address: c_addr.clone(),
            token_id: token.token_id,
            kind: ApprovalKind::Transfer,
            asset_or_contract: NATIVE_XLM_SAC_TESTNET.to_owned(),
            method: "transfer".to_owned(),
            recipient: Some(sender_g_str),
            amount_stroops: StroopAmount(3_000_000),
            args_json: json!([]),
            unsigned_xdr: "BBBB".to_owned(),
            risk_flags: vec![],
            summary: "Pending AI payment (0.3 XLM)".to_owned(),
            ttl_secs: 600,
        })
        .await
        .unwrap();

    let _ = hash_pulse_rpc;

    let res = harness
        .http
        .get(format!(
            "{}/api/v1/accounts/{c_addr}/activity?limit=50",
            harness.base_url
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = res.json().await.unwrap();
    let items = body["items"].as_array().expect("items array");

    // 1. Incoming third-party transfer from StellarExpert appears with direction=in and asset_sac.
    let incoming = items
        .iter()
        .find(|i| i["tx_hash"] == hash_incoming_se)
        .expect("incoming transfer from StellarExpert");
    assert_eq!(incoming["direction"], "in");
    assert_eq!(incoming["amount_stroops"], "25000000");
    assert_eq!(incoming["asset_sac"], NATIVE_XLM_SAC_TESTNET);
    assert_eq!(incoming["on_chain"], true);

    // 2. Duplicate hash appears exactly ONCE and keeps StellarExpert record (not the local log).
    let dup_matches: Vec<&Value> = items
        .iter()
        .filter(|i| i["tx_hash"] == hash_indexed_dup)
        .collect();
    assert_eq!(dup_matches.len(), 1, "duplicate tx_hash must be collapsed");
    assert!(dup_matches[0]["summary"]
        .as_str()
        .unwrap()
        .starts_with("Sent 5 XLM"));

    // 3. Faucet drip appears with source=faucet and direction=in.
    let faucet_row = items
        .iter()
        .find(|i| i["tx_hash"] == faucet_hash)
        .expect("faucet row");
    assert_eq!(faucet_row["source"], "faucet");
    assert_eq!(faucet_row["direction"], "in");
    assert_eq!(faucet_row["kind"], "faucet");

    // 4. Settled AI approval enriches the on-chain tx_hash row instead of duplicating it.
    let ai_rows: Vec<&Value> = items
        .iter()
        .filter(|i| i["tx_hash"] == hash_ai_settled)
        .collect();
    assert_eq!(ai_rows.len(), 1, "settled AI tx must not duplicate");
    assert_eq!(ai_rows[0]["source"], "ai_assistant");
    assert_eq!(ai_rows[0]["approval_id"], settled_apr.approval_id);
    assert_eq!(ai_rows[0]["summary"], "Agent paid invoice #9 (0.75 XLM)");
    assert_eq!(ai_rows[0]["on_chain"], true);

    // 5. Pending AI approval appears with on_chain=false.
    let pending_row = items
        .iter()
        .find(|i| i["id"] == pending_apr.approval_id)
        .expect("pending approval row");
    assert_eq!(pending_row["source"], "ai_assistant");
    assert_eq!(pending_row["on_chain"], false);
    assert_eq!(pending_row["status"], "PENDING_APPROVAL");
}

#[tokio::test]
async fn rpc_get_events_collapses_turq_pulse_deposit_into_single_semantic_item() {
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());
    let pulse_hash = "99".repeat(32);

    // First deploy via normal mock harness so we have a valid deployed c_addr and pulse_id.
    let harness = spawn_test_server(|_| {}).await;
    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_addr = deploy["c_address"].as_str().unwrap().to_owned();
    let pulse_id = harness
        .state
        .relayer
        .current_pulse_id()
        .await
        .unwrap()
        .unwrap();

    // Stand up a tiny RPC endpoint returning both the inner SAC transfer and TurqPulse deposited event.
    let c_addr_c = c_addr.clone();
    let pulse_id_c = pulse_id.clone();
    let pulse_hash_c = pulse_hash.clone();
    let rpc_router = Router::new().route(
        "/",
        post(move |Json(req): Json<Value>| {
            let c_addr = c_addr_c.clone();
            let pulse_id = pulse_id_c.clone();
            let tx_hash = pulse_hash_c.clone();
            async move {
                let id = req["id"].clone();
                let method = req["method"].as_str().unwrap_or("");
                let result = match method {
                    "getHealth" => json!({
                        "status": "healthy",
                        "latestLedger": 1000,
                        "oldestLedger": 1,
                    }),
                    "getEvents" => {
                        let deposit_val = ScVal::Map(Some(ScMap(
                            vec![
                                ScMapEntry {
                                    key: sym_scval("amount"),
                                    val: i128_scval(100_000_000),
                                },
                                ScMapEntry {
                                    key: sym_scval("new_balance"),
                                    val: i128_scval(100_000_000),
                                },
                            ]
                            .try_into()
                            .unwrap(),
                        )))
                        .to_xdr_base64(Limits::none())
                        .unwrap();
                        json!({
                            "latestLedger": 1000,
                            "events": [
                                {
                                    "type": "contract",
                                    "ledger": 995,
                                    "ledgerClosedAt": "2026-12-29T09:00:00Z",
                                    "contractId": NATIVE_XLM_SAC_TESTNET,
                                    "id": "0000000995-0000000001",
                                    "txHash": tx_hash,
                                    "topic": [
                                        sym_scval("transfer").to_xdr_base64(Limits::none()).unwrap(),
                                        addr_scval(&c_addr).to_xdr_base64(Limits::none()).unwrap(),
                                        addr_scval(&pulse_id).to_xdr_base64(Limits::none()).unwrap(),
                                        ScVal::String(ScString("native".try_into().unwrap())).to_xdr_base64(Limits::none()).unwrap(),
                                    ],
                                    "value": i128_scval(100_000_000).to_xdr_base64(Limits::none()).unwrap(),
                                },
                                {
                                    "type": "contract",
                                    "ledger": 995,
                                    "ledgerClosedAt": "2026-12-29T09:00:00Z",
                                    "contractId": pulse_id,
                                    "id": "0000000995-0000000002",
                                    "txHash": tx_hash,
                                    "topic": [
                                        sym_scval("deposited").to_xdr_base64(Limits::none()).unwrap(),
                                        addr_scval(&c_addr).to_xdr_base64(Limits::none()).unwrap(),
                                        addr_scval(NATIVE_XLM_SAC_TESTNET).to_xdr_base64(Limits::none()).unwrap(),
                                    ],
                                    "value": deposit_val,
                                }
                            ]
                        })
                    }
                    _ => json!({}),
                };
                Json(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rpc_addr: SocketAddr = listener.local_addr().unwrap();
    let _task = tokio::spawn(async move {
        let _ = axum::serve(listener, rpc_router).await;
    });

    let rpc = turq_server::stellar_rpc::StellarRpcClient::new(format!("http://{rpc_addr}"), None)
        .unwrap();
    let mut cfg = harness.state.config.clone();
    cfg.stellar_expert_api_url = None;
    let state = turq_server::AppState {
        config: cfg,
        db: harness.state.db.clone(),
        rpc,
        relayer: harness.state.relayer.clone(),
        auditor: harness.state.auditor.clone(),
        stellar_expert_http: harness.state.stellar_expert_http.clone(),
        rate_limiter: harness.state.rate_limiter.clone(),
        sse_tx: harness.state.sse_tx.clone(),
    };

    let items = turq_server::activity::fetch_wallet_activity(&state, &c_addr, 20)
        .await
        .unwrap();
    let matched: Vec<_> = items
        .iter()
        .filter(|i| i.tx_hash.as_deref() == Some(pulse_hash.as_str()))
        .collect();
    assert_eq!(matched.len(), 1, "Pulse deposit must collapse to 1 item");
    assert_eq!(
        matched[0].kind,
        turq_types::WalletActivityKind::ContractCall
    );
    assert_eq!(matched[0].direction, turq_types::ActivityDirection::Out);
    assert_eq!(
        matched[0].asset_sac.as_deref(),
        Some(NATIVE_XLM_SAC_TESTNET)
    );
    assert_eq!(matched[0].symbol.as_deref(), Some("XLM"));
    assert_eq!(matched[0].amount_stroops, StroopAmount(100_000_000));
    assert_eq!(matched[0].summary, "Deposited 10 XLM to TurqPulse");
}

async fn spawn_counting_stellar_expert_mock() -> (
    SocketAddr,
    Arc<AtomicUsize>,
    Arc<AtomicUsize>,
    tokio::task::JoinHandle<()>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let accepted_connections = Arc::new(AtomicUsize::new(0));
    let handled_requests = Arc::new(AtomicUsize::new(0));

    let accepted_c = Arc::clone(&accepted_connections);
    let handled_c = Arc::clone(&handled_requests);
    let task = tokio::spawn(async move {
        let body = r#"{"_embedded":{"records":[]}}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: keep-alive\r\n\r\n{}",
            body.len(),
            body
        );
        while let Ok((mut stream, _)) = listener.accept().await {
            accepted_c.fetch_add(1, Ordering::SeqCst);
            let handled_conn = Arc::clone(&handled_c);
            let resp = response.clone();
            tokio::spawn(async move {
                let mut buf = Vec::with_capacity(1024);
                let mut chunk = [0u8; 1024];
                loop {
                    buf.clear();
                    loop {
                        match stream.read(&mut chunk).await {
                            Ok(0) => return,
                            Ok(n) => {
                                buf.extend_from_slice(&chunk[..n]);
                                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    handled_conn.fetch_add(1, Ordering::SeqCst);
                    if stream.write_all(resp.as_bytes()).await.is_err() {
                        return;
                    }
                    if stream.flush().await.is_err() {
                        return;
                    }
                }
            });
        }
    });

    (addr, accepted_connections, handled_requests, task)
}

#[tokio::test]
async fn reuses_stellar_expert_http_connection_across_activity_requests() {
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());
    let (se_addr, accepted_connections, handled_requests, se_task) =
        spawn_counting_stellar_expert_mock().await;

    let se_url = format!("http://{se_addr}");
    let harness = spawn_test_server(|cfg| {
        cfg.stellar_expert_api_url = Some(se_url);
    })
    .await;

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let c_addr = deploy["c_address"].as_str().unwrap().to_owned();

    for _ in 0..5 {
        let res = harness
            .http
            .get(format!(
                "{}/api/v1/accounts/{c_addr}/activity?limit=20",
                harness.base_url
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    assert_eq!(
        handled_requests.load(Ordering::SeqCst),
        5,
        "all 5 activity requests should query StellarExpert"
    );
    assert_eq!(
        accepted_connections.load(Ordering::SeqCst),
        1,
        "shared StellarExpert HTTP client should reuse a single TCP connection"
    );
    se_task.abort();
}
