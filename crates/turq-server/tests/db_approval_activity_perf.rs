//! Integration, regression, and benchmark tests for the slim projected
//! `list_approval_activity_for_wallet` query and `list_recent_activity`.

use std::time::Instant;

use chrono::{TimeDelta, Utc};
use sqlx::Row;
use turq_server::db::{format_rfc3339, TurqDb};
use turq_types::{ApprovalKind, ApprovalStatus, StroopAmount};

const TEST_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const OTHER_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TEST_TOKEN: &str = "tok_activity_perf";
const XLM_SAC: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const SAMPLE_CONTRACT: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4";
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
         ) VALUES (?, ?, ?, ?, '[\"propose:transfer\",\"propose:contract_call\",\"read:policy\"]',
                   '100000000000000000000000000000', '100000000000000000000000000000',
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
async fn insert_approval_row(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    approval_id: &str,
    c_address: &str,
    token_id: &str,
    kind: &str,
    status: &str,
    asset_or_contract: &str,
    method: &str,
    recipient: Option<&str>,
    amount_stroops: &str,
    args_json: &str,
    unsigned_xdr: &str,
    risk_flags_json: &str,
    summary: &str,
    tx_hash: Option<&str>,
    expires_at: &str,
    created_at: &str,
    updated_at: &str,
) {
    sqlx::query(
        "INSERT INTO approval_requests (
            approval_id, c_address, token_id, kind, status, asset_or_contract,
            method, recipient, amount_stroops, args_json, unsigned_xdr,
            risk_flags_json, summary, tx_hash, error_message,
            expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
    )
    .bind(approval_id)
    .bind(c_address)
    .bind(token_id)
    .bind(kind)
    .bind(status)
    .bind(asset_or_contract)
    .bind(method)
    .bind(recipient)
    .bind(amount_stroops)
    .bind(args_json)
    .bind(unsigned_xdr)
    .bind(risk_flags_json)
    .bind(summary)
    .bind(tx_hash)
    .bind(expires_at)
    .bind(created_at)
    .bind(updated_at)
    .execute(&mut **tx)
    .await
    .expect("insert approval_request");
}

#[tokio::test]
async fn list_approval_activity_parity_limit_clamping_and_stale_expiration() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;
    seed_wallet_and_token(&db, OTHER_WALLET, "tok_other").await;

    let base = Utc::now();
    let future_exp = format_rfc3339(base + TimeDelta::hours(6));
    let past_exp = format_rfc3339(base - TimeDelta::minutes(10));

    let mut tx = db.pool().begin().await.expect("begin seed tx");

    // Seed 105 rows for TEST_WALLET so we can verify limit clamping (0 -> 1, 200 -> 100),
    // mixed kinds/statuses/optional columns, DESC ordering, and stale expiration.
    for i in 0..105i64 {
        let created_at = format_rfc3339(base - TimeDelta::seconds(200 - i));
        let updated_at = if i == 104 {
            String::new() // exercise empty updated_at parity
        } else {
            format_rfc3339(base - TimeDelta::seconds(199 - i))
        };

        let (kind, asset, method, recipient, status, tx_hash, expires_at) = match i {
            104 => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "PENDING_APPROVAL",
                None,
                past_exp.as_str(), // stale pending row must auto-expire on read
            ),
            103 => (
                "contract_call",
                SAMPLE_CONTRACT,
                "swap",
                None,
                "APPROVED_SETTLED",
                Some("ABCDEF0123456789"),
                future_exp.as_str(),
            ),
            102 => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "REJECTED",
                None,
                future_exp.as_str(),
            ),
            _ => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "APPROVED_SETTLED",
                Some("0123456789abcdef"),
                future_exp.as_str(),
            ),
        };

        insert_approval_row(
            &mut tx,
            &format!("apr_parity_{i:03}"),
            TEST_WALLET,
            TEST_TOKEN,
            kind,
            status,
            asset,
            method,
            recipient,
            &((i + 1) * 10_000).to_string(),
            r#"{"to":"GAAA","amount":"10000"}"#,
            "AAAA_SAMPLE_XDR",
            r#"["NEW_RECIPIENT"]"#,
            &format!("Approval summary #{i}"),
            tx_hash,
            expires_at,
            &created_at,
            &updated_at,
        )
        .await;
    }

    // Seed a row for another wallet to verify wallet isolation.
    let other_ts = format_rfc3339(base + TimeDelta::seconds(10));
    insert_approval_row(
        &mut tx,
        "apr_other_wallet",
        OTHER_WALLET,
        "tok_other",
        "transfer",
        "APPROVED_SETTLED",
        XLM_SAC,
        "transfer",
        Some(SAMPLE_RECIPIENT),
        "999999",
        "{}",
        "AAAA",
        "[]",
        "Other wallet approval",
        None,
        &future_exp,
        &other_ts,
        &other_ts,
    )
    .await;

    tx.commit().await.expect("commit seed tx");

    // 1. Verify stale PENDING_APPROVAL is expired on first slim read & limit 0 clamps to 1.
    let clamped_low = db
        .list_approval_activity_for_wallet(TEST_WALLET, 0)
        .await
        .expect("list_approval_activity_for_wallet(0)");
    assert_eq!(clamped_low.len(), 1, "limit 0 must clamp to 1");
    assert_eq!(clamped_low[0].approval_id, "apr_parity_104");
    assert_eq!(
        clamped_low[0].status,
        ApprovalStatus::Expired,
        "stale PENDING_APPROVAL row must expire before reading"
    );

    // 2. Verify limit 200 clamps to 100 and matches list_approvals_for_wallet field-for-field.
    let slim = db
        .list_approval_activity_for_wallet(TEST_WALLET, 200)
        .await
        .expect("list_approval_activity_for_wallet(200)");
    let full = db
        .list_approvals_for_wallet(TEST_WALLET, None, 200)
        .await
        .expect("list_approvals_for_wallet(200)");

    assert_eq!(slim.len(), 100, "limit 200 must clamp to 100");
    assert_eq!(slim.len(), full.len());

    for (s, f) in slim.iter().zip(full.iter()) {
        assert_eq!(s.approval_id, f.approval_id);
        assert_eq!(s.kind, f.kind);
        assert_eq!(s.status, f.status);
        assert_eq!(s.asset_or_contract, f.asset_or_contract);
        assert_eq!(s.method, f.method);
        assert_eq!(s.recipient, f.recipient);
        assert_eq!(s.amount_stroops, f.amount_stroops);
        assert_eq!(s.summary, f.summary);
        assert_eq!(s.tx_hash, f.tx_hash);
        assert_eq!(s.created_at, f.created_at);
        assert_eq!(s.updated_at, f.updated_at);
    }

    // Spot-check ordering and contract_call row.
    assert_eq!(slim[0].approval_id, "apr_parity_104");
    assert_eq!(slim[1].approval_id, "apr_parity_103");
    assert_eq!(slim[1].kind, ApprovalKind::ContractCall);
    assert_eq!(slim[1].recipient, None);
    assert_eq!(slim[1].tx_hash.as_deref(), Some("ABCDEF0123456789"));
    assert_eq!(slim[99].approval_id, "apr_parity_005");

    // 3. Verify EXPLAIN QUERY PLAN uses idx_approvals_wallet_created without TEMP B-TREE.
    let plan_rows = sqlx::query(
        "EXPLAIN QUERY PLAN
         SELECT approval_id, kind, status, asset_or_contract, method, recipient,
                amount_stroops, summary, tx_hash, created_at, updated_at
         FROM approval_requests
         WHERE c_address = ?
         ORDER BY created_at DESC LIMIT ?",
    )
    .bind(TEST_WALLET)
    .bind(100i64)
    .fetch_all(db.pool())
    .await
    .expect("EXPLAIN QUERY PLAN");
    let plan = plan_rows
        .into_iter()
        .map(|r| r.try_get::<String, _>("detail").expect("detail"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        plan.contains("idx_approvals_wallet_created"),
        "expected idx_approvals_wallet_created in plan, got:\n{plan}"
    );
    assert!(
        !plan.contains("TEMP B-TREE"),
        "unexpected TEMP B-TREE in slim query plan:\n{plan}"
    );
}

