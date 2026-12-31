//! Regression, query-plan, and concurrency tests verifying that
//! `TurqDb::expire_stale_approvals_for_wallet` guards its `UPDATE` with a
//! covering-index `SELECT EXISTS(...)` pre-check so read-only endpoints do not
//! acquire SQLite's single writer lock when no pending approvals are expired.

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{TimeDelta, Utc};
use common::db_fixtures::{
    explain_bound_query_plan, insert_approval, seed_wallet_and_token, ApprovalRowSeed, TokenSeed,
    OTHER_WALLET, TEST_WALLET,
};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode};
use sqlx::Connection;
use turq_server::db::{format_rfc3339, TurqDb};
use turq_types::{ApprovalStatus, StroopAmount};

const TEST_TOKEN: &str = "tok_expiry_guard";
const OTHER_TOKEN: &str = "tok_expiry_guard_other";

fn expiry_token_seed<'a>(c_address: &'a str, token_id: &'a str) -> TokenSeed<'a> {
    TokenSeed {
        scopes_json: r#"["propose:transfer","read:policy","read:activity"]"#,
        per_tx_limit_stroop: "1000000000000",
        daily_limit_stroop: "10000000000000",
        ..TokenSeed::new(c_address, token_id)
    }
}

#[tokio::test]
async fn explain_query_plan_stale_approval_exists_uses_covering_index() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, &expiry_token_seed(TEST_WALLET, TEST_TOKEN)).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let future_exp = format_rfc3339(now + TimeDelta::hours(1));

    for i in 0..50 {
        let approval_id = format!("apr_plan_{i:03}");
        insert_approval(
            db.pool(),
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: TEST_TOKEN,
                status: if i % 5 == 0 {
                    "PENDING_APPROVAL"
                } else {
                    "APPROVED_SETTLED"
                },
                amount_stroops: "1000",
                expires_at: &future_exp,
                created_at: &created_at,
                ..Default::default()
            },
        )
        .await;
    }

    sqlx::query("ANALYZE")
        .execute(db.pool())
        .await
        .expect("analyze");

    let plan = explain_bound_query_plan(
        &db,
        sqlx::query(
            "EXPLAIN QUERY PLAN
             SELECT EXISTS(
                 SELECT 1
                 FROM approval_requests
                 WHERE c_address = ?
                   AND status = 'PENDING_APPROVAL'
                   AND expires_at <= ?
             )",
        )
        .bind(TEST_WALLET)
        .bind(&created_at),
    )
    .await
    .join("\n");

    assert!(
        plan.contains("COVERING INDEX idx_approvals_wallet_pending_expires"),
        "expected COVERING INDEX idx_approvals_wallet_pending_expires, got:\n{plan}"
    );
    assert!(
        !plan.contains("SCAN approval_requests"),
        "unexpected full table scan in stale-approval EXISTS check:\n{plan}"
    );
    assert!(
        !plan.contains("TEMP B-TREE"),
        "unexpected TEMP B-TREE in stale-approval EXISTS check:\n{plan}"
    );
}

