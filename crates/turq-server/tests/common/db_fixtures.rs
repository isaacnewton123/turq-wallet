//! Shared SQLite test fixtures, parameter structs, and `EXPLAIN QUERY PLAN`
//! helpers for `turq-server` database integration tests.

#![allow(dead_code)]

use chrono::{TimeDelta, Utc};
use sqlx::{Row, Sqlite, SqliteExecutor};
use turq_server::db::{format_rfc3339, TurqDb};

pub const TEST_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
pub const OTHER_WALLET: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
pub const XLM_SAC: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
pub const SAMPLE_CONTRACT: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4";
pub const SAMPLE_RECIPIENT: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

#[derive(Debug, Clone)]
pub struct TokenSeed<'a> {
    pub token_id: &'a str,
    pub c_address: &'a str,
    pub scopes_json: &'a str,
    pub per_tx_limit_stroop: &'a str,
    pub daily_limit_stroop: &'a str,
    pub created_at: Option<&'a str>,
    pub expires_at: Option<&'a str>,
}

impl<'a> TokenSeed<'a> {
    pub fn new(c_address: &'a str, token_id: &'a str) -> Self {
        Self {
            token_id,
            c_address,
            scopes_json: r#"["propose:transfer","propose:contract_call","read:policy"]"#,
            per_tx_limit_stroop: "100000000000000000000000000000",
            daily_limit_stroop: "100000000000000000000000000000",
            created_at: None,
            expires_at: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ApprovalRowSeed<'a> {
    pub approval_id: &'a str,
    pub c_address: &'a str,
    pub token_id: &'a str,
    pub kind: &'a str,
    pub status: &'a str,
    pub asset_or_contract: &'a str,
    pub method: &'a str,
    pub recipient: Option<&'a str>,
    pub amount_stroops: &'a str,
    pub args_json: &'a str,
    pub unsigned_xdr: &'a str,
    pub risk_flags_json: &'a str,
    pub summary: &'a str,
    pub tx_hash: Option<&'a str>,
    pub error_message: Option<&'a str>,
    pub expires_at: &'a str,
    pub created_at: &'a str,
    /// When `None`, defaults to `created_at`. When `Some("")`, explicitly binds
    /// an empty string.
    pub updated_at: Option<&'a str>,
}

impl Default for ApprovalRowSeed<'_> {
    fn default() -> Self {
        Self {
            approval_id: "",
            c_address: TEST_WALLET,
            token_id: "",
            kind: "transfer",
            status: "PENDING_APPROVAL",
            asset_or_contract: XLM_SAC,
            method: "transfer",
            recipient: Some(SAMPLE_RECIPIENT),
            amount_stroops: "0",
            args_json: "{}",
            unsigned_xdr: "AAAA",
            risk_flags_json: "[]",
            summary: "test approval",
            tx_hash: None,
            error_message: None,
            expires_at: "",
            created_at: "",
            updated_at: None,
        }
    }
}

pub async fn seed_wallet(db: &TurqDb, c_address: &str) {
    db.upsert_wallet(c_address, "aa".repeat(1952).as_str())
        .await
        .expect("upsert wallet");
}

pub async fn seed_token(db: &TurqDb, seed: &TokenSeed<'_>) {
    let now = Utc::now();
    let default_created_at = format_rfc3339(now);
    let default_expires_at = format_rfc3339(now + TimeDelta::days(30));
    let created_at = seed.created_at.unwrap_or(&default_created_at);
    let expires_at = seed.expires_at.unwrap_or(&default_expires_at);

    sqlx::query(
        "INSERT INTO scoped_tokens (
            token_id, c_address, label, token_hash, scopes_json,
            per_tx_limit_stroop, daily_limit_stroop, allowed_recipients,
            allowed_contracts, expires_at, revoked_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, NULL, ?)",
    )
    .bind(seed.token_id)
    .bind(seed.c_address)
    .bind(format!("Token {}", seed.token_id))
    .bind(format!("hash_{}", seed.token_id))
    .bind(seed.scopes_json)
    .bind(seed.per_tx_limit_stroop)
    .bind(seed.daily_limit_stroop)
    .bind(expires_at)
    .bind(created_at)
    .execute(db.pool())
    .await
    .expect("insert scoped_token");
}

pub async fn seed_wallet_and_token(db: &TurqDb, seed: &TokenSeed<'_>) {
    seed_wallet(db, seed.c_address).await;
    seed_token(db, seed).await;
}

pub async fn seed_benchmark_approval_db(
    db_filename: &str,
    token_id: &str,
    risk_flags_json: &str,
    summary_prefix: &str,
) -> (tempfile::TempDir, TurqDb) {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join(db_filename);
    let db = TurqDb::connect(db_path.to_str().expect("utf8 path"))
        .await
        .expect("connect");

    seed_wallet_and_token(&db, &TokenSeed::new(TEST_WALLET, token_id)).await;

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

    let num_rows = 100i64;
    let mut tx = db.pool().begin().await.expect("begin seed tx");
    for i in 0..num_rows {
        let ts = format_rfc3339(now - TimeDelta::seconds(num_rows - i));
        let approval_id = format!("apr_bench_{i:03}");
        let summary = format!("{summary_prefix} #{i}");
        insert_approval(
            &mut *tx,
            &ApprovalRowSeed {
                approval_id: &approval_id,
                c_address: TEST_WALLET,
                token_id,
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
                risk_flags_json,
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

    (dir, db)
}

pub async fn insert_approval<'e, E>(executor: E, row: &ApprovalRowSeed<'_>)
where
    E: SqliteExecutor<'e>,
{
    let updated_at = row.updated_at.unwrap_or(row.created_at);

    sqlx::query(
        "INSERT INTO approval_requests (
            approval_id, c_address, token_id, kind, status, asset_or_contract,
            method, recipient, amount_stroops, args_json, unsigned_xdr,
            risk_flags_json, summary, tx_hash, error_message,
            expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(row.approval_id)
    .bind(row.c_address)
    .bind(row.token_id)
    .bind(row.kind)
    .bind(row.status)
    .bind(row.asset_or_contract)
    .bind(row.method)
    .bind(row.recipient)
    .bind(row.amount_stroops)
    .bind(row.args_json)
    .bind(row.unsigned_xdr)
    .bind(row.risk_flags_json)
    .bind(row.summary)
    .bind(row.tx_hash)
    .bind(row.error_message)
    .bind(row.expires_at)
    .bind(row.created_at)
    .bind(updated_at)
    .execute(executor)
    .await
    .expect("insert approval_request");
}

pub fn query_plan_details(rows: Vec<sqlx::sqlite::SqliteRow>) -> Vec<String> {
    rows.into_iter()
        .map(|row| row.try_get::<String, _>("detail").expect("detail column"))
        .collect()
}

pub async fn explain_query_plan(db: &TurqDb, sql: &str) -> Vec<String> {
    let explain_sql = format!("EXPLAIN QUERY PLAN {sql}");
    let rows = sqlx::query(&explain_sql)
        .fetch_all(db.pool())
        .await
        .expect("EXPLAIN QUERY PLAN");
    query_plan_details(rows)
}

pub async fn explain_bound_query_plan<'q>(
    db: &TurqDb,
    query: sqlx::query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
) -> Vec<String> {
    let rows = query
        .fetch_all(db.pool())
        .await
        .expect("EXPLAIN QUERY PLAN");
    query_plan_details(rows)
}
