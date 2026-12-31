//! Regression and benchmark tests for the `approval_requests` covering index,
//! batched token budget queries in `list_tokens_for_wallet`, and batched
//! `UPDATE ... RETURNING *` cancellation reads in `revoke_token` and
//! `set_wallet_frozen`.

mod common;

use std::time::Instant;

use chrono::{TimeDelta, Utc};
use common::db_fixtures::{
    explain_query_plan, insert_approval, seed_token, seed_wallet, ApprovalRowSeed, TokenSeed,
    OTHER_WALLET, TEST_WALLET,
};
use turq_server::db::{format_rfc3339, TurqDb};
use turq_types::{ApprovalStatus, StroopAmount};

const BUDGET_SCOPES: &str = r#"["propose:transfer","read:policy"]"#;

#[tokio::test]
async fn explain_query_plan_uses_covering_index_without_table_scans() {
    let db = TurqDb::connect(":memory:").await.expect("connect");

    // 1. compute_rolling_24h_used query must use the covering index and never SCAN.
    let rolling_plan = explain_query_plan(
        &db,
        "SELECT amount_stroops
         FROM approval_requests
         WHERE token_id = 'tok_1'
           AND status IN ('PENDING_APPROVAL', 'APPROVED_SETTLED')
           AND created_at >= '2026-01-01T00:00:00Z'",
    )
    .await;
    let rolling_joined = rolling_plan.join("\n");
    assert!(
        rolling_joined.contains(
            "SEARCH approval_requests USING COVERING INDEX idx_approval_requests_token_status_created"
        ),
        "expected covering index search for compute_rolling_24h_used, got:\n{rolling_joined}"
    );
    assert!(
        !rolling_joined.contains("SCAN approval_requests"),
        "unexpected full table scan in compute_rolling_24h_used:\n{rolling_joined}"
    );

    // 2. Batched list_tokens_for_wallet budget query must also use the covering index.
    let batched_plan = explain_query_plan(
        &db,
        "SELECT token_id, amount_stroops
         FROM approval_requests
         WHERE token_id IN ('tok_1', 'tok_2', 'tok_3')
           AND status IN ('PENDING_APPROVAL', 'APPROVED_SETTLED')
           AND created_at >= '2026-01-01T00:00:00Z'",
    )
    .await;
    let batched_joined = batched_plan.join("\n");
    assert!(
        batched_joined.contains(
            "SEARCH approval_requests USING COVERING INDEX idx_approval_requests_token_status_created"
        ),
        "expected covering index search for batched budget query, got:\n{batched_joined}"
    );
    assert!(
        !batched_joined.contains("SCAN approval_requests"),
        "unexpected full table scan in batched budget query:\n{batched_joined}"
    );

    // 3. revoke_token pending-approval query must use idx_approval_requests_token_status_created.
    let revoke_select_plan = explain_query_plan(
        &db,
        "SELECT approval_id
         FROM approval_requests
         WHERE token_id = 'tok_1' AND status = 'PENDING_APPROVAL'",
    )
    .await;
    let revoke_select_joined = revoke_select_plan.join("\n");
    assert!(
        revoke_select_joined.contains("idx_approval_requests_token_status_created"),
        "expected index search for revoke_token SELECT, got:\n{revoke_select_joined}"
    );
    assert!(
        !revoke_select_joined.contains("SCAN approval_requests"),
        "unexpected full table scan in revoke_token SELECT:\n{revoke_select_joined}"
    );

    let revoke_update_plan = explain_query_plan(
        &db,
        "UPDATE approval_requests
         SET status = 'CANCELLED_BY_FREEZE',
             error_message = 'scoped agent token was revoked by wallet owner',
             updated_at = '2026-01-02T00:00:00Z'
         WHERE token_id = 'tok_1' AND status = 'PENDING_APPROVAL'
         RETURNING *",
    )
    .await;
    let revoke_update_joined = revoke_update_plan.join("\n");
    assert!(
        revoke_update_joined.contains(
            "SEARCH approval_requests USING INDEX idx_approval_requests_token_status_created"
        ) || revoke_update_joined.contains(
            "SEARCH approval_requests USING COVERING INDEX idx_approval_requests_token_status_created"
        ),
        "expected index search for revoke_token UPDATE ... RETURNING *, got:\n{revoke_update_joined}"
    );
    assert!(
        !revoke_update_joined.contains("SCAN approval_requests"),
        "unexpected full table scan in revoke_token UPDATE:\n{revoke_update_joined}"
    );

    // 4. Batched GROUP_CONCAT list_tokens_for_wallet query must use the covering index without temp B-tree.
    let grouped_plan = explain_query_plan(
        &db,
        "SELECT token_id, GROUP_CONCAT(amount_stroops, ',')
         FROM approval_requests
         WHERE token_id IN ('tok_1', 'tok_2', 'tok_3')
           AND status IN ('PENDING_APPROVAL', 'SUBMITTING', 'APPROVED_SETTLED')
           AND created_at >= '2026-01-01T00:00:00Z'
         GROUP BY token_id",
    )
    .await;
    let grouped_joined = grouped_plan.join("\n");
    assert!(
        grouped_joined.contains(
            "SEARCH approval_requests USING COVERING INDEX idx_approval_requests_token_status_created"
        ),
        "expected covering index search for grouped budget query, got:\n{grouped_joined}"
    );
    assert!(
        !grouped_joined.contains("SCAN approval_requests")
            && !grouped_joined.contains("USE TEMP B-TREE"),
        "unexpected scan or temp B-tree in grouped budget query:\n{grouped_joined}"
    );

    // 5. expire_stale_approvals_for_wallet must use the partial pending-expiration index.
    let expire_plan = explain_query_plan(
        &db,
        "UPDATE approval_requests
         SET status = 'EXPIRED',
             error_message = 'approval request TTL elapsed',
             updated_at = '2026-01-02T00:00:00Z'
         WHERE c_address = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
           AND status = 'PENDING_APPROVAL'
           AND expires_at <= '2026-01-02T00:00:00Z'",
    )
    .await;
    let expire_joined = expire_plan.join("\n");
    assert!(
        expire_joined.contains("idx_approvals_wallet_pending_expires"),
        "expected partial pending-expiration index for expire_stale_approvals_for_wallet, got:\n{expire_joined}"
    );
    assert!(
        !expire_joined.contains("SCAN approval_requests"),
        "unexpected full table scan in expire_stale_approvals_for_wallet:\n{expire_joined}"
    );
}

