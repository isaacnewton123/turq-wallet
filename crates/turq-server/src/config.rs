//! Runtime configuration for `turq-server`, loaded from environment variables.

use std::path::PathBuf;

use turq_types::{
    StroopAmount, STELLAR_TESTNET_FRIENDBOT_URL, STELLAR_TESTNET_HORIZON_URL,
    STELLAR_TESTNET_PASSPHRASE, STELLAR_TESTNET_RPC_URL,
};

/// Server configuration parameters.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    /// Socket address for HTTP & Streamable MCP binding (e.g. `127.0.0.1:4000`).
    pub bind_addr: String,
    /// SQLite database file path or `:memory:`.
    pub db_path: String,
    /// Path where the server's Ed25519 Testnet relayer/faucet key is persisted.
    pub relayer_key_path: PathBuf,
    /// Public web wallet base URL used to build `approval_url` links and CORS origin rules.
    pub wallet_web_url: String,
    /// Additional allowed browser CORS origins parsed from `TURQ_CORS_ORIGINS`.
    pub cors_origins: Vec<String>,
    /// Optional public base URL for `turq-server` (used to advertise canonical `/mcp` URLs behind proxies).
    pub public_api_url: Option<String>,
    /// Whether to trust `CF-Connecting-IP` / `X-Forwarded-For` proxy headers for per-IP rate limits.
    pub trust_proxy_headers: bool,
    /// Stellar network passphrase (`Test SDF Network ; September 2015` on Testnet).
    pub network_passphrase: String,
    /// Soroban JSON-RPC endpoint URL.
    pub stellar_rpc_url: String,
    /// Stellar Horizon REST endpoint URL.
    pub stellar_horizon_url: String,
    /// Optional StellarExpert Explorer REST API base URL for full C... account history.
    pub stellar_expert_api_url: Option<String>,
    /// Stellar Friendbot URL (`None` disables automatic Testnet Friendbot funding).
    pub friendbot_url: Option<String>,
    /// Optional deployed `TurqFactory` contract ID override.
    pub factory_contract_id: Option<String>,
    /// Optional deployed `TurqPulse` contract ID override.
    pub pulse_contract_id: Option<String>,
    /// Directory containing compiled `turq_*.wasm` artifacts for auto-bootstrap.
    pub wasm_artifacts_dir: PathBuf,
    /// Faucet drip amount in stroops per `POST /api/v1/accounts/{c_address}/fund` call.
    pub faucet_drip_stroops: StroopAmount,
    /// Maximum allowed Soroban `minResourceFee` (stroops) sponsored by the relayer.
    pub max_resource_fee_stroops: u64,
    /// Maximum allowed inclusion fee (stroops) paid per sponsored transaction.
    pub max_inclusion_fee_stroops: u64,
    /// Per-IP hourly cap on new smart account deployments.
    pub deploy_ip_hourly_limit: usize,
    /// Global hourly cap on new smart account deployments.
    pub deploy_global_hourly_limit: usize,
    /// Cooldown seconds between faucet drips to the same `C...` Smart Account.
    pub fund_cooldown_secs: u64,
    /// Per-IP hourly cap on faucet drip requests.
    pub fund_ip_hourly_limit: usize,
    /// Global hourly cap on faucet drip requests.
    pub fund_global_hourly_limit: usize,
    /// Per-IP hourly cap on sponsored transaction submissions.
    pub sponsor_ip_hourly_limit: usize,
    /// Per-wallet hourly cap on sponsored transaction submissions.
    pub sponsor_wallet_hourly_limit: usize,
    /// Global hourly cap on sponsored transaction submissions.
    pub sponsor_global_hourly_limit: usize,
    /// Per-IP hourly cap on transaction preparation (Recording Mode simulation) requests.
    pub prepare_ip_hourly_limit: usize,
    /// Global hourly cap on transaction preparation (Recording Mode simulation) requests.
    pub prepare_global_hourly_limit: usize,
    /// Per-IP hourly cap on browser pairing session starts.
    pub pairing_ip_hourly_limit: usize,
    /// Global hourly cap on browser pairing session starts.
    pub pairing_global_hourly_limit: usize,
    /// Allowed `Host` header values for Streamable HTTP MCP DNS-rebinding defense.
    pub mcp_allowed_hosts: Vec<String>,
    /// Validity TTL in seconds for newly created agent approval proposals (default 600s).
    pub approval_ttl_secs: u64,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            bind_addr: "127.0.0.1:4000".to_owned(),
            db_path: "./data/turq.db".to_owned(),
            relayer_key_path: PathBuf::from("./data/relayer.key"),
            wallet_web_url: "http://localhost:3000".to_owned(),
            cors_origins: Vec::new(),
            public_api_url: None,
            trust_proxy_headers: false,
            network_passphrase: STELLAR_TESTNET_PASSPHRASE.to_owned(),
            stellar_rpc_url: STELLAR_TESTNET_RPC_URL.to_owned(),
            stellar_horizon_url: STELLAR_TESTNET_HORIZON_URL.to_owned(),
            stellar_expert_api_url: Some("https://api.stellar.expert/explorer/testnet".to_owned()),
            friendbot_url: Some(STELLAR_TESTNET_FRIENDBOT_URL.to_owned()),
            factory_contract_id: None,
            pulse_contract_id: None,
            wasm_artifacts_dir: PathBuf::from("./target/wasm32v1-none/release"),
            faucet_drip_stroops: StroopAmount(1_000_000_000),
            max_resource_fee_stroops: 150_000_000,
            max_inclusion_fee_stroops: 1_000_000,
            deploy_ip_hourly_limit: 10,
            deploy_global_hourly_limit: 100,
            fund_cooldown_secs: 3_600,
            fund_ip_hourly_limit: 10,
            fund_global_hourly_limit: 100,
            sponsor_ip_hourly_limit: 60,
            sponsor_wallet_hourly_limit: 30,
            sponsor_global_hourly_limit: 300,
            prepare_ip_hourly_limit: 60,
            prepare_global_hourly_limit: 300,
            pairing_ip_hourly_limit: 30,
            pairing_global_hourly_limit: 300,
            mcp_allowed_hosts: vec![
                "localhost".to_owned(),
                "127.0.0.1".to_owned(),
                "::1".to_owned(),
            ],
            approval_ttl_secs: 600,
        }
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn env_parse<T: std::str::FromStr>(key: &str, default: T) -> T {
    env_non_empty(key)
        .and_then(|v| v.parse::<T>().ok())
        .unwrap_or(default)
}