#[tokio::test]
async fn slim_activity_queries_do_not_read_xdr_or_parse_json_columns() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let expires_at = format_rfc3339(now + TimeDelta::hours(2));
    let large_xdr = "X".repeat(16 * 1024);

    let mut tx = db.pool().begin().await.expect("begin seed tx");
    insert_approval_row(
        &mut tx,
        "apr_corrupt_json_1",
        TEST_WALLET,
        TEST_TOKEN,
        "transfer",
        "APPROVED_SETTLED",
        XLM_SAC,
        "transfer",
        Some(SAMPLE_RECIPIENT),
        "25000000",
        "<<<NOT_VALID_JSON_ARGS_SENTINEL>>>",
        &large_xdr,
        "<<<NOT_VALID_JSON_RISK_FLAGS_SENTINEL>>>",
        "Transfer 2.5 XLM",
        Some("deadbeef"),
        &expires_at,
        &created_at,
        &created_at,
    )
    .await;
    tx.commit().await.expect("commit seed tx");

    // Slim projected activity query must succeed without touching args_json/risk_flags_json/unsigned_xdr.
    let slim_rows = db
        .list_approval_activity_for_wallet(TEST_WALLET, 10)
        .await
        .expect("list_approval_activity_for_wallet must succeed on invalid JSON sentinels");
    assert_eq!(slim_rows.len(), 1);
    assert_eq!(slim_rows[0].approval_id, "apr_corrupt_json_1");
    assert_eq!(slim_rows[0].amount_stroops, StroopAmount(25_000_000));
    assert_eq!(slim_rows[0].summary, "Transfer 2.5 XLM");
    assert_eq!(slim_rows[0].tx_hash.as_deref(), Some("deadbeef"));

    // MCP list_recent_activity must also succeed via the slim query.
    let recent = db
        .list_recent_activity(TEST_WALLET, 10)
        .await
        .expect("list_recent_activity must succeed on invalid JSON sentinels");
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].approval_id.as_deref(), Some("apr_corrupt_json_1"));
    assert_eq!(recent[0].amount_stroops, StroopAmount(25_000_000));
    assert_eq!(recent[0].summary, "Transfer 2.5 XLM");

    // Full list_approvals_for_wallet must still fail because it parses args_json/risk_flags_json.
    let full_err = db
        .list_approvals_for_wallet(TEST_WALLET, None, 10)
        .await
        .expect_err("list_approvals_for_wallet must fail on corrupt args_json/risk_flags_json");
    let err_msg = full_err.to_string();
    assert!(
        err_msg.contains("corrupt args_json") || err_msg.contains("corrupt risk_flags_json"),
        "expected JSON parse error from full query, got: {err_msg}"
    );
}

