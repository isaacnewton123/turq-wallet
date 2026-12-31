//! Runtime configuration for `turq-server`, loaded from environment variables.

use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::PathBuf,
    str::FromStr,
};

use turq_types::{
    StroopAmount, STELLAR_TESTNET_FRIENDBOT_URL, STELLAR_TESTNET_HORIZON_URL,
    STELLAR_TESTNET_PASSPHRASE, STELLAR_TESTNET_RPC_URL,
};

/// Forwarded client IP header mode used when `trust_proxy_headers` is enabled
/// and the direct TCP peer matches `trusted_proxies`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ProxyHeaderMode {
    /// Extract the rightmost untrusted IP from `X-Forwarded-For` (default).
    #[default]
    XForwardedFor,
    /// Extract the client IP from `CF-Connecting-IP` (for Cloudflare deployments only).
    CfConnectingIp,
}

impl FromStr for ProxyHeaderMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "x-forwarded-for" | "xff" => Ok(Self::XForwardedFor),
            "cf-connecting-ip" | "cloudflare" => Ok(Self::CfConnectingIp),
            other => Err(format!(
                "unsupported proxy header mode '{other}'; expected 'x-forwarded-for' or 'cf-connecting-ip'"
            )),
        }
    }
}

/// An IP address or CIDR range identifying a trusted reverse proxy peer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrustedProxyRange {
    network: IpAddr,
    prefix_len: u8,
}

impl TrustedProxyRange {
    /// Creates a range matching a single IP address (`/32` for IPv4, `/128` for IPv6).
    #[must_use]
    pub const fn from_ip(ip: IpAddr) -> Self {
        let prefix_len = match ip {
            IpAddr::V4(_) => 32,
            IpAddr::V6(_) => 128,
        };
        Self {
            network: ip,
            prefix_len,
        }
    }

    /// Returns `true` if `ip` falls within this trusted proxy IP or CIDR range.
    #[must_use]
    pub fn contains(&self, ip: IpAddr) -> bool {
        if self.matches_raw(ip) {
            return true;
        }
        let canonical = ip.to_canonical();
        canonical != ip && self.matches_raw(canonical)
    }

    fn matches_raw(&self, ip: IpAddr) -> bool {
        match (self.network, ip) {
            (IpAddr::V4(net), IpAddr::V4(candidate)) => {
                let mask = ipv4_mask(self.prefix_len);
                (u32::from(net) & mask) == (u32::from(candidate) & mask)
            }
            (IpAddr::V6(net), IpAddr::V6(candidate)) => {
                let mask = ipv6_mask(self.prefix_len);
                (u128::from(net) & mask) == (u128::from(candidate) & mask)
            }
            _ => false,
        }
    }
}

fn ipv4_mask(prefix_len: u8) -> u32 {
    if prefix_len == 0 {
        0
    } else {
        !0u32 << (32 - prefix_len)
    }
}

fn ipv6_mask(prefix_len: u8) -> u128 {
    if prefix_len == 0 {
        0
    } else {
        !0u128 << (128 - prefix_len)
    }
}