fn env_parse_bool(key: &str, default: bool) -> bool {
    env_non_empty(key).map_or(default, |raw| {
        matches!(raw.to_ascii_lowercase().as_str(), "1" | "true" | "yes")
    })
}

impl ServerConfig {
    /// Loads configuration from environment variables, falling back to [`Default`].
    #[must_use]
    pub fn from_env() -> Self {
        let defaults = Self::default();
        let faucet_drip = env_non_empty("TURQ_FAUCET_DRIP_STROOPS")
            .and_then(|v| v.parse::<StroopAmount>().ok())
            .filter(|amt| amt.as_i128() > 0)
            .unwrap_or(defaults.faucet_drip_stroops);

        let friendbot_url = match std::env::var("STELLAR_FRIENDBOT_URL") {
            Ok(v) if v.trim().is_empty() => None,
            Ok(v) => Some(v.trim().to_owned()),
            Err(_) => defaults.friendbot_url,
        };

        let mcp_allowed_hosts = env_non_empty("TURQ_MCP_ALLOWED_HOSTS")
            .map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or(defaults.mcp_allowed_hosts);

        let cors_origins = env_non_empty("TURQ_CORS_ORIGINS")
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().trim_end_matches('/'))
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();

        let stellar_rpc_url = env_non_empty("STELLAR_RPC_URL").unwrap_or(defaults.stellar_rpc_url);
        let stellar_expert_api_url = match std::env::var("STELLAR_EXPERT_API_URL") {
            Ok(v) if v.trim().is_empty() => None,
            Ok(v) => Some(v.trim().trim_end_matches('/').to_owned()),
            Err(_) => {
                if stellar_rpc_url.contains("soroban-testnet.stellar.org") {
                    Some("https://api.stellar.expert/explorer/testnet".to_owned())
                } else {
                    None
                }
            }
        };