#[tokio::test]
async fn benchmark_list_approval_activity_vs_list_approvals_100_rows() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("approval_activity_bench.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet_and_token(&db, TEST_WALLET, TEST_TOKEN).await;

    let now = Utc::now();
    let future_exp = format_rfc3339(now + TimeDelta::hours(12));

    // Realistic multi-kilobyte unsigned_xdr (~8 KiB), args_json (~2.5 KiB), and risk_flags_json payloads.
    let realistic_xdr = "AAAAAgAAAAB".to_owned() + &"QmFzZTY0WGRyUGF5bG9hZA==".repeat(340);
    let realistic_args = serde_json::json!({
        "contract": SAMPLE_CONTRACT,
        "method": "swap_exact_tokens_for_tokens",
        "path": [XLM_SAC, SAMPLE_CONTRACT, XLM_SAC],
        "deadline": 1_900_000_000u64,
        "slippage_bps": 50,
        "notes": "x".repeat(2048),
        "route_hops": (0..16).map(|h| serde_json::json!({
            "pool": format!("CPOOL{h:051}"),
            "fee_bps": 30,
            "expected_out": "1234567890"
        })).collect::<Vec<_>>()
    })
    .to_string();
    let realistic_risk_flags = r#"["NEW_RECIPIENT","UNVERIFIED_CONTRACT","LARGE_AMOUNT","HIGH_DAILY_UTILIZATION","REGULATED_ASSET_FLAG"]"#;

    let num_rows = 100i64;
    let mut tx = db.pool().begin().await.expect("begin seed tx");
    for i in 0..num_rows {
        let ts = format_rfc3339(now - TimeDelta::seconds(num_rows - i));
        insert_approval_row(
            &mut tx,
            &format!("apr_bench_{i:03}"),
            TEST_WALLET,
            TEST_TOKEN,
            if i % 2 == 0 {
                "transfer"
            } else {
                "contract_call"
            },
            "APPROVED_SETTLED",
            if i % 2 == 0 { XLM_SAC } else { SAMPLE_CONTRACT },
            if i % 2 == 0 { "transfer" } else { "swap" },
            Some(SAMPLE_RECIPIENT),
            "10000000",
            &realistic_args,
            &realistic_xdr,
            realistic_risk_flags,
            &format!("Benchmarked activity row #{i}"),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
            &future_exp,
            &ts,
            &ts,
        )
        .await;
    }
    tx.commit().await.expect("commit 100 benchmark rows");

    // Warm up SQLite page cache once for each query.
    assert_eq!(
        db.list_approvals_for_wallet(TEST_WALLET, None, 100)
            .await
            .expect("warmup baseline")
            .len(),
        100
    );
    assert_eq!(
        db.list_approval_activity_for_wallet(TEST_WALLET, 100)
            .await
            .expect("warmup slim")
            .len(),
        100
    );
    assert_eq!(
        db.list_recent_activity(TEST_WALLET, 100)
            .await
            .expect("warmup recent")
            .len(),
        100
    );

    let rounds = 5usize;
    let iters_per_round = 40usize;

    let mut baseline_ms = Vec::with_capacity(rounds);
    let mut slim_ms = Vec::with_capacity(rounds);
    let mut recent_ms = Vec::with_capacity(rounds);

    for _ in 0..rounds {
        let start = Instant::now();
        for _ in 0..iters_per_round {
            let rows = db
                .list_approvals_for_wallet(TEST_WALLET, None, 100)
                .await
                .expect("baseline list_approvals_for_wallet");
            assert_eq!(rows.len(), 100);
        }
        baseline_ms.push(start.elapsed().as_secs_f64() * 1000.0 / iters_per_round as f64);

        let start = Instant::now();
        for _ in 0..iters_per_round {
            let rows = db
                .list_approval_activity_for_wallet(TEST_WALLET, 100)
                .await
                .expect("slim list_approval_activity_for_wallet");
            assert_eq!(rows.len(), 100);
        }
        slim_ms.push(start.elapsed().as_secs_f64() * 1000.0 / iters_per_round as f64);

        let start = Instant::now();
        for _ in 0..iters_per_round {
            let rows = db
                .list_recent_activity(TEST_WALLET, 100)
                .await
                .expect("post-fix list_recent_activity");
            assert_eq!(rows.len(), 100);
        }
        recent_ms.push(start.elapsed().as_secs_f64() * 1000.0 / iters_per_round as f64);
    }

    baseline_ms.sort_by(|a, b| a.total_cmp(b));
    slim_ms.sort_by(|a, b| a.total_cmp(b));
    recent_ms.sort_by(|a, b| a.total_cmp(b));

    let baseline_median = baseline_ms[rounds / 2];
    let slim_median = slim_ms[rounds / 2];
    let recent_median = recent_ms[rounds / 2];

    let slim_speedup = baseline_median / slim_median;
    let recent_speedup = baseline_median / recent_median;

    eprintln!(
        "approval activity benchmark (100 rows, ~{}B xdr, ~{}B args_json, {iters_per_round} calls/round):",
        realistic_xdr.len(),
        realistic_args.len()
    );
    eprintln!(
        "  baseline list_approvals_for_wallet:         median={baseline_median:.3} ms/call (samples={baseline_ms:.3?})"
    );
    eprintln!(
        "  post-fix list_approval_activity_for_wallet: median={slim_median:.3} ms/call ({slim_speedup:.2}x faster, samples={slim_ms:.3?})"
    );
    eprintln!(
        "  post-fix list_recent_activity:              median={recent_median:.3} ms/call ({recent_speedup:.2}x faster, samples={recent_ms:.3?})"
    );

    assert!(
        slim_median < baseline_median,
        "expected slim query ({slim_median:.3} ms) to be faster than full query ({baseline_median:.3} ms)"
    );
    assert!(
        recent_median < baseline_median,
        "expected list_recent_activity ({recent_median:.3} ms) to be faster than full query ({baseline_median:.3} ms)"
    );
}