impl FromStr for TrustedProxyRange {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err("empty trusted proxy entry".to_owned());
        }
        if let Some((addr_part, prefix_part)) = trimmed.split_once('/') {
            if prefix_part.contains('/') {
                return Err(format!("invalid CIDR '{trimmed}'"));
            }
            let addr = addr_part
                .trim()
                .parse::<IpAddr>()
                .map_err(|_| format!("invalid IP address in CIDR '{trimmed}'"))?;
            let prefix_len = prefix_part
                .trim()
                .parse::<u8>()
                .map_err(|_| format!("invalid CIDR prefix length in '{trimmed}'"))?;
            match addr {
                IpAddr::V4(v4) if prefix_len <= 32 => {
                    let masked = Ipv4Addr::from(u32::from(v4) & ipv4_mask(prefix_len));
                    Ok(Self {
                        network: IpAddr::V4(masked),
                        prefix_len,
                    })
                }
                IpAddr::V6(v6) if prefix_len <= 128 => {
                    let masked = Ipv6Addr::from(u128::from(v6) & ipv6_mask(prefix_len));
                    Ok(Self {
                        network: IpAddr::V6(masked),
                        prefix_len,
                    })
                }
                _ => Err(format!("CIDR prefix length out of range in '{trimmed}'")),
            }
        } else {
            let addr = trimmed
                .parse::<IpAddr>()
                .map_err(|_| format!("invalid IP address '{trimmed}'"))?;
            Ok(Self::from_ip(addr))
        }
    }
}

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
    /// Whether to trust forwarded client IP proxy headers for per-IP rate limits when the direct
    /// TCP peer matches [`Self::trusted_proxies`].
    pub trust_proxy_headers: bool,
    /// Allowlisted reverse proxy IP addresses or CIDRs (`TURQ_TRUSTED_PROXIES`).
    pub trusted_proxies: Vec<TrustedProxyRange>,
    /// Which forwarded client IP header to trust (`TURQ_PROXY_HEADER_MODE`).
    pub proxy_header_mode: ProxyHeaderMode,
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
    /// Per-IP hourly cap on Streamable HTTP `/mcp` requests.
    pub mcp_ip_hourly_limit: usize,
    /// Global hourly cap on Streamable HTTP `/mcp` requests.
    pub mcp_global_hourly_limit: usize,
    /// Per-IP hourly cap on public RPC-proxying REST endpoints (pre-RPC read/preflight budget).
    pub public_rpc_ip_hourly_limit: usize,
    /// Global hourly cap on public RPC-proxying REST endpoints (pre-RPC read/preflight budget).
    pub public_rpc_global_hourly_limit: usize,
    /// Per-IP hourly cap on pre-authentication admin and sponsor endpoints (before Soroban RPC lookups).
    pub admin_auth_ip_hourly_limit: usize,
    /// Global hourly cap on pre-authentication admin and sponsor endpoints (before Soroban RPC lookups).
    pub admin_auth_global_hourly_limit: usize,
    /// Cache TTL in seconds for upstream RPC probes in `GET /api/v1/health` (`0` disables caching).
    pub health_cache_ttl_secs: u64,
    /// Maximum concurrent Streamable HTTP `/mcp` sessions across all tokens.
    pub mcp_max_sessions_global: usize,
    /// Maximum concurrent Streamable HTTP `/mcp` sessions per scoped agent token.
    pub mcp_max_sessions_per_token: usize,
    /// Idle keep-alive timeout in seconds for Streamable HTTP `/mcp` sessions (default 60s).
    pub mcp_session_keep_alive_secs: u64,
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
            trusted_proxies: Vec::new(),
            proxy_header_mode: ProxyHeaderMode::XForwardedFor,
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
            mcp_ip_hourly_limit: 600,
            mcp_global_hourly_limit: 3_000,
            public_rpc_ip_hourly_limit: 300,
            public_rpc_global_hourly_limit: 3_000,
            admin_auth_ip_hourly_limit: 300,
            admin_auth_global_hourly_limit: 3_000,
            health_cache_ttl_secs: 5,
            mcp_max_sessions_global: 128,
            mcp_max_sessions_per_token: 32,
            mcp_session_keep_alive_secs: 60,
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

        let trusted_proxies = env_non_empty("TURQ_TRUSTED_PROXIES")
            .map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .filter_map(|entry| match entry.parse::<TrustedProxyRange>() {
                        Ok(range) => Some(range),
                        Err(err) => {
                            tracing::warn!(
                                entry = %entry,
                                error = %err,
                                "ignoring invalid TURQ_TRUSTED_PROXIES entry"
                            );
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let proxy_header_mode = env_non_empty("TURQ_PROXY_HEADER_MODE")
            .map(|raw| match raw.parse::<ProxyHeaderMode>() {
                Ok(mode) => mode,
                Err(err) => {
                    tracing::warn!(
                        value = %raw,
                        error = %err,
                        "invalid TURQ_PROXY_HEADER_MODE; falling back to x-forwarded-for"
                    );
                    defaults.proxy_header_mode
                }
            })
            .unwrap_or(defaults.proxy_header_mode);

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
            trusted_proxies,
            proxy_header_mode,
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
            mcp_ip_hourly_limit: env_parse(
                "TURQ_MCP_IP_HOURLY_LIMIT",
                defaults.mcp_ip_hourly_limit,
            ),
            mcp_global_hourly_limit: env_parse(
                "TURQ_MCP_GLOBAL_HOURLY_LIMIT",
                defaults.mcp_global_hourly_limit,
            ),
            public_rpc_ip_hourly_limit: env_parse(
                "TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT",
                defaults.public_rpc_ip_hourly_limit,
            ),
            public_rpc_global_hourly_limit: env_parse(
                "TURQ_PUBLIC_RPC_GLOBAL_HOURLY_LIMIT",
                defaults.public_rpc_global_hourly_limit,
            ),
            admin_auth_ip_hourly_limit: env_parse(
                "TURQ_ADMIN_AUTH_IP_HOURLY_LIMIT",
                defaults.admin_auth_ip_hourly_limit,
            ),
            admin_auth_global_hourly_limit: env_parse(
                "TURQ_ADMIN_AUTH_GLOBAL_HOURLY_LIMIT",
                defaults.admin_auth_global_hourly_limit,
            ),
            health_cache_ttl_secs: env_parse(
                "TURQ_HEALTH_CACHE_TTL_SECS",
                defaults.health_cache_ttl_secs,
            ),
            mcp_max_sessions_global: env_parse(
                "TURQ_MCP_MAX_SESSIONS_GLOBAL",
                defaults.mcp_max_sessions_global,
            ),
            mcp_max_sessions_per_token: env_parse(
                "TURQ_MCP_MAX_SESSIONS_PER_TOKEN",
                defaults.mcp_max_sessions_per_token,
            ),
            mcp_session_keep_alive_secs: env_parse(
                "TURQ_MCP_SESSION_KEEP_ALIVE_SECS",
                defaults.mcp_session_keep_alive_secs,
            )
            .max(1),
            mcp_allowed_hosts,
            approval_ttl_secs: env_parse("TURQ_APPROVAL_TTL_SECS", defaults.approval_ttl_secs),
        }
    }

    /// Returns `true` if `ip` matches any entry in [`Self::trusted_proxies`].
    #[must_use]
    pub fn is_trusted_proxy(&self, ip: IpAddr) -> bool {
        self.trusted_proxies.iter().any(|range| range.contains(ip))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusted_proxy_range_parses_and_matches_ipv4_and_ipv6() {
        let single_v4: TrustedProxyRange = "127.0.0.1".parse().expect("single v4");
        assert!(single_v4.contains(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(!single_v4.contains(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2))));
        // IPv4-mapped IPv6 address matches its canonical IPv4 peer.
        let mapped_localhost: IpAddr = "::ffff:127.0.0.1".parse().expect("mapped v4");
        assert!(single_v4.contains(mapped_localhost));

        let cidr_v4: TrustedProxyRange = "10.0.0.5/8".parse().expect("cidr v4");
        assert!(cidr_v4.contains(IpAddr::V4(Ipv4Addr::new(10, 255, 0, 1))));
        assert!(!cidr_v4.contains(IpAddr::V4(Ipv4Addr::new(11, 0, 0, 1))));

        let zero_v4: TrustedProxyRange = "0.0.0.0/0".parse().expect("zero v4");
        assert!(zero_v4.contains(IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10))));

        let cidr_v6: TrustedProxyRange = "fd00::1/64".parse().expect("cidr v6");
        assert!(cidr_v6.contains("fd00::abcd".parse().expect("v6 in range")));
        assert!(!cidr_v6.contains("fd01::1".parse().expect("v6 out of range")));

        let zero_v6: TrustedProxyRange = "::/0".parse().expect("zero v6");
        assert!(zero_v6.contains("2001:db8::1".parse().expect("v6")));

        assert!("".parse::<TrustedProxyRange>().is_err());
        assert!("not-an-ip".parse::<TrustedProxyRange>().is_err());
        assert!("10.0.0.0/33".parse::<TrustedProxyRange>().is_err());
        assert!("fd00::/129".parse::<TrustedProxyRange>().is_err());
        assert!("10.0.0.0/8/16".parse::<TrustedProxyRange>().is_err());
    }

    #[test]
    fn proxy_header_mode_parses_known_values() {
        assert_eq!(
            "x-forwarded-for".parse::<ProxyHeaderMode>().expect("xff"),
            ProxyHeaderMode::XForwardedFor
        );
        assert_eq!(
            "XFF".parse::<ProxyHeaderMode>().expect("xff short"),
            ProxyHeaderMode::XForwardedFor
        );
        assert_eq!(
            "cf-connecting-ip".parse::<ProxyHeaderMode>().expect("cf"),
            ProxyHeaderMode::CfConnectingIp
        );
        assert_eq!(
            "Cloudflare".parse::<ProxyHeaderMode>().expect("cloudflare"),
            ProxyHeaderMode::CfConnectingIp
        );
        assert!("forwarded".parse::<ProxyHeaderMode>().is_err());
    }
}