#[tokio::test]
async fn list_tokens_for_wallet_matches_compute_rolling_24h_used_across_edge_cases() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet(&db, TEST_WALLET).await;
    seed_wallet(&db, OTHER_WALLET).await;

    let now = Utc::now();
    let now_str = format_rfc3339(now);
    let future_exp = format_rfc3339(now + TimeDelta::hours(6));
    let past_exp = format_rfc3339(now - TimeDelta::minutes(5));
    let inside_24h = format_rfc3339(now - TimeDelta::hours(23) - TimeDelta::minutes(59));
    let outside_24h = format_rfc3339(now - TimeDelta::hours(24) - TimeDelta::seconds(5));

    for (wallet, token_id) in [
        (TEST_WALLET, "tok_empty"),
        (TEST_WALLET, "tok_multi_status"),
        (TEST_WALLET, "tok_boundary"),
        (TEST_WALLET, "tok_large_i128"),
        (OTHER_WALLET, "tok_other_wallet"),
    ] {
        seed_token(
            &db,
            &TokenSeed {
                scopes_json: BUDGET_SCOPES,
                created_at: Some(&now_str),
                ..TokenSeed::new(wallet, token_id)
            },
        )
        .await;
    }

    let mut tx = db.pool().begin().await.expect("begin tx");

    // tok_multi_status: only PENDING_APPROVAL (unexpired) + APPROVED_SETTLED count.
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_ms_1",
            c_address: TEST_WALLET,
            token_id: "tok_multi_status",
            status: "PENDING_APPROVAL",
            amount_stroops: "125",
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_ms_2",
            c_address: TEST_WALLET,
            token_id: "tok_multi_status",
            status: "APPROVED_SETTLED",
            amount_stroops: "375",
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;
    // Stale pending approval should be auto-expired by expire_stale_approvals_for_wallet before summing.
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_ms_stale",
            c_address: TEST_WALLET,
            token_id: "tok_multi_status",
            status: "PENDING_APPROVAL",
            amount_stroops: "999",
            created_at: &now_str,
            expires_at: &past_exp,
            ..Default::default()
        },
    )
    .await;
    for (idx, status) in [
        "REJECTED",
        "EXPIRED",
        "FAILED_ONCHAIN",
        "CANCELLED_BY_FREEZE",
    ]
    .iter()
    .enumerate()
    {
        let approval_id = format!("appr_ms_ignored_{idx}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: "tok_multi_status",
                status,
                amount_stroops: "5000",
                created_at: &now_str,
                expires_at: &future_exp,
                ..Default::default()
            },
        )
        .await;
    }

    // tok_boundary: inside 24h counts, outside 24h does not.
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_bnd_in",
            c_address: TEST_WALLET,
            token_id: "tok_boundary",
            status: "APPROVED_SETTLED",
            amount_stroops: "4200",
            created_at: &inside_24h,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_bnd_out",
            c_address: TEST_WALLET,
            token_id: "tok_boundary",
            status: "APPROVED_SETTLED",
            amount_stroops: "8800",
            created_at: &outside_24h,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;

    // tok_large_i128: values exceeding i64::MAX (9_223_372_036_854_775_807) that would overflow SQLite SUM().
    let big_a: i128 = 10_000_000_000_000_000_000_000_000_001; // 10^28 + 1
    let big_b: i128 = 20_000_000_000_000_000_000_000_000_002; // 2*10^28 + 2
    let big_a_str = big_a.to_string();
    let big_b_str = big_b.to_string();
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_big_1",
            c_address: TEST_WALLET,
            token_id: "tok_large_i128",
            status: "PENDING_APPROVAL",
            amount_stroops: &big_a_str,
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_big_2",
            c_address: TEST_WALLET,
            token_id: "tok_large_i128",
            status: "APPROVED_SETTLED",
            amount_stroops: &big_b_str,
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;

    // Other wallet's approval must not leak into TEST_WALLET totals.
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_other",
            c_address: OTHER_WALLET,
            token_id: "tok_other_wallet",
            status: "APPROVED_SETTLED",
            amount_stroops: "777777",
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;

    tx.commit().await.expect("commit seed tx");

    let listed = db
        .list_tokens_for_wallet(TEST_WALLET)
        .await
        .expect("list_tokens_for_wallet");
    assert_eq!(listed.len(), 4);

    let check_now = Utc::now();
    for summary in &listed {
        let single = db
            .compute_rolling_24h_used(&summary.token_id, check_now)
            .await
            .expect("compute_rolling_24h_used");
        assert_eq!(
            summary.daily_spent_or_pending_stroops, single,
            "mismatch for token {}",
            summary.token_id
        );
    }

    let by_id: std::collections::HashMap<&str, StroopAmount> = listed
        .iter()
        .map(|t| (t.token_id.as_str(), t.daily_spent_or_pending_stroops))
        .collect();

    assert_eq!(by_id["tok_empty"], StroopAmount::ZERO);
    assert_eq!(by_id["tok_multi_status"], StroopAmount(500));
    assert_eq!(by_id["tok_boundary"], StroopAmount(4200));
    assert_eq!(by_id["tok_large_i128"], StroopAmount(big_a + big_b));
}

