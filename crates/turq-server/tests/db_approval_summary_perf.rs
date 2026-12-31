//! Integration, regression, and benchmark tests for the projected
//! `list_approval_summaries_for_wallet` query (`GET /api/v1/approvals/{c_address}`).

mod common;

use std::time::Instant;

use chrono::{TimeDelta, Utc};
use common::db_fixtures::{
    explain_bound_query_plan, insert_approval, seed_wallet_and_token, ApprovalRowSeed, TokenSeed,
    OTHER_WALLET, SAMPLE_CONTRACT, SAMPLE_RECIPIENT, TEST_WALLET, XLM_SAC,
};
use turq_server::db::{format_rfc3339, TurqDb};
use turq_types::{ApprovalKind, ApprovalStatus, RiskFlag, StroopAmount};

const TEST_TOKEN: &str = "tok_summary_perf";

#[tokio::test]
async fn list_approval_summaries_parity_filtering_clamping_and_query_plans() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, &TokenSeed::new(TEST_WALLET, TEST_TOKEN)).await;
    seed_wallet_and_token(&db, &TokenSeed::new(OTHER_WALLET, "tok_other")).await;

    let base = Utc::now();
    let future_exp = format_rfc3339(base + TimeDelta::hours(6));
    let past_exp = format_rfc3339(base - TimeDelta::minutes(10));

    let mut tx = db.pool().begin().await.expect("begin seed tx");

    for i in 0..105i64 {
        let created_at = format_rfc3339(base - TimeDelta::seconds(200 - i));
        let updated_at = format_rfc3339(base - TimeDelta::seconds(199 - i));

        let (
            kind,
            asset,
            method,
            recipient,
            status,
            tx_hash,
            error_message,
            risk_flags,
            expires_at,
        ) = match i {
            104 => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "PENDING_APPROVAL",
                None,
                None,
                r#"["NEW_RECIPIENT","LARGE_AMOUNT"]"#,
                past_exp.as_str(),
            ),
            103 => (
                "contract_call",
                SAMPLE_CONTRACT,
                "swap",
                None,
                "PENDING_APPROVAL",
                None,
                None,
                r#"["UNVERIFIED_CONTRACT"]"#,
                future_exp.as_str(),
            ),
            102 => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "REJECTED",
                None,
                Some("User declined"),
                r#"[]"#,
                future_exp.as_str(),
            ),
            _ => (
                "transfer",
                XLM_SAC,
                "transfer",
                Some(SAMPLE_RECIPIENT),
                "APPROVED_SETTLED",
                Some("0123456789abcdef"),
                None,
                r#"["NEW_RECIPIENT"]"#,
                future_exp.as_str(),
            ),
        };

        let approval_id = format!("apr_sum_{i:03}");
        let amount_stroops = ((i + 1) * 10_000).to_string();
        let summary = format!("Approval summary #{i}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: TEST_TOKEN,
                kind,
                status,
                asset_or_contract: asset,
                method,
                recipient,
                amount_stroops: &amount_stroops,
                args_json: r#"{"to":"GAAA","amount":"10000"}"#,
                unsigned_xdr: "AAAA_SAMPLE_XDR",
                risk_flags_json: risk_flags,
                summary: &summary,
                tx_hash,
                error_message,
                expires_at,
                created_at: &created_at,
                updated_at: Some(updated_at.as_str()),
            },
        )
        .await;
    }

    let other_ts = format_rfc3339(base + TimeDelta::seconds(10));
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "apr_other_wallet",
            c_address: OTHER_WALLET,
            token_id: "tok_other",
            status: "PENDING_APPROVAL",
            amount_stroops: "999999",
            summary: "Other wallet approval",
            expires_at: &future_exp,
            created_at: &other_ts,
            ..Default::default()
        },
    )
    .await;

    tx.commit().await.expect("commit seed tx");

    // 1. Verify stale PENDING_APPROVAL is expired on read and limit 0 clamps to 1.
    let clamped_low = db
        .list_approval_summaries_for_wallet(TEST_WALLET, None, 0)
        .await
        .expect("list_approval_summaries_for_wallet(0)");
    assert_eq!(clamped_low.len(), 1, "limit 0 must clamp to 1");
    assert_eq!(clamped_low[0].approval_id, "apr_sum_104");
    assert_eq!(clamped_low[0].status, ApprovalStatus::Expired);
    assert_eq!(
        clamped_low[0].risk_flags,
        vec![RiskFlag::NewRecipient, RiskFlag::LargeAmount]
    );

    // 2. Verify limit 200 clamps to 100 and matches list_approvals_for_wallet field-for-field.
    let summaries = db
        .list_approval_summaries_for_wallet(TEST_WALLET, None, 200)
        .await
        .expect("list_approval_summaries_for_wallet(200)");
    let full = db
        .list_approvals_for_wallet(TEST_WALLET, None, 200)
        .await
        .expect("list_approvals_for_wallet(200)");

    assert_eq!(summaries.len(), 100, "limit 200 must clamp to 100");
    assert_eq!(summaries.len(), full.len());

    for (s, f) in summaries.iter().zip(full.iter()) {
        assert_eq!(s.approval_id, f.approval_id);
        assert_eq!(s.c_address, f.c_address);
        assert_eq!(s.token_id, f.token_id);
        assert_eq!(s.kind, f.kind);
        assert_eq!(s.status, f.status);
        assert_eq!(s.asset_or_contract, f.asset_or_contract);
        assert_eq!(s.method, f.method);
        assert_eq!(s.recipient, f.recipient);
        assert_eq!(s.amount_stroops, f.amount_stroops);
        assert_eq!(s.risk_flags, f.risk_flags);
        assert_eq!(s.summary, f.summary);
        assert_eq!(s.tx_hash, f.tx_hash);
        assert_eq!(s.error_message, f.error_message);
        assert_eq!(s.expires_at, f.expires_at);
        assert_eq!(s.created_at, f.created_at);
        assert_eq!(s.updated_at, f.updated_at);
    }

    // 3. Verify status filter returns only matching rows for TEST_WALLET.
    let pending = db
        .list_approval_summaries_for_wallet(TEST_WALLET, Some(ApprovalStatus::PendingApproval), 50)
        .await
        .expect("list pending summaries");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].approval_id, "apr_sum_103");
    assert_eq!(pending[0].kind, ApprovalKind::ContractCall);
    assert_eq!(pending[0].risk_flags, vec![RiskFlag::UnverifiedContract]);

    let rejected = db
        .list_approval_summaries_for_wallet(TEST_WALLET, Some(ApprovalStatus::Rejected), 50)
        .await
        .expect("list rejected summaries");
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].approval_id, "apr_sum_102");
    assert_eq!(rejected[0].error_message.as_deref(), Some("User declined"));

    // 4. Verify serialized JSON omits unsigned_xdr and args_json while preserving risk_flags.
    let serialized = serde_json::to_value(&pending[0]).expect("serialize summary");
    assert!(serialized.get("unsigned_xdr").is_none());
    assert!(serialized.get("args_json").is_none());
    assert_eq!(
        serialized["risk_flags"],
        serde_json::json!(["UNVERIFIED_CONTRACT"])
    );

    // 5. Verify EXPLAIN QUERY PLAN for both unfiltered and status-filtered summary queries.
    sqlx::query("ANALYZE")
        .execute(db.pool())
        .await
        .expect("analyze");

    let unfiltered_plan = explain_bound_query_plan(
        &db,
        sqlx::query(
            "EXPLAIN QUERY PLAN
             SELECT approval_id, c_address, token_id, kind, status, asset_or_contract,
                    method, recipient, amount_stroops, risk_flags_json, summary,
                    tx_hash, error_message, expires_at, created_at, updated_at
             FROM approval_requests
             WHERE c_address = ?
             ORDER BY created_at DESC LIMIT ?",
        )
        .bind(TEST_WALLET)
        .bind(50i64),
    )
    .await
    .join("\n");
    assert!(
        unfiltered_plan.contains("idx_approvals_wallet_created"),
        "expected idx_approvals_wallet_created in plan, got:\n{unfiltered_plan}"
    );
    assert!(
        !unfiltered_plan.contains("TEMP B-TREE"),
        "unexpected TEMP B-TREE in unfiltered summary plan:\n{unfiltered_plan}"
    );

    let filtered_plan = explain_bound_query_plan(
        &db,
        sqlx::query(
            "EXPLAIN QUERY PLAN
             SELECT approval_id, c_address, token_id, kind, status, asset_or_contract,
                    method, recipient, amount_stroops, risk_flags_json, summary,
                    tx_hash, error_message, expires_at, created_at, updated_at
             FROM approval_requests
             WHERE c_address = ? AND status = ?
             ORDER BY created_at DESC LIMIT ?",
        )
        .bind(TEST_WALLET)
        .bind(ApprovalStatus::ApprovedSettled.as_str())
        .bind(50i64),
    )
    .await
    .join("\n");
    assert!(
        filtered_plan.contains("idx_approvals_wallet_status"),
        "expected idx_approvals_wallet_status in plan, got:\n{filtered_plan}"
    );
    assert!(
        !filtered_plan.contains("TEMP B-TREE"),
        "unexpected TEMP B-TREE in filtered summary plan:\n{filtered_plan}"
    );
}