        Self {
            bind_addr: env_non_empty("TURQ_BIND_ADDR").unwrap_or(defaults.bind_addr),
            db_path: env_non_empty("TURQ_DB_PATH").unwrap_or(defaults.db_path),
            relayer_key_path: env_non_empty("TURQ_RELAYER_KEY_PATH")
                .map(PathBuf::from)
                .unwrap_or(defaults.relayer_key_path),
            wallet_web_url: env_non_empty("TURQ_WALLET_WEB_URL").unwrap_or(defaults.wallet_web_url),
            cors_origins,
            public_api_url: env_non_empty("TURQ_PUBLIC_API_URL"),
            trust_proxy_headers: env_parse_bool(
                "TURQ_TRUST_PROXY_HEADERS",
                defaults.trust_proxy_headers,
            ),
            network_passphrase: env_non_empty("STELLAR_NETWORK_PASSPHRASE")
                .unwrap_or(defaults.network_passphrase),
            stellar_rpc_url,
            stellar_horizon_url: env_non_empty("STELLAR_HORIZON_URL")
                .unwrap_or(defaults.stellar_horizon_url),
            stellar_expert_api_url,
            friendbot_url,
            factory_contract_id: env_non_empty("TURQ_FACTORY_CONTRACT_ID"),
            pulse_contract_id: env_non_empty("TURQ_PULSE_CONTRACT_ID"),
            wasm_artifacts_dir: env_non_empty("TURQ_WASM_ARTIFACTS_DIR")
                .map(PathBuf::from)
                .unwrap_or(defaults.wasm_artifacts_dir),
            faucet_drip_stroops: faucet_drip,
            max_resource_fee_stroops: env_parse(
                "TURQ_MAX_RESOURCE_FEE_STROOPS",
                defaults.max_resource_fee_stroops,
            ),
            max_inclusion_fee_stroops: env_parse(
                "TURQ_MAX_INCLUSION_FEE_STROOPS",
                defaults.max_inclusion_fee_stroops,
            ),
            deploy_ip_hourly_limit: env_parse(
                "TURQ_DEPLOY_IP_HOURLY_LIMIT",
                defaults.deploy_ip_hourly_limit,
            ),
            deploy_global_hourly_limit: env_parse(
                "TURQ_DEPLOY_GLOBAL_HOURLY_LIMIT",
                defaults.deploy_global_hourly_limit,
            ),
            fund_cooldown_secs: env_parse("TURQ_FUND_COOLDOWN_SECS", defaults.fund_cooldown_secs),
            fund_ip_hourly_limit: env_parse(
                "TURQ_FUND_IP_HOURLY_LIMIT",
                defaults.fund_ip_hourly_limit,
            ),
            fund_global_hourly_limit: env_parse(
                "TURQ_FUND_GLOBAL_HOURLY_LIMIT",
                defaults.fund_global_hourly_limit,
            ),
            sponsor_ip_hourly_limit: env_parse(
                "TURQ_SPONSOR_IP_HOURLY_LIMIT",
                defaults.sponsor_ip_hourly_limit,
            ),
            sponsor_wallet_hourly_limit: env_parse(
                "TURQ_SPONSOR_WALLET_HOURLY_LIMIT",
                defaults.sponsor_wallet_hourly_limit,
            ),
            sponsor_global_hourly_limit: env_parse(
                "TURQ_SPONSOR_GLOBAL_HOURLY_LIMIT",
                defaults.sponsor_global_hourly_limit,
            ),
            prepare_ip_hourly_limit: env_parse(
                "TURQ_PREPARE_IP_HOURLY_LIMIT",
                defaults.prepare_ip_hourly_limit,
            ),
            prepare_global_hourly_limit: env_parse(
                "TURQ_PREPARE_GLOBAL_HOURLY_LIMIT",
                defaults.prepare_global_hourly_limit,
            ),
            pairing_ip_hourly_limit: env_parse(
                "TURQ_PAIRING_IP_HOURLY_LIMIT",
                defaults.pairing_ip_hourly_limit,
            ),
            pairing_global_hourly_limit: env_parse(
                "TURQ_PAIRING_GLOBAL_HOURLY_LIMIT",
                defaults.pairing_global_hourly_limit,
            ),
            mcp_allowed_hosts,
            approval_ttl_secs: env_parse("TURQ_APPROVAL_TTL_SECS", defaults.approval_ttl_secs),
        }
    }
}