#[tokio::test]
async fn revoke_token_and_set_wallet_frozen_return_batched_cancelled_approvals() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet(&db, TEST_WALLET).await;

    let now = Utc::now();
    let now_str = format_rfc3339(now);
    let future_exp = format_rfc3339(now + TimeDelta::hours(6));

    for token_id in ["tok_revoke", "tok_freeze"] {
        seed_token(
            &db,
            &TokenSeed {
                scopes_json: BUDGET_SCOPES,
                created_at: Some(&now_str),
                ..TokenSeed::new(TEST_WALLET, token_id)
            },
        )
        .await;
    }

    let mut tx = db.pool().begin().await.expect("begin tx");
    for i in 0..5 {
        let approval_id = format!("appr_rev_{i}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: "tok_revoke",
                status: "PENDING_APPROVAL",
                amount_stroops: "100",
                created_at: &now_str,
                expires_at: &future_exp,
                ..Default::default()
            },
        )
        .await;
    }
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "appr_rev_settled",
            c_address: TEST_WALLET,
            token_id: "tok_revoke",
            status: "APPROVED_SETTLED",
            amount_stroops: "100",
            created_at: &now_str,
            expires_at: &future_exp,
            ..Default::default()
        },
    )
    .await;
    for i in 0..4 {
        let approval_id = format!("appr_frz_{i}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: "tok_freeze",
                status: "PENDING_APPROVAL",
                amount_stroops: "200",
                created_at: &now_str,
                expires_at: &future_exp,
                ..Default::default()
            },
        )
        .await;
    }
    tx.commit().await.expect("commit");

    let revoked = db
        .revoke_token(TEST_WALLET, "tok_revoke")
        .await
        .expect("revoke_token");
    assert_eq!(revoked.len(), 5);
    assert!(revoked
        .iter()
        .all(|r| r.status == ApprovalStatus::CancelledByFreeze
            && r.token_id == "tok_revoke"
            && r.error_message.as_deref()
                == Some("scoped agent token was revoked by wallet owner")));

    let frozen = db
        .set_wallet_frozen(TEST_WALLET, true, None)
        .await
        .expect("set_wallet_frozen");
    assert_eq!(frozen.len(), 4);
    assert!(frozen
        .iter()
        .all(|r| r.status == ApprovalStatus::CancelledByFreeze
            && r.token_id == "tok_freeze"
            && r.error_message.as_deref() == Some("cancelled due to emergency wallet freeze")));

    // Verify activity_log recorded the exact cancelled approval IDs.
    let revoke_meta: String = sqlx::query_scalar(
        "SELECT metadata_json FROM activity_log WHERE c_address = ? AND action = 'token_revoked'",
    )
    .bind(TEST_WALLET)
    .fetch_one(db.pool())
    .await
    .expect("token_revoked activity");
    let revoke_json: serde_json::Value = serde_json::from_str(&revoke_meta).expect("json");
    assert_eq!(
        revoke_json["cancelled_approvals"]
            .as_array()
            .expect("array")
            .len(),
        5
    );

    let freeze_meta: String = sqlx::query_scalar(
        "SELECT metadata_json FROM activity_log WHERE c_address = ? AND action = 'wallet_frozen'",
    )
    .bind(TEST_WALLET)
    .fetch_one(db.pool())
    .await
    .expect("wallet_frozen activity");
    let freeze_json: serde_json::Value = serde_json::from_str(&freeze_meta).expect("json");
    assert_eq!(
        freeze_json["cancelled_approvals"]
            .as_array()
            .expect("array")
            .len(),
        4
    );
}

