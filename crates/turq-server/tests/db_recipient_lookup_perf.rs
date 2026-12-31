//! Regression and benchmark tests for batched recipient lookups in
//! `TurqDb::has_unknown_recipient` using the covering partial index
//! `idx_approvals_wallet_recipient_settled`.

mod common;

use std::time::Instant;

use chrono::{TimeDelta, Utc};
use common::db_fixtures::{
    explain_query_plan, insert_approval, seed_token, seed_wallet, ApprovalRowSeed, TokenSeed,
    TEST_WALLET,
};
use turq_server::db::{format_rfc3339, TurqDb};

#[tokio::test]
async fn explain_query_plan_has_unknown_recipient_uses_covering_index() {
    let db = TurqDb::connect(":memory:").await.expect("connect");

    let plan = explain_query_plan(
        &db,
        "SELECT COUNT(DISTINCT recipient)
         FROM approval_requests
         WHERE c_address = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
           AND status = 'APPROVED_SETTLED'
           AND recipient IN ('GRECIP1', 'GRECIP2', 'GRECIP3')",
    )
    .await;
    let joined = plan.join("\n");
    assert!(
        joined.contains(
            "USING COVERING INDEX idx_approvals_wallet_recipient_settled (c_address=? AND recipient=?)"
        ),
        "expected covering index idx_approvals_wallet_recipient_settled (c_address=? AND recipient=?), got:\n{joined}"
    );
    assert!(
        !joined.contains("SCAN approval_requests"),
        "unexpected full table scan in batched recipient lookup:\n{joined}"
    );
}

#[tokio::test]
async fn benchmark_has_unknown_recipient_batched_vs_sequential_100_recipients() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("recipient_bench.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet(&db, TEST_WALLET).await;

    let now = Utc::now();
    let now_str = format_rfc3339(now);
    let future_exp = format_rfc3339(now + TimeDelta::hours(12));
    seed_token(
        &db,
        &TokenSeed {
            created_at: Some(&now_str),
            ..TokenSeed::new(TEST_WALLET, "tok_recip_bench")
        },
    )
    .await;

    let num_recipients = 100usize;
    let recipients: Vec<String> = (0..num_recipients)
        .map(|i| format!("GBENCHRECIPIENT{i:041}"))
        .collect();

    // Seed 5,000 approvals across the 100 recipients (multiple settled + non-settled rows each).
    let mut tx = db.pool().begin().await.expect("begin seed tx");
    for i in 0..5_000usize {
        let recipient = &recipients[i % num_recipients];
        let status = if (i / num_recipients) % 2 == 0 {
            "APPROVED_SETTLED"
        } else {
            "REJECTED"
        };
        let approval_id = format!("apr_rb_{i:05}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: "tok_recip_bench",
                status,
                recipient: Some(recipient.as_str()),
                amount_stroops: "1000000",
                created_at: &now_str,
                expires_at: &future_exp,
                ..Default::default()
            },
        )
        .await;
    }
    tx.commit().await.expect("commit seeded approvals");

    // Warm up SQLite page cache.
    assert_eq!(
        db.has_unknown_recipient(TEST_WALLET, &recipients).await,
        Ok(false)
    );

    // Measure sequential baseline (100 individual is_known_recipient queries).
    let mut seq_samples_ms = Vec::with_capacity(5);
    for _ in 0..5 {
        let start = Instant::now();
        let mut has_unknown = false;
        for recipient in &recipients {
            if !db
                .is_known_recipient(TEST_WALLET, recipient)
                .await
                .expect("is_known_recipient")
            {
                has_unknown = true;
                break;
            }
        }
        assert!(!has_unknown);
        seq_samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    seq_samples_ms.sort_by(|a, b| a.total_cmp(b));
    let seq_median_ms = seq_samples_ms[seq_samples_ms.len() / 2];

    // Measure batched has_unknown_recipient (1 query for 100 unique recipients).
    let queries_before = db.recipient_lookup_query_count();
    let mut batch_samples_ms = Vec::with_capacity(5);
    for _ in 0..5 {
        let start = Instant::now();
        let has_unknown = db
            .has_unknown_recipient(TEST_WALLET, &recipients)
            .await
            .expect("has_unknown_recipient");
        assert!(!has_unknown);
        batch_samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    let queries_delta = db.recipient_lookup_query_count() - queries_before;
    assert_eq!(
        queries_delta, 5,
        "expected exactly 1 SQLite query per 100-recipient batch (5 across 5 runs), got {queries_delta}"
    );

    batch_samples_ms.sort_by(|a, b| a.total_cmp(b));
    let batch_median_ms = batch_samples_ms[batch_samples_ms.len() / 2];
    eprintln!(
        "has_unknown_recipient (100 known recipients, 5,000 approvals): \
         sequential_100q_median={seq_median_ms:.3} ms, \
         batched_1q_median={batch_median_ms:.3} ms, \
         speedup={:.2}x",
        seq_median_ms / batch_median_ms.max(0.001)
    );
}