#[tokio::test]
async fn read_paths_succeed_without_write_lock_when_no_approvals_are_expired() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("read_without_write_lock.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet_and_token(&db, &expiry_token_seed(TEST_WALLET, TEST_TOKEN)).await;
    seed_wallet_and_token(&db, &expiry_token_seed(OTHER_WALLET, OTHER_TOKEN)).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now - TimeDelta::minutes(5));
    let future_exp = format_rfc3339(now + TimeDelta::hours(2));
    let past_exp = format_rfc3339(now - TimeDelta::minutes(1));

    // TEST_WALLET has settled, already-expired, and unexpired pending approvals (none expired-pending).
    insert_approval(
        db.pool(),
        &ApprovalRowSeed {
            approval_id: "apr_settled",
            c_address: TEST_WALLET,
            token_id: TEST_TOKEN,
            status: "APPROVED_SETTLED",
            amount_stroops: "100000",
            expires_at: &past_exp,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;
    insert_approval(
        db.pool(),
        &ApprovalRowSeed {
            approval_id: "apr_unexpired_pending",
            c_address: TEST_WALLET,
            token_id: TEST_TOKEN,
            status: "PENDING_APPROVAL",
            amount_stroops: "250000",
            expires_at: &future_exp,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;
    // OTHER_WALLET has an expired pending approval; reads for TEST_WALLET must ignore it.
    insert_approval(
        db.pool(),
        &ApprovalRowSeed {
            approval_id: "apr_other_expired_pending",
            c_address: OTHER_WALLET,
            token_id: OTHER_TOKEN,
            status: "PENDING_APPROVAL",
            amount_stroops: "500000",
            expires_at: &past_exp,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;

    // Acquire SQLite's single writer lock on an independent connection.
    let mut writer = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&db_path)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(5)),
    )
    .await
    .expect("connect writer");
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut writer)
        .await
        .expect("acquire BEGIN IMMEDIATE write lock");

    // All four read-path callers must complete well below TurqDb's 10s busy_timeout
    // while the writer lock is actively held.
    let lock_free_budget = Duration::from_secs(2);

    let tokens = tokio::time::timeout(lock_free_budget, db.list_tokens_for_wallet(TEST_WALLET))
        .await
        .expect("list_tokens_for_wallet must not block on SQLite write lock")
        .expect("list_tokens_for_wallet ok");
    assert_eq!(tokens.len(), 1);
    assert_eq!(
        tokens[0].daily_spent_or_pending_stroops,
        StroopAmount(350_000)
    );

    let policy = tokio::time::timeout(
        lock_free_budget,
        db.load_policy_guardrails(TEST_TOKEN, Utc::now()),
    )
    .await
    .expect("load_policy_guardrails must not block on SQLite write lock")
    .expect("load_policy_guardrails ok");
    assert_eq!(policy.daily_spent_or_pending_stroops, StroopAmount(350_000));

    let approvals = tokio::time::timeout(
        lock_free_budget,
        db.list_approvals_for_wallet(TEST_WALLET, None, 25),
    )
    .await
    .expect("list_approvals_for_wallet must not block on SQLite write lock")
    .expect("list_approvals_for_wallet ok");
    assert_eq!(approvals.len(), 2);

    let activity = tokio::time::timeout(
        lock_free_budget,
        db.list_approval_activity_for_wallet(TEST_WALLET, 25),
    )
    .await
    .expect("list_approval_activity_for_wallet must not block on SQLite write lock")
    .expect("list_approval_activity_for_wallet ok");
    assert_eq!(activity.len(), 2);

    sqlx::query("ROLLBACK")
        .execute(&mut writer)
        .await
        .expect("release write lock");
}

#[tokio::test]
async fn expired_pending_approval_transitions_to_expired_and_frees_rolling_24h_budget() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("expiry_semantics.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet_and_token(&db, &expiry_token_seed(TEST_WALLET, TEST_TOKEN)).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now - TimeDelta::minutes(10));
    let expired_at = format_rfc3339(now - TimeDelta::seconds(1));
    let future_exp = format_rfc3339(now + TimeDelta::hours(1));

    insert_approval(
        db.pool(),
        &ApprovalRowSeed {
            approval_id: "apr_stale_pending",
            c_address: TEST_WALLET,
            token_id: TEST_TOKEN,
            status: "PENDING_APPROVAL",
            amount_stroops: "700000",
            expires_at: &expired_at,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;
    insert_approval(
        db.pool(),
        &ApprovalRowSeed {
            approval_id: "apr_active_pending",
            c_address: TEST_WALLET,
            token_id: TEST_TOKEN,
            status: "PENDING_APPROVAL",
            amount_stroops: "300000",
            expires_at: &future_exp,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;

    // First read detects the expired row, updates it to EXPIRED, and excludes it from 24h utilization.
    let policy = db
        .load_policy_guardrails(TEST_TOKEN, Utc::now())
        .await
        .expect("load_policy_guardrails");
    assert_eq!(
        policy.daily_spent_or_pending_stroops,
        StroopAmount(300_000),
        "expired pending approval must be excluded from rolling 24h utilization"
    );

    let tokens = db
        .list_tokens_for_wallet(TEST_WALLET)
        .await
        .expect("list_tokens_for_wallet");
    assert_eq!(tokens.len(), 1);
    assert_eq!(
        tokens[0].daily_spent_or_pending_stroops,
        StroopAmount(300_000),
        "expired pending approval must be excluded from token summary utilization"
    );

    let approvals = db
        .list_approvals_for_wallet(TEST_WALLET, None, 10)
        .await
        .expect("list_approvals_for_wallet");
    let expired_row = approvals
        .iter()
        .find(|r| r.approval_id == "apr_stale_pending")
        .expect("stale row present");
    assert_eq!(expired_row.status, ApprovalStatus::Expired);
    assert_eq!(
        expired_row.error_message.as_deref(),
        Some("approval request TTL elapsed")
    );
    assert_ne!(
        expired_row.updated_at, created_at,
        "updated_at must reflect the expiry timestamp"
    );

    let active_row = approvals
        .iter()
        .find(|r| r.approval_id == "apr_active_pending")
        .expect("active row present");
    assert_eq!(active_row.status, ApprovalStatus::PendingApproval);
    assert_eq!(active_row.error_message, None);

    // Once expired, subsequent reads return to the lock-free fast path even under BEGIN IMMEDIATE.
    let mut writer = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&db_path)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(5)),
    )
    .await
    .expect("connect writer");
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut writer)
        .await
        .expect("acquire write lock");

    let approvals_after = tokio::time::timeout(
        Duration::from_secs(2),
        db.list_approvals_for_wallet(TEST_WALLET, None, 10),
    )
    .await
    .expect("subsequent reads must not acquire write lock once expired")
    .expect("list_approvals_for_wallet ok");
    assert_eq!(approvals_after.len(), 2);

    sqlx::query("ROLLBACK")
        .execute(&mut writer)
        .await
        .expect("release write lock");
}

#[tokio::test]
async fn concurrent_dashboard_reads_reduce_contention_latency_vs_unconditional_update() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("concurrent_reads_bench.db");
    let db = Arc::new(
        TurqDb::connect(db_path.to_str().expect("utf8 path"))
            .await
            .expect("connect"),
    );

    seed_wallet_and_token(&db, &expiry_token_seed(TEST_WALLET, TEST_TOKEN)).await;

    let now = Utc::now();
    let future_exp = format_rfc3339(now + TimeDelta::hours(6));
    for i in 0..20i64 {
        let ts = format_rfc3339(now - TimeDelta::seconds(30 - i));
        let approval_id = format!("apr_bench_{i:02}");
        insert_approval(
            db.pool(),
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: TEST_TOKEN,
                status: if i == 19 {
                    "PENDING_APPROVAL"
                } else {
                    "APPROVED_SETTLED"
                },
                amount_stroops: "10000",
                expires_at: &future_exp,
                created_at: &ts,
                ..Default::default()
            },
        )
        .await;
    }

    // Spawn a background writer that periodically acquires a brief write lock
    // (simulating concurrent approval/activity writes) while parallel dashboard
    // refreshes hit all 4 read paths concurrently.
    let writer_path = db_path.clone();
    let stop_writer = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop_writer);
    let writer_handle = tokio::spawn(async move {
        let mut conn = SqliteConnection::connect_with(
            &SqliteConnectOptions::new()
                .filename(&writer_path)
                .journal_mode(SqliteJournalMode::Wal)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await
        .expect("writer connect");

        while !stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
            sqlx::query("BEGIN IMMEDIATE")
                .execute(&mut conn)
                .await
                .expect("writer begin immediate");
            tokio::time::sleep(Duration::from_millis(4)).await;
            sqlx::query("ROLLBACK")
                .execute(&mut conn)
                .await
                .expect("writer rollback");
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    });

    // Give the background writer a moment to start cycling.
    tokio::time::sleep(Duration::from_millis(10)).await;

    let waves = 5usize;
    let mut guarded_samples_ms = Vec::with_capacity(waves);
    let mut unguarded_samples_ms = Vec::with_capacity(waves);

    for _ in 0..waves {
        // Guarded parallel dashboard refresh: 8 concurrent tasks across the 4 read paths.
        let start = Instant::now();
        let mut tasks = Vec::with_capacity(8);
        for _ in 0..2 {
            let db1 = Arc::clone(&db);
            tasks.push(tokio::spawn(async move {
                db1.list_tokens_for_wallet(TEST_WALLET)
                    .await
                    .expect("list_tokens");
            }));
            let db2 = Arc::clone(&db);
            tasks.push(tokio::spawn(async move {
                db2.load_policy_guardrails(TEST_TOKEN, Utc::now())
                    .await
                    .expect("load_policy");
            }));
            let db3 = Arc::clone(&db);
            tasks.push(tokio::spawn(async move {
                db3.list_approvals_for_wallet(TEST_WALLET, None, 25)
                    .await
                    .expect("list_approvals");
            }));
            let db4 = Arc::clone(&db);
            tasks.push(tokio::spawn(async move {
                db4.list_approval_activity_for_wallet(TEST_WALLET, 25)
                    .await
                    .expect("list_activity");
            }));
        }
        for t in tasks {
            t.await.expect("guarded task join");
        }
        guarded_samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);

        // Baseline: 8 concurrent tasks each running the old unconditional UPDATE before reading.
        let start = Instant::now();
        let mut baseline_tasks = Vec::with_capacity(8);
        for _ in 0..8 {
            let db_ref = Arc::clone(&db);
            baseline_tasks.push(tokio::spawn(async move {
                let now_str = format_rfc3339(Utc::now());
                sqlx::query(
                    "UPDATE approval_requests
                     SET status = 'EXPIRED',
                         error_message = 'approval request TTL elapsed',
                         updated_at = ?
                     WHERE c_address = ?
                       AND status = 'PENDING_APPROVAL'
                       AND expires_at <= ?",
                )
                .bind(&now_str)
                .bind(TEST_WALLET)
                .bind(&now_str)
                .execute(db_ref.pool())
                .await
                .expect("baseline unconditional update");
            }));
        }
        for t in baseline_tasks {
            t.await.expect("baseline task join");
        }
        unguarded_samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }

    stop_writer.store(true, std::sync::atomic::Ordering::Relaxed);
    writer_handle.await.expect("writer join");

    guarded_samples_ms.sort_by(|a, b| a.total_cmp(b));
    unguarded_samples_ms.sort_by(|a, b| a.total_cmp(b));
    let guarded_median = guarded_samples_ms[waves / 2];
    let unguarded_median = unguarded_samples_ms[waves / 2];

    eprintln!(
        "concurrent dashboard reads (8 parallel readers under active writer): \
         guarded_median={guarded_median:.3} ms (samples={guarded_samples_ms:.3?}), \
         unconditional_update_median={unguarded_median:.3} ms (samples={unguarded_samples_ms:.3?})"
    );

    assert!(
        guarded_median < unguarded_median,
        "expected guarded read path ({guarded_median:.3} ms) to beat unconditional UPDATE baseline ({unguarded_median:.3} ms)"
    );
}