#[tokio::test]
async fn summary_query_skips_corrupt_args_json_and_large_unsigned_xdr() {
    let db = TurqDb::connect(":memory:").await.expect("connect");
    seed_wallet_and_token(&db, &TokenSeed::new(TEST_WALLET, TEST_TOKEN)).await;

    let now = Utc::now();
    let created_at = format_rfc3339(now);
    let expires_at = format_rfc3339(now + TimeDelta::hours(2));
    let large_xdr = "X".repeat(32 * 1024);

    let mut tx = db.pool().begin().await.expect("begin seed tx");
    insert_approval(
        &mut *tx,
        &ApprovalRowSeed {
            approval_id: "apr_corrupt_args_1",
            c_address: TEST_WALLET,
            token_id: TEST_TOKEN,
            status: "PENDING_APPROVAL",
            amount_stroops: "25000000",
            args_json: "<<<NOT_VALID_JSON_ARGS_SENTINEL>>>",
            unsigned_xdr: &large_xdr,
            risk_flags_json: r#"["NEW_RECIPIENT","LARGE_AMOUNT"]"#,
            summary: "Transfer 2.5 XLM",
            expires_at: &expires_at,
            created_at: &created_at,
            ..Default::default()
        },
    )
    .await;
    tx.commit().await.expect("commit seed tx");

    // Projected summary query must succeed without reading unsigned_xdr or parsing args_json.
    let summaries = db
        .list_approval_summaries_for_wallet(TEST_WALLET, None, 10)
        .await
        .expect("list_approval_summaries_for_wallet must succeed on corrupt args_json");
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].approval_id, "apr_corrupt_args_1");
    assert_eq!(summaries[0].amount_stroops, StroopAmount(25_000_000));
    assert_eq!(
        summaries[0].risk_flags,
        vec![RiskFlag::NewRecipient, RiskFlag::LargeAmount]
    );
    assert_eq!(summaries[0].summary, "Transfer 2.5 XLM");

    // Status-filtered variant must also succeed without touching args_json/unsigned_xdr.
    let filtered = db
        .list_approval_summaries_for_wallet(TEST_WALLET, Some(ApprovalStatus::PendingApproval), 10)
        .await
        .expect("status-filtered summary query must succeed on corrupt args_json");
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].approval_id, "apr_corrupt_args_1");

    // Full list_approvals_for_wallet must still fail because it parses args_json.
    let full_err = db
        .list_approvals_for_wallet(TEST_WALLET, None, 10)
        .await
        .expect_err("list_approvals_for_wallet must fail on corrupt args_json");
    assert!(
        full_err.to_string().contains("corrupt args_json"),
        "expected corrupt args_json error from full query, got: {full_err}"
    );
}

