//! Regression, query-plan, and concurrency tests verifying that
//! `TurqDb::expire_stale_approvals_for_wallet` guards its `UPDATE` with a
//! covering-index `SELECT EXISTS(...)` pre-check so read-only endpoints do not
//! acquire SQLite's single writer lock when no pending approvals are expired.

use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{TimeDelta, Utc};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode};
use sqlx::{Connection, Row};
use turq_server::db::{format_rfc3339, TurqDb};
use turq_types::{ApprovalStatus, StroopAmount};

const TEST_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const OTHER_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TEST_TOKEN: &str = "tok_expiry_guard";
const OTHER_TOKEN: &str = "tok_expiry_guard_other";
const XLM_SAC: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const SAMPLE_RECIPIENT: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

async fn seed_wallet_and_token(db: &TurqDb, c_address: &str, token_id: &str) {
    db.upsert_wallet(c_address, "aa".repeat(1952).as_str())
        .await
        .expect("upsert wallet");

    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let expires_at = format_rfc3339(now + TimeDelta::days(30));

    sqlx::query(
        "INSERT INTO scoped_tokens (
            token_id, c_address, label, token_hash, scopes_json,
            per_tx_limit_stroop, daily_limit_stroop, allowed_recipients,
            allowed_contracts, expires_at, revoked_at, created_at
         ) VALUES (?, ?, ?, ?, '[\"propose:transfer\",\"read:policy\",\"read:activity\"]',
                   '1000000000000', '10000000000000',
                   '[]', '[]', ?, NULL, ?)",
    )
    .bind(token_id)
    .bind(c_address)
    .bind(format!("Token {token_id}"))
    .bind(format!("hash_{token_id}"))
    .bind(&expires_at)
    .bind(&created_at)
    .execute(db.pool())
    .await
    .expect("insert scoped_token");
}

#[allow(clippy::too_many_arguments)]
async fn insert_approval(
    db: &TurqDb,
    approval_id: &str,
    c_address: &str,
    token_id: &str,
    status: &str,
    amount_stroops: &str,
    expires_at: &str,
    created_at: &str,
) {
    sqlx::query(
        "INSERT INTO approval_requests (
            approval_id, c_address, token_id, kind, status, asset_or_contract,
            method, recipient, amount_stroops, args_json, unsigned_xdr,
            risk_flags_json, summary, tx_hash, error_message,
            expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, 'transfer', ?, ?, 'transfer', ?, ?, '{}', 'AAAA', '[]',
                   'test approval', NULL, NULL, ?, ?, ?)",
    )
    .bind(approval_id)
    .bind(c_address)
    .bind(token_id)
    .bind(status)
    .bind(XLM_SAC)
    .bind(SAMPLE_RECIPIENT)
    .bind(amount_stroops)
    .bind(expires_at)
    .bind(created_at)
    .bind(created_at)
    .execute(db.pool())
    .await
    .expect("insert approval_request");
}

#[tokio::test]
async fn explain_query_plan_stale_approval_exists_uses_covering_index() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let future_exp = format_rfc3339(now + TimeDelta::hours(1));

    for i in 0..50 {
        insert_approval(
            &db,
            &format!("apr_plan_{i:03}"),
            TEST_WALLET,
            TEST_TOKEN,
            if i % 5 == 0 {
                "PENDING_APPROVAL"
            } else {
                "APPROVED_SETTLED"
            },
            "1000",
            &future_exp,
            &created_at,
        )
        .await;
    }

    sqlx::query("ANALYZE")
        .execute(db.pool())
        .await
        .expect("analyze");

    let rows = sqlx::query(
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
    .bind(&created_at)
    .fetch_all(db.pool())
    .await
    .expect("EXPLAIN QUERY PLAN");

    let plan = rows
        .into_iter()
        .map(|row| row.try_get::<String, _>("detail").expect("detail column"))
        .collect::<Vec<_>>()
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

    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;
    seed_wallet_and_token(&db, OTHER_WALLET, OTHER_TOKEN).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now - TimeDelta::minutes(5));
    let future_exp = format_rfc3339(now + TimeDelta::hours(2));
    let past_exp = format_rfc3339(now - TimeDelta::minutes(1));

    // TEST_WALLET has settled, already-expired, and unexpired pending approvals (none expired-pending).
    insert_approval(
        &db,
        "apr_settled",
        TEST_WALLET,
        TEST_TOKEN,
        "APPROVED_SETTLED",
        "100000",
        &past_exp,
        &created_at,
    )
    .await;
    insert_approval(
        &db,
        "apr_unexpired_pending",
        TEST_WALLET,
        TEST_TOKEN,
        "PENDING_APPROVAL",
        "250000",
        &future_exp,
        &created_at,
    )
    .await;
    // OTHER_WALLET has an expired pending approval; reads for TEST_WALLET must ignore it.
    insert_approval(
        &db,
        "apr_other_expired_pending",
        OTHER_WALLET,
        OTHER_TOKEN,
        "PENDING_APPROVAL",
        "500000",
        &past_exp,
        &created_at,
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

    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now - TimeDelta::minutes(10));
    let expired_at = format_rfc3339(now - TimeDelta::seconds(1));
    let future_exp = format_rfc3339(now + TimeDelta::hours(1));

    insert_approval(
        &db,
        "apr_stale_pending",
        TEST_WALLET,
        TEST_TOKEN,
        "PENDING_APPROVAL",
        "700000",
        &expired_at,
        &created_at,
    )
    .await;
    insert_approval(
        &db,
        "apr_active_pending",
        TEST_WALLET,
        TEST_TOKEN,
        "PENDING_APPROVAL",
        "300000",
        &future_exp,
        &created_at,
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

    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;

    let now = Utc::now();
    let future_exp = format_rfc3339(now + TimeDelta::hours(6));
    for i in 0..20i64 {
        let ts = format_rfc3339(now - TimeDelta::seconds(30 - i));
        insert_approval(
            &db,
            &format!("apr_bench_{i:02}"),
            TEST_WALLET,
            TEST_TOKEN,
            if i == 19 {
                "PENDING_APPROVAL"
            } else {
                "APPROVED_SETTLED"
            },
            "10000",
            &future_exp,
            &ts,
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