#[tokio::test]
async fn benchmark_list_tokens_for_wallet_20_tokens_20000_approvals() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("bench.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet(&db, TEST_WALLET).await;

    let now = Utc::now();
    let now_str = format_rfc3339(now);
    let recent_ts = format_rfc3339(now - TimeDelta::hours(2));
    let old_ts = format_rfc3339(now - TimeDelta::hours(48));
    let future_exp = format_rfc3339(now + TimeDelta::hours(12));

    let num_tokens = 20usize;
    let num_approvals = 20_000usize;

    for t in 0..num_tokens {
        let token_id = format!("tok_{t:02}");
        seed_token(
            &db,
            &TokenSeed {
                scopes_json: BUDGET_SCOPES,
                created_at: Some(&now_str),
                ..TokenSeed::new(TEST_WALLET, &token_id)
            },
        )
        .await;
    }

    let mut tx = db.pool().begin().await.expect("begin seed tx");
    for i in 0..num_approvals {
        let token_id = format!("tok_{:02}", i % num_tokens);
        // 5% recent qualifying approvals (~50 per token), 95% historical or non-qualifying rows.
        let (status, created_at) = if i % 20 == 0 {
            ("APPROVED_SETTLED", recent_ts.as_str())
        } else if i % 40 == 1 {
            ("PENDING_APPROVAL", recent_ts.as_str())
        } else if i % 3 == 0 {
            ("APPROVED_SETTLED", old_ts.as_str())
        } else {
            ("REJECTED", old_ts.as_str())
        };
        let approval_id = format!("appr_{i:05}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: &token_id,
                status,
                amount_stroops: "1000000",
                created_at,
                expires_at: &future_exp,
                ..Default::default()
            },
        )
        .await;
    }
    tx.commit().await.expect("commit 20k approvals");

    // Warm up once, then measure 5 runs and compute median.
    let warmup = db
        .list_tokens_for_wallet(TEST_WALLET)
        .await
        .expect("warmup");
    assert_eq!(warmup.len(), num_tokens);

    let mut samples_ms = Vec::with_capacity(5);
    for _ in 0..5 {
        let start = Instant::now();
        let res = db
            .list_tokens_for_wallet(TEST_WALLET)
            .await
            .expect("list_tokens_for_wallet");
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(res.len(), num_tokens);
        samples_ms.push(elapsed_ms);
    }
    samples_ms.sort_by(|a, b| a.total_cmp(b));
    let median_ms = samples_ms[samples_ms.len() / 2];
    eprintln!(
        "list_tokens_for_wallet (20 tokens, 20,000 approvals): samples_ms={samples_ms:?}, median={median_ms:.3} ms"
    );

    // Must be dramatically faster than the 201.751 ms unindexed baseline.
    assert!(
        median_ms < 50.0,
        "expected median latency well below 201.751 ms baseline, got {median_ms:.3} ms"
    );
}