#[tokio::test]
async fn benchmark_list_approval_summaries_vs_list_approvals_100_rows() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("approval_summary_bench.db");
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet_and_token(&db, &TokenSeed::new(TEST_WALLET, TEST_TOKEN)).await;

    let now = Utc::now();
    let future_exp = format_rfc3339(now + TimeDelta::hours(12));

    // Realistic multi-kilobyte unsigned_xdr (~8 KiB) and args_json (~2.5 KiB) payloads.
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
    let realistic_risk_flags =
        r#"["NEW_RECIPIENT","UNVERIFIED_CONTRACT","LARGE_AMOUNT","HIGH_DAILY_UTILIZATION"]"#;

    let num_rows = 100i64;
    let mut tx = db.pool().begin().await.expect("begin seed tx");
    for i in 0..num_rows {
        let ts = format_rfc3339(now - TimeDelta::seconds(num_rows - i));
        let approval_id = format!("apr_bench_{i:03}");
        let summary = format!("Benchmarked approval row #{i}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id: TEST_TOKEN,
                kind: if i % 2 == 0 {
                    "transfer"
                } else {
                    "contract_call"
                },
                status: "APPROVED_SETTLED",
                asset_or_contract: if i % 2 == 0 { XLM_SAC } else { SAMPLE_CONTRACT },
                method: if i % 2 == 0 { "transfer" } else { "swap" },
                amount_stroops: "10000000",
                args_json: &realistic_args,
                unsigned_xdr: &realistic_xdr,
                risk_flags_json: realistic_risk_flags,
                summary: &summary,
                tx_hash: Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
                expires_at: &future_exp,
                created_at: &ts,
                ..Default::default()
            },
        )
        .await;
    }
    tx.commit().await.expect("commit 100 benchmark rows");

    // Warm up SQLite page cache and measure serialized JSON response byte sizes.
    let baseline_rows = db
        .list_approvals_for_wallet(TEST_WALLET, None, 100)
        .await
        .expect("warmup baseline");
    let summary_rows = db
        .list_approval_summaries_for_wallet(TEST_WALLET, None, 100)
        .await
        .expect("warmup summaries");
    assert_eq!(baseline_rows.len(), 100);
    assert_eq!(summary_rows.len(), 100);

    let baseline_json_bytes = serde_json::to_vec(&serde_json::json!({
        "approvals": baseline_rows
    }))
    .expect("serialize baseline")
    .len();
    let summary_json_bytes = serde_json::to_vec(&serde_json::json!({
        "approvals": summary_rows
    }))
    .expect("serialize summaries")
    .len();

    let rounds = 5usize;
    let iters_per_round = 40usize;

    let mut baseline_ms = Vec::with_capacity(rounds);
    let mut summary_ms = Vec::with_capacity(rounds);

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
                .list_approval_summaries_for_wallet(TEST_WALLET, None, 100)
                .await
                .expect("projected list_approval_summaries_for_wallet");
            assert_eq!(rows.len(), 100);
        }
        summary_ms.push(start.elapsed().as_secs_f64() * 1000.0 / iters_per_round as f64);
    }

    baseline_ms.sort_by(|a, b| a.total_cmp(b));
    summary_ms.sort_by(|a, b| a.total_cmp(b));

    let baseline_median = baseline_ms[rounds / 2];
    let summary_median = summary_ms[rounds / 2];
    let speedup = baseline_median / summary_median;
    let size_reduction_pct =
        (1.0 - (summary_json_bytes as f64 / baseline_json_bytes as f64)) * 100.0;

    eprintln!(
        "approval summaries benchmark (100 rows, ~{}B xdr, ~{}B args_json, {iters_per_round} calls/round):",
        realistic_xdr.len(),
        realistic_args.len()
    );
    eprintln!(
        "  baseline list_approvals_for_wallet:          median={baseline_median:.3} ms/call, json={baseline_json_bytes} bytes (samples={baseline_ms:.3?})"
    );
    eprintln!(
        "  projected list_approval_summaries_for_wallet: median={summary_median:.3} ms/call ({speedup:.2}x faster), json={summary_json_bytes} bytes ({size_reduction_pct:.1}% smaller, samples={summary_ms:.3?})"
    );

    assert!(
        summary_median < baseline_median,
        "expected projected summary query ({summary_median:.3} ms) to be faster than full query ({baseline_median:.3} ms)"
    );
    assert!(
        summary_json_bytes < baseline_json_bytes,
        "expected projected JSON size ({summary_json_bytes} B) to be smaller than full JSON size ({baseline_json_bytes} B)"
    );
}
