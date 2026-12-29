//! Concurrency, latency regression, rotation-race, and fail-closed error-propagation tests
//! for coalesced `OwnerPk` RPC synchronization and DB-only `pk_sync_lock`.

mod common;

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use common::{
    apply_headers, dummy_g_address, generate_test_keypair, sign_admin_headers, spawn_test_server,
};
use serde_json::{json, Value};
use tokio::sync::Notify;
use turq_server::{auth::resolve_active_wallet_pk, tx_builder::sign_soroban_auth_entries};
use turq_types::{
    ProposeTransferInput, StroopAmount, NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE,
};

async fn deploy_test_wallet(
    harness: &common::TestHarness,
    kp: &turq_crypto::TurqKeypair,
) -> (String, String) {
    let pk_hex = hex::encode(kp.public_key_bytes());
    let deploy_resp = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy wallet");
    assert_eq!(deploy_resp.status(), 200);
    let c_address = deploy_resp.json::<Value>().await.unwrap()["c_address"]
        .as_str()
        .unwrap()
        .to_owned();
    (c_address, pk_hex)
}

#[tokio::test]
async fn concurrent_admin_burst_coalesces_owner_pk_rpc_without_caching_across_batches() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let (c_address, _pk_hex) = deploy_test_wallet(&harness, &kp).await;

    // Configure a 200ms mock Soroban RPC delay on getLedgerEntries so serialized 4x execution
    // would take >=800ms while coalesced 1x execution stays well below 550ms even on debug CI runners.
    harness
        .stellar
        .set_ledger_entries_delay(Some(Duration::from_millis(200)), None, None)
        .await;

    let calls_before = harness.stellar.ledger_entries_calls().await;

    // Fire 4 concurrent admin requests for the same wallet (simulating wallet unlock/refresh).
    // Pre-sign headers before timing so debug-mode ML-DSA-65 signing does not skew request RTT.
    let signed_requests: Vec<(String, _)> = [
        format!("/api/v1/approvals/{c_address}"),
        format!("/api/v1/tokens/{c_address}"),
        format!("/api/v1/approvals/{c_address}"),
        format!("/api/v1/tokens/{c_address}"),
    ]
    .into_iter()
    .map(|path| {
        let headers = sign_admin_headers(&kp, &c_address, "GET", &path, &[]);
        (path, headers)
    })
    .collect();

    let started = Instant::now();
    let mut handles = Vec::with_capacity(signed_requests.len());
    for (path, headers) in signed_requests {
        let http = harness.http.clone();
        let base_url = harness.base_url.clone();
        handles.push(tokio::spawn(async move {
            let resp = apply_headers(http.get(format!("{base_url}{path}")), headers)
                .send()
                .await
                .expect("concurrent admin request");
            resp.status()
        }));
    }

    for handle in handles {
        let status = handle.await.expect("join admin request");
        assert_eq!(status, 200);
    }
    let elapsed = started.elapsed();

    let calls_after_burst = harness.stellar.ledger_entries_calls().await;
    let burst_rpc_calls = calls_after_burst - calls_before;
    assert_eq!(
        burst_rpc_calls, 1,
        "expected 4 concurrent admin requests to coalesce into 1 getLedgerEntries RPC call, got {burst_rpc_calls}"
    );
    assert!(
        elapsed < Duration::from_millis(550),
        "expected 4 concurrent admin requests with 200ms mock RTT to complete in <550ms, took {elapsed:?}"
    );

    // A subsequent request after the batch completed MUST trigger a fresh getLedgerEntries call
    // (zero-window revocation: no caching across completed requests).
    let follow_path = format!("/api/v1/tokens/{c_address}");
    let follow_resp = apply_headers(
        harness
            .http
            .get(format!("{}{follow_path}", harness.base_url)),
        sign_admin_headers(&kp, &c_address, "GET", &follow_path, &[]),
    )
    .send()
    .await
    .expect("follow-up admin request");
    assert_eq!(follow_resp.status(), 200);
    assert_eq!(
        harness.stellar.ledger_entries_calls().await - calls_after_burst,
        1,
        "subsequent request after completed batch must query fresh on-chain OwnerPk"
    );
}

#[tokio::test]
async fn get_approval_item_reuses_verified_owner_pk_in_single_rpc_round_trip() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let (c_address, pk_hex) = deploy_test_wallet(&harness, &kp).await;

    let fund_resp = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_address}/fund",
            harness.base_url
        ))
        .send()
        .await
        .expect("fund wallet");
    assert_eq!(fund_resp.status(), 200);

    // Issue a scoped token and create a pending approval item.
    let token_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": "Approval Item Test Agent",
        "scopes": ["propose:transfer", "read:balances"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("create token");
    assert_eq!(tok_resp.status(), 200);
    let raw_token = tok_resp.json::<Value>().await.unwrap()["raw_token"]
        .as_str()
        .unwrap()
        .to_owned();
    let auth_token = harness
        .state
        .db
        .authenticate_bearer_token(&raw_token)
        .await
        .expect("auth token");
    let proposal = harness
        .state
        .propose_transfer_action(
            &auth_token,
            &ProposeTransferInput {
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                recipient: dummy_g_address(77),
                amount_stroops: StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .expect("propose transfer");

    // Configure 100ms mock delay on getLedgerEntries.
    harness
        .stellar
        .set_ledger_entries_delay(Some(Duration::from_millis(100)), None, None)
        .await;
    let calls_before = harness.stellar.ledger_entries_calls().await;

    let path = format!("/api/v1/approvals/item/{}", proposal.approval_id);
    let headers = sign_admin_headers(&kp, &c_address, "GET", &path, &[]);
    let started = Instant::now();
    let resp = apply_headers(
        harness.http.get(format!("{}{path}", harness.base_url)),
        headers,
    )
    .send()
    .await
    .expect("get approval item");
    let elapsed = started.elapsed();

    assert_eq!(resp.status(), 200);
    let body: Value = resp.json().await.expect("approval item json");
    assert_eq!(body["approval_id"], proposal.approval_id);
    assert_eq!(body["ml_dsa_pk_hex"], pk_hex);

    let rpc_calls = harness.stellar.ledger_entries_calls().await - calls_before;
    assert_eq!(
        rpc_calls, 1,
        "expected GET /api/v1/approvals/item/{{approval_id}} to execute 1 getLedgerEntries call, got {rpc_calls}"
    );
    assert!(
        elapsed < Duration::from_millis(180),
        "expected GET /api/v1/approvals/item/{{approval_id}} with 100ms mock RTT to complete in <180ms, took {elapsed:?}"
    );
}

#[tokio::test]
async fn slow_inflight_resolve_before_rotate_signer_cannot_regress_sqlite_pk() {
    let harness = spawn_test_server(|_| {}).await;
    let kp_v0 = generate_test_keypair();
    let kp_old = generate_test_keypair();
    let kp_new = generate_test_keypair();
    let pk_v0_hex = hex::encode(kp_v0.public_key_bytes());
    let pk_new_hex = hex::encode(kp_new.public_key_bytes());

    // 1. Deploy wallet with kp_old so on-chain OwnerPk is pk_old.
    let (c_address, _pk_old_hex) = deploy_test_wallet(&harness, &kp_old).await;

    // Prepare and sign rotate_signer(pk_new) with pk_old.
    let prep_rotate: Value = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .json(&json!({
            "contract_id": c_address,
            "method": "rotate_signer",
            "args": [{ "type": "bytes", "value": pk_new_hex }]
        }))
        .send()
        .await
        .expect("prepare rotate_signer")
        .json()
        .await
        .unwrap();
    let rotate_unsigned = prep_rotate["unsigned_tx_xdr"].as_str().unwrap();
    let rotate_signed = sign_soroban_auth_entries(
        rotate_unsigned,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_old,
        55_000,
    )
    .expect("sign rotate_signer");

    // Pause sponsor_tx_handler during finality polling (after verify_sponsored_wallet_transaction
    // has already completed) so we can deterministically start a slow resolve_active_wallet_pk
    // before rotate_signer settles and writes pk_new.
    let get_tx_started = Arc::new(Notify::new());
    harness
        .stellar
        .set_get_tx_delay(
            Some(Duration::from_millis(120)),
            Some(get_tx_started.clone()),
        )
        .await;

    let sponsor_http = harness.http.clone();
    let sponsor_url = format!("{}/api/v1/tx/sponsor", harness.base_url);
    let sponsor_handle = tokio::spawn(async move {
        sponsor_http
            .post(sponsor_url)
            .json(&json!({ "signed_tx_xdr": rotate_signed }))
            .send()
            .await
            .expect("sponsor rotate_signer")
    });

    // Wait until sponsor_tx_handler is inside sponsor_and_submit (verify_sponsored_wallet_transaction
    // is done, and rotate_signer has not yet been written to SQLite).
    get_tx_started.notified().await;

    // Seed SQLite with an older key (pk_v0) while on-chain still returns pk_old for the slow
    // lookup so the slow resolve_active_wallet_pk MUST enter the pk_sync_lock write branch and
    // rely on the generation counter to skip its stale write.
    harness
        .state
        .db
        .update_wallet_pk(&c_address, &pk_v0_hex)
        .await
        .expect("seed older sqlite pk");

    let rpc_started = Arc::new(Notify::new());
    let rpc_gate = Arc::new(Notify::new());
    harness
        .stellar
        .set_ledger_entries_delay(None, Some(rpc_started.clone()), Some(rpc_gate.clone()))
        .await;

    let slow_db = harness.state.db.clone();
    let slow_rpc = harness.state.rpc.clone();
    let slow_addr = c_address.clone();
    let slow_resolve_handle =
        tokio::spawn(
            async move { resolve_active_wallet_pk(&slow_db, &slow_rpc, &slow_addr).await },
        );

    // Wait until the slow resolve_active_wallet_pk has fetched pk_old from mock RPC and is paused
    // right before returning.
    rpc_started.notified().await;

    // Clear the getLedgerEntries gate so sponsor_tx_handler's post-settlement OwnerPk read runs
    // immediately without blocking, and wait for sponsor_tx_handler to settle and write pk_new.
    harness
        .stellar
        .set_ledger_entries_delay(None, None, None)
        .await;
    harness.stellar.set_get_tx_delay(None, None).await;

    let sponsor_resp = sponsor_handle.await.expect("join sponsor");
    assert_eq!(sponsor_resp.status(), 200);

    let wallet_after_rotate = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(wallet_after_rotate.ml_dsa_pk_hex, pk_new_hex);

    // Release the slow resolve_active_wallet_pk so it receives its stale pre-rotation RPC response
    // and attempts to write pk_old into SQLite.
    rpc_gate.notify_waiters();
    let slow_res = slow_resolve_handle
        .await
        .expect("join slow resolve")
        .expect("slow resolve ok");
    assert!(slow_res.is_some());

    // SQLite MUST still hold pk_new (never regressed back to pk_old).
    let wallet_after_slow_resolve = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        wallet_after_slow_resolve.ml_dsa_pk_hex, pk_new_hex,
        "stale in-flight resolve_active_wallet_pk must not regress SQLite after rotate_signer"
    );
}

#[tokio::test]
async fn coalesced_rpc_error_propagates_502_to_all_waiters_and_clears_slot() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let (c_address, _pk_hex) = deploy_test_wallet(&harness, &kp).await;

    // Configure failing getLedgerEntries with a 100ms delay so all 4 waiters coalesce into 1 call.
    harness.stellar.set_fail_ledger_entries(true).await;
    harness
        .stellar
        .set_ledger_entries_delay(Some(Duration::from_millis(100)), None, None)
        .await;

    let calls_before = harness.stellar.ledger_entries_calls().await;
    let path = format!("/api/v1/tokens/{c_address}");

    let mut handles = Vec::with_capacity(4);
    for _ in 0..4 {
        let http = harness.http.clone();
        let base_url = harness.base_url.clone();
        let p = path.clone();
        let headers = sign_admin_headers(&kp, &c_address, "GET", &p, &[]);
        handles.push(tokio::spawn(async move {
            let resp = apply_headers(http.get(format!("{base_url}{p}")), headers)
                .send()
                .await
                .expect("failing coalesced admin request");
            let status = resp.status();
            let body: Value = resp.json().await.expect("error json");
            (status, body)
        }));
    }

    for handle in handles {
        let (status, body) = handle.await.expect("join failing waiter");
        assert_eq!(status, 502);
        assert_eq!(body["error"]["code"], "UPSTREAM_STELLAR_ERROR");
    }

    let failed_rpc_calls = harness.stellar.ledger_entries_calls().await - calls_before;
    assert_eq!(
        failed_rpc_calls, 1,
        "expected 4 concurrent waiters to share 1 failing getLedgerEntries call, got {failed_rpc_calls}"
    );

    // Clear RPC failure and confirm the in-flight slot was cleaned up so subsequent requests succeed.
    harness.stellar.set_fail_ledger_entries(false).await;
    harness
        .stellar
        .set_ledger_entries_delay(None, None, None)
        .await;

    let recovery_resp = apply_headers(
        harness.http.get(format!("{}{path}", harness.base_url)),
        sign_admin_headers(&kp, &c_address, "GET", &path, &[]),
    )
    .send()
    .await
    .expect("recovery admin request");
    assert_eq!(recovery_resp.status(), 200);
}
