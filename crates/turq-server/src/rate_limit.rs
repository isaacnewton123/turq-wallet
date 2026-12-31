//! Sliding-window and cooldown rate limiting for Testnet relayer deploy, faucet, and sponsorship endpoints.

use std::{
    collections::{HashMap, VecDeque},
    hash::Hash,
    net::IpAddr,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

use crate::{config::ServerConfig, error::AppError};

const HOUR: Duration = Duration::from_secs(3_600);
const SWEEP_INTERVAL: Duration = Duration::from_secs(30);
const SWEEP_KEY_THRESHOLD: usize = 256;

/// Threshold configuration for [`EndpointRateLimiter`].
#[derive(Debug, Clone)]
pub struct RateLimitConfig {
    /// Per-IP hourly cap on new Smart Account deployments.
    pub deploy_ip_hourly_limit: usize,
    /// Global hourly cap on new Smart Account deployments.
    pub deploy_global_hourly_limit: usize,
    /// Cooldown duration between faucet drips to the same `C...` Smart Account.
    pub fund_cooldown: Duration,
    /// Per-IP hourly cap on faucet drips.
    pub fund_ip_hourly_limit: usize,
    /// Global hourly cap on faucet drips.
    pub fund_global_hourly_limit: usize,
    /// Per-IP hourly cap on sponsored transactions.
    pub sponsor_ip_hourly_limit: usize,
    /// Per-wallet (`C...`) hourly cap on sponsored transactions.
    pub sponsor_wallet_hourly_limit: usize,
    /// Global hourly cap on sponsored transactions.
    pub sponsor_global_hourly_limit: usize,
    /// Per-IP hourly cap on transaction preparation requests.
    pub prepare_ip_hourly_limit: usize,
    /// Global hourly cap on transaction preparation requests.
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
}

impl From<&ServerConfig> for RateLimitConfig {
    fn from(cfg: &ServerConfig) -> Self {
        Self {
            deploy_ip_hourly_limit: cfg.deploy_ip_hourly_limit,
            deploy_global_hourly_limit: cfg.deploy_global_hourly_limit,
            fund_cooldown: Duration::from_secs(cfg.fund_cooldown_secs),
            fund_ip_hourly_limit: cfg.fund_ip_hourly_limit,
            fund_global_hourly_limit: cfg.fund_global_hourly_limit,
            sponsor_ip_hourly_limit: cfg.sponsor_ip_hourly_limit,
            sponsor_wallet_hourly_limit: cfg.sponsor_wallet_hourly_limit,
            sponsor_global_hourly_limit: cfg.sponsor_global_hourly_limit,
            prepare_ip_hourly_limit: cfg.prepare_ip_hourly_limit,
            prepare_global_hourly_limit: cfg.prepare_global_hourly_limit,
            pairing_ip_hourly_limit: cfg.pairing_ip_hourly_limit,
            pairing_global_hourly_limit: cfg.pairing_global_hourly_limit,
            mcp_ip_hourly_limit: cfg.mcp_ip_hourly_limit,
            mcp_global_hourly_limit: cfg.mcp_global_hourly_limit,
            public_rpc_ip_hourly_limit: cfg.public_rpc_ip_hourly_limit,
            public_rpc_global_hourly_limit: cfg.public_rpc_global_hourly_limit,
            admin_auth_ip_hourly_limit: cfg.admin_auth_ip_hourly_limit,
            admin_auth_global_hourly_limit: cfg.admin_auth_global_hourly_limit,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct GlobalIpLimit {
    global_limit: usize,
    global_msg: &'static str,
    ip_limit: usize,
    ip_msg: &'static str,
}

#[derive(Debug)]
struct RateLimitState {
    last_sweep: Option<Instant>,
    next_sweep_key_threshold: usize,
    deploy_global: VecDeque<Instant>,
    deploy_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    fund_global: VecDeque<Instant>,
    fund_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    fund_by_account: HashMap<String, Instant>,
    sponsor_global: VecDeque<Instant>,
    sponsor_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    sponsor_by_wallet: HashMap<String, VecDeque<Instant>>,
    prepare_global: VecDeque<Instant>,
    prepare_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    pairing_global: VecDeque<Instant>,
    pairing_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    mcp_global: VecDeque<Instant>,
    mcp_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    public_rpc_global: VecDeque<Instant>,
    public_rpc_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    admin_auth_global: VecDeque<Instant>,
    admin_auth_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
}

impl Default for RateLimitState {
    fn default() -> Self {
        Self {
            last_sweep: None,
            next_sweep_key_threshold: SWEEP_KEY_THRESHOLD,
            deploy_global: VecDeque::new(),
            deploy_by_ip: HashMap::new(),
            fund_global: VecDeque::new(),
            fund_by_ip: HashMap::new(),
            fund_by_account: HashMap::new(),
            sponsor_global: VecDeque::new(),
            sponsor_by_ip: HashMap::new(),
            sponsor_by_wallet: HashMap::new(),
            prepare_global: VecDeque::new(),
            prepare_by_ip: HashMap::new(),
            pairing_global: VecDeque::new(),
            pairing_by_ip: HashMap::new(),
            mcp_global: VecDeque::new(),
            mcp_by_ip: HashMap::new(),
            public_rpc_global: VecDeque::new(),
            public_rpc_by_ip: HashMap::new(),
            admin_auth_global: VecDeque::new(),
            admin_auth_by_ip: HashMap::new(),
        }
    }
}

/// Thread-safe rate limiter protecting the Testnet fee-payer and faucet account from drain.
#[derive(Debug)]
pub struct EndpointRateLimiter {
    limits: RateLimitConfig,
    state: Mutex<RateLimitState>,
}

impl EndpointRateLimiter {
    /// Creates a new rate limiter from [`ServerConfig`].
    #[must_use]
    pub fn from_config(config: &ServerConfig) -> Self {
        Self::with_limits(RateLimitConfig::from(config))
    }

    /// Creates a new rate limiter from explicit [`RateLimitConfig`] thresholds.
    #[must_use]
    pub fn with_limits(limits: RateLimitConfig) -> Self {
        Self {
            limits,
            state: Mutex::new(RateLimitState::default()),
        }
    }

    fn prune_window(queue: &mut VecDeque<Instant>, now: Instant, window: Duration) {
        while let Some(&front) = queue.front() {
            if now.saturating_duration_since(front) >= window {
                queue.pop_front();
            } else {
                break;
            }
        }
    }

    fn shrink_if_sparse<K, V>(map: &mut HashMap<K, V>)
    where
        K: Eq + Hash,
    {
        if map.capacity() > 64 && map.len().saturating_mul(4) < map.capacity() {
            map.shrink_to_fit();
        }
    }

    fn sweep_window_map<K: Eq + Hash>(map: &mut HashMap<K, VecDeque<Instant>>, now: Instant) {
        map.retain(|_, queue| {
            Self::prune_window(queue, now, HOUR);
            !queue.is_empty()
        });
        Self::shrink_if_sparse(map);
    }

    fn total_map_keys(guard: &RateLimitState) -> usize {
        guard.deploy_by_ip.len()
            + guard.fund_by_ip.len()
            + guard.fund_by_account.len()
            + guard.sponsor_by_ip.len()
            + guard.sponsor_by_wallet.len()
            + guard.prepare_by_ip.len()
            + guard.pairing_by_ip.len()
            + guard.mcp_by_ip.len()
            + guard.public_rpc_by_ip.len()
            + guard.admin_auth_by_ip.len()
    }

    fn sweep_expired(&self, guard: &mut RateLimitState, now: Instant) {
        Self::prune_window(&mut guard.deploy_global, now, HOUR);
        Self::prune_window(&mut guard.fund_global, now, HOUR);
        Self::prune_window(&mut guard.sponsor_global, now, HOUR);
        Self::prune_window(&mut guard.prepare_global, now, HOUR);
        Self::prune_window(&mut guard.pairing_global, now, HOUR);
        Self::prune_window(&mut guard.mcp_global, now, HOUR);
        Self::prune_window(&mut guard.public_rpc_global, now, HOUR);
        Self::prune_window(&mut guard.admin_auth_global, now, HOUR);

        Self::sweep_window_map(&mut guard.deploy_by_ip, now);
        Self::sweep_window_map(&mut guard.fund_by_ip, now);
        Self::sweep_window_map(&mut guard.sponsor_by_ip, now);
        Self::sweep_window_map(&mut guard.sponsor_by_wallet, now);
        Self::sweep_window_map(&mut guard.prepare_by_ip, now);
        Self::sweep_window_map(&mut guard.pairing_by_ip, now);
        Self::sweep_window_map(&mut guard.mcp_by_ip, now);
        Self::sweep_window_map(&mut guard.public_rpc_by_ip, now);
        Self::sweep_window_map(&mut guard.admin_auth_by_ip, now);

        let cooldown = self.limits.fund_cooldown;
        guard
            .fund_by_account
            .retain(|_, &mut last_funded| now.saturating_duration_since(last_funded) < cooldown);
        Self::shrink_if_sparse(&mut guard.fund_by_account);

        guard.last_sweep = Some(now);
        guard.next_sweep_key_threshold = Self::total_map_keys(guard)
            .saturating_mul(2)
            .max(SWEEP_KEY_THRESHOLD);
    }

    fn maybe_sweep(&self, guard: &mut RateLimitState, now: Instant) {
        let time_due = guard
            .last_sweep
            .is_none_or(|last| now.saturating_duration_since(last) >= SWEEP_INTERVAL);
        if time_due || Self::total_map_keys(guard) >= guard.next_sweep_key_threshold {
            self.sweep_expired(guard, now);
        }
    }

    fn retry_after_secs(queue: &VecDeque<Instant>, now: Instant) -> u64 {
        queue
            .front()
            .map_or(60, |t| {
                HOUR.saturating_sub(now.saturating_duration_since(*t))
                    .as_secs()
            })
            .max(1)
    }

    fn check_global(
        queue: &mut VecDeque<Instant>,
        limit: usize,
        now: Instant,
        message: &str,
    ) -> Result<(), AppError> {
        Self::prune_window(queue, now, HOUR);
        if limit == 0 || queue.len() >= limit {
            return Err(AppError::RateLimited {
                retry_after_secs: Self::retry_after_secs(queue, now),
                message: message.to_owned(),
            });
        }
        Ok(())
    }

    fn check_keyed<K: Eq + Hash + std::borrow::Borrow<Q>, Q: Eq + Hash + ?Sized>(
        map: &mut HashMap<K, VecDeque<Instant>>,
        key: &Q,
        limit: usize,
        now: Instant,
        message: &str,
    ) -> Result<(), AppError> {
        if limit == 0 {
            return Err(AppError::RateLimited {
                retry_after_secs: 60,
                message: message.to_owned(),
            });
        }
        if let Some(queue) = map.get_mut(key) {
            Self::prune_window(queue, now, HOUR);
            if queue.is_empty() {
                map.remove(key);
                return Ok(());
            }
            if queue.len() >= limit {
                return Err(AppError::RateLimited {
                    retry_after_secs: Self::retry_after_secs(queue, now),
                    message: message.to_owned(),
                });
            }
        }
        Ok(())
    }

    fn record_keyed<K: Eq + Hash>(map: &mut HashMap<K, VecDeque<Instant>>, key: K, now: Instant) {
        map.entry(key).or_default().push_back(now);
    }

    fn lock_state(&self) -> Result<MutexGuard<'_, RateLimitState>, AppError> {
        self.state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))
    }

    fn lock_and_sweep(&self, now: Instant) -> Result<MutexGuard<'_, RateLimitState>, AppError> {
        let mut guard = self.lock_state()?;
        self.maybe_sweep(&mut guard, now);
        Ok(guard)
    }

    fn check_global_and_ip(
        global: &mut VecDeque<Instant>,
        by_ip: &mut HashMap<IpAddr, VecDeque<Instant>>,
        ip: IpAddr,
        now: Instant,
        limit: GlobalIpLimit,
    ) -> Result<(), AppError> {
        Self::check_global(global, limit.global_limit, now, limit.global_msg)?;
        Self::check_keyed(by_ip, &ip, limit.ip_limit, now, limit.ip_msg)
    }

    fn record_global_and_ip(
        global: &mut VecDeque<Instant>,
        by_ip: &mut HashMap<IpAddr, VecDeque<Instant>>,
        ip: IpAddr,
        now: Instant,
    ) {
        global.push_back(now);
        Self::record_keyed(by_ip, ip, now);
    }

    fn check_and_record_global_and_ip(
        &self,
        ip: IpAddr,
        now: Instant,
        limit: GlobalIpLimit,
        buckets: impl FnOnce(
            &mut RateLimitState,
        ) -> (
            &mut VecDeque<Instant>,
            &mut HashMap<IpAddr, VecDeque<Instant>>,
        ),
    ) -> Result<(), AppError> {
        let mut guard = self.lock_and_sweep(now)?;
        let (global, by_ip) = buckets(&mut guard);
        Self::check_global_and_ip(global, by_ip, ip, now, limit)?;
        Self::record_global_and_ip(global, by_ip, ip, now);
        Ok(())
    }

    fn deploy_limit(&self) -> GlobalIpLimit {
        GlobalIpLimit {
            global_limit: self.limits.deploy_global_hourly_limit,
            global_msg: "global deployment rate limit exceeded",
            ip_limit: self.limits.deploy_ip_hourly_limit,
            ip_msg: "per-IP deployment rate limit exceeded",
        }
    }

    /// Checks whether `ip` currently has deployment quota available without consuming a slot.
    pub fn peek_deploy(&self, ip: IpAddr) -> Result<(), AppError> {
        self.peek_deploy_at(ip, Instant::now())
    }

    /// Checks whether `ip` has deployment quota available at `now` without consuming a slot.
    pub fn peek_deploy_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        let mut guard = self.lock_and_sweep(now)?;
        let state = &mut *guard;
        Self::check_global_and_ip(
            &mut state.deploy_global,
            &mut state.deploy_by_ip,
            ip,
            now,
            self.deploy_limit(),
        )
    }

    /// Consumes a deployment slot for `ip` using current wall clock if within ceilings.
    pub fn check_deploy(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_deploy_at(ip, Instant::now())
    }

    /// Consumes a deployment slot for `ip` at `now` if within per-IP and global hourly ceilings.
    pub fn check_deploy_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(ip, now, self.deploy_limit(), |state| {
            (&mut state.deploy_global, &mut state.deploy_by_ip)
        })
    }

    fn check_fund_inner(
        &self,
        state: &mut RateLimitState,
        ip: IpAddr,
        c_address: &str,
        now: Instant,
    ) -> Result<(), AppError> {
        if let Some(&last_funded) = state.fund_by_account.get(c_address) {
            let elapsed = now.saturating_duration_since(last_funded);
            if elapsed < self.limits.fund_cooldown {
                let remaining = self
                    .limits
                    .fund_cooldown
                    .saturating_sub(elapsed)
                    .as_secs()
                    .max(1);
                return Err(AppError::RateLimited {
                    retry_after_secs: remaining,
                    message: format!("smart account faucet cooldown active; retry in {remaining}s"),
                });
            }
            state.fund_by_account.remove(c_address);
        }

        Self::check_global_and_ip(
            &mut state.fund_global,
            &mut state.fund_by_ip,
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.fund_global_hourly_limit,
                global_msg: "global faucet rate limit exceeded",
                ip_limit: self.limits.fund_ip_hourly_limit,
                ip_msg: "per-IP faucet rate limit exceeded",
            },
        )
    }

    /// Checks whether `ip` and `c_address` satisfy faucet cooldown and hourly limits without consuming a slot.
    pub fn peek_fund(&self, ip: IpAddr, c_address: &str) -> Result<(), AppError> {
        self.peek_fund_at(ip, c_address, Instant::now())
    }

    /// Checks whether `ip` and `c_address` satisfy faucet limits at `now` without consuming a slot.
    pub fn peek_fund_at(&self, ip: IpAddr, c_address: &str, now: Instant) -> Result<(), AppError> {
        let mut guard = self.lock_and_sweep(now)?;
        self.check_fund_inner(&mut guard, ip, c_address, now)
    }

    /// Consumes a Testnet faucet drip slot using current wall clock if within cooldown and hourly limits.
    pub fn check_fund(&self, ip: IpAddr, c_address: &str) -> Result<(), AppError> {
        self.check_fund_at(ip, c_address, Instant::now())
    }

    /// Consumes a Testnet faucet drip slot at `now` if `ip` and `c_address` satisfy limits.
    pub fn check_fund_at(&self, ip: IpAddr, c_address: &str, now: Instant) -> Result<(), AppError> {
        let mut guard = self.lock_and_sweep(now)?;
        self.check_fund_inner(&mut guard, ip, c_address, now)?;
        let state = &mut *guard;
        Self::record_global_and_ip(&mut state.fund_global, &mut state.fund_by_ip, ip, now);
        state.fund_by_account.insert(c_address.to_owned(), now);
        Ok(())
    }

    /// Consumes a transaction sponsorship slot for `ip` and `c_address` using current wall clock.
    pub fn check_sponsor(&self, ip: IpAddr, c_address: &str) -> Result<(), AppError> {
        self.check_sponsor_at(ip, c_address, Instant::now())
    }

    /// Consumes a transaction sponsorship slot at `now` if per-IP, per-wallet, and global limits allow.
    pub fn check_sponsor_at(
        &self,
        ip: IpAddr,
        c_address: &str,
        now: Instant,
    ) -> Result<(), AppError> {
        let mut guard = self.lock_and_sweep(now)?;
        let state = &mut *guard;

        Self::check_global_and_ip(
            &mut state.sponsor_global,
            &mut state.sponsor_by_ip,
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.sponsor_global_hourly_limit,
                global_msg: "global transaction sponsorship rate limit exceeded",
                ip_limit: self.limits.sponsor_ip_hourly_limit,
                ip_msg: "per-IP transaction sponsorship rate limit exceeded",
            },
        )?;

        Self::check_keyed(
            &mut state.sponsor_by_wallet,
            c_address,
            self.limits.sponsor_wallet_hourly_limit,
            now,
            "per-wallet transaction sponsorship rate limit exceeded",
        )?;

        Self::record_global_and_ip(&mut state.sponsor_global, &mut state.sponsor_by_ip, ip, now);
        Self::record_keyed(&mut state.sponsor_by_wallet, c_address.to_owned(), now);
        Ok(())
    }

    /// Consumes a transaction preparation slot for `ip` using current wall clock.
    pub fn check_prepare(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_prepare_at(ip, Instant::now())
    }

    /// Consumes a transaction preparation slot at `now` if per-IP and global ceilings allow.
    pub fn check_prepare_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.prepare_global_hourly_limit,
                global_msg: "global transaction prepare rate limit exceeded",
                ip_limit: self.limits.prepare_ip_hourly_limit,
                ip_msg: "per-IP transaction prepare rate limit exceeded",
            },
            |state| (&mut state.prepare_global, &mut state.prepare_by_ip),
        )
    }

    /// Consumes a browser pairing session slot for `ip` using current wall clock.
    pub fn check_pairing(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_pairing_at(ip, Instant::now())
    }

    /// Consumes a browser pairing session slot at `now` if per-IP and global ceilings allow.
    pub fn check_pairing_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.pairing_global_hourly_limit,
                global_msg: "global pairing rate limit exceeded",
                ip_limit: self.limits.pairing_ip_hourly_limit,
                ip_msg: "per-IP pairing rate limit exceeded",
            },
            |state| (&mut state.pairing_global, &mut state.pairing_by_ip),
        )
    }

    /// Consumes a Streamable HTTP `/mcp` request slot for `ip` using current wall clock.
    pub fn check_mcp(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_mcp_at(ip, Instant::now())
    }

    /// Consumes a Streamable HTTP `/mcp` request slot at `now` if per-IP and global ceilings allow.
    pub fn check_mcp_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.mcp_global_hourly_limit,
                global_msg: "global MCP rate limit exceeded",
                ip_limit: self.limits.mcp_ip_hourly_limit,
                ip_msg: "per-IP MCP rate limit exceeded",
            },
            |state| (&mut state.mcp_global, &mut state.mcp_by_ip),
        )
    }

    /// Consumes a pre-RPC public read/preflight slot for `ip` using current wall clock.
    pub fn check_public_rpc(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_public_rpc_at(ip, Instant::now())
    }

    /// Consumes a pre-RPC public read/preflight slot at `now` if per-IP and global ceilings allow.
    pub fn check_public_rpc_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.public_rpc_global_hourly_limit,
                global_msg: "global public RPC rate limit exceeded",
                ip_limit: self.limits.public_rpc_ip_hourly_limit,
                ip_msg: "per-IP public RPC rate limit exceeded",
            },
            |state| (&mut state.public_rpc_global, &mut state.public_rpc_by_ip),
        )
    }

    /// Consumes a pre-authentication admin/sponsor slot for `ip` using current wall clock.
    pub fn check_admin_auth(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_admin_auth_at(ip, Instant::now())
    }

    /// Consumes a pre-authentication admin/sponsor slot at `now` if per-IP and global ceilings allow.
    pub fn check_admin_auth_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        self.check_and_record_global_and_ip(
            ip,
            now,
            GlobalIpLimit {
                global_limit: self.limits.admin_auth_global_hourly_limit,
                global_msg: "global admin auth rate limit exceeded",
                ip_limit: self.limits.admin_auth_ip_hourly_limit,
                ip_msg: "per-IP admin auth rate limit exceeded",
            },
            |state| (&mut state.admin_auth_global, &mut state.admin_auth_by_ip),
        )
    }

    /// Sweeps expired entries at `now` and returns the remaining tracked key/queue count.
    #[cfg(test)]
    fn sweep_and_count_at(&self, now: Instant) -> Result<usize, AppError> {
        let mut guard = self.lock_state()?;
        self.sweep_expired(&mut guard, now);
        let count = Self::total_map_keys(&guard)
            + usize::from(!guard.deploy_global.is_empty())
            + usize::from(!guard.fund_global.is_empty())
            + usize::from(!guard.sponsor_global.is_empty())
            + usize::from(!guard.prepare_global.is_empty())
            + usize::from(!guard.pairing_global.is_empty())
            + usize::from(!guard.mcp_global.is_empty())
            + usize::from(!guard.public_rpc_global.is_empty())
            + usize::from(!guard.admin_auth_global.is_empty());
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    fn test_limiter() -> EndpointRateLimiter {
        EndpointRateLimiter::with_limits(RateLimitConfig {
            deploy_ip_hourly_limit: 2,
            deploy_global_hourly_limit: 1_000,
            fund_cooldown: Duration::from_secs(3_600),
            fund_ip_hourly_limit: 2,
            fund_global_hourly_limit: 1_000,
            sponsor_ip_hourly_limit: 3,
            sponsor_wallet_hourly_limit: 2,
            sponsor_global_hourly_limit: 4,
            prepare_ip_hourly_limit: 2,
            prepare_global_hourly_limit: 4,
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 4,
            mcp_ip_hourly_limit: 2,
            mcp_global_hourly_limit: 4,
            public_rpc_ip_hourly_limit: 2,
            public_rpc_global_hourly_limit: 4,
            admin_auth_ip_hourly_limit: 2,
            admin_auth_global_hourly_limit: 4,
        })
    }

    #[test]
    fn expired_entries_are_swept_and_rejected_calls_do_not_allocate_keys() {
        let limiter = test_limiter();
        let start = Instant::now();

        for i in 0..300u32 {
            let ip = IpAddr::V4(Ipv4Addr::new(
                10,
                ((i >> 8) & 0xff) as u8,
                (i & 0xff) as u8,
                1,
            ));
            let wallet = format!("C_WALLET_{i}");
            limiter.check_deploy_at(ip, start).unwrap();
            limiter.check_fund_at(ip, &wallet, start).unwrap();
        }

        // Rejected global-exhausted or zero-limit sponsor checks must not grow map keys indefinitely.
        let overflow_ip = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1));
        for _ in 0..5 {
            let _ = limiter.check_sponsor_at(overflow_ip, "C_OVERFLOW", start);
        }

        // Advance well past 1 hour; the next check triggers automatic periodic sweep of all old keys.
        let later = start + Duration::from_secs(3_660);
        let fresh_ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 1));
        limiter.check_deploy_at(fresh_ip, later).unwrap();

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(guard.deploy_by_ip.len(), 1);
            assert!(guard.fund_by_ip.is_empty());
            assert!(guard.fund_by_account.is_empty());
            assert!(guard.sponsor_by_ip.is_empty());
            assert!(guard.sponsor_by_wallet.is_empty());
        }

        let after_all = later + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(after_all).unwrap(), 0);
    }

    #[test]
    fn sponsor_limits_enforce_per_wallet_per_ip_and_global_caps() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2));

        // Wallet cap = 2
        limiter.check_sponsor_at(ip1, "C_A", t0).unwrap();
        limiter.check_sponsor_at(ip2, "C_A", t0).unwrap();
        assert!(matches!(
            limiter.check_sponsor_at(ip2, "C_A", t0),
            Err(AppError::RateLimited { .. })
        ));

        // IP cap = 3 across wallets on ip2 (already 1 used for C_A on ip2)
        limiter.check_sponsor_at(ip2, "C_B", t0).unwrap();
        limiter.check_sponsor_at(ip2, "C_C", t0).unwrap();
        assert!(matches!(
            limiter.check_sponsor_at(ip2, "C_D", t0),
            Err(AppError::RateLimited { .. })
        ));

        // Global cap = 4 already exhausted across ip1 (1) + ip2 (3) = 4
        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 3));
        assert!(matches!(
            limiter.check_sponsor_at(ip3, "C_E", t0),
            Err(AppError::RateLimited { .. })
        ));
    }

    #[test]
    fn pairing_limits_enforce_per_ip_and_global_caps() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 10));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 11));

        limiter.check_pairing_at(ip1, t0).unwrap();
        limiter.check_pairing_at(ip1, t0).unwrap();
        assert!(matches!(
            limiter.check_pairing_at(ip1, t0),
            Err(AppError::RateLimited { .. })
        ));

        limiter.check_pairing_at(ip2, t0).unwrap();
        limiter.check_pairing_at(ip2, t0).unwrap();

        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 12));
        assert!(matches!(
            limiter.check_pairing_at(ip3, t0),
            Err(AppError::RateLimited { .. })
        ));

        let later = t0 + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(later).unwrap(), 0);
    }

    #[test]
    fn prepare_limits_enforce_per_ip_and_global_caps() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 20));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 21));

        limiter.check_prepare_at(ip1, t0).unwrap();
        limiter.check_prepare_at(ip1, t0).unwrap();
        assert!(matches!(
            limiter.check_prepare_at(ip1, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP transaction prepare rate limit exceeded"
        ));

        limiter.check_prepare_at(ip2, t0).unwrap();
        limiter.check_prepare_at(ip2, t0).unwrap();

        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 22));
        assert!(matches!(
            limiter.check_prepare_at(ip3, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "global transaction prepare rate limit exceeded"
        ));

        let later = t0 + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(later).unwrap(), 0);
    }

    #[test]
    fn mcp_limits_enforce_per_ip_and_global_caps() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 30));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 31));

        limiter.check_mcp_at(ip1, t0).unwrap();
        limiter.check_mcp_at(ip1, t0).unwrap();
        assert!(matches!(
            limiter.check_mcp_at(ip1, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP MCP rate limit exceeded"
        ));

        limiter.check_mcp_at(ip2, t0).unwrap();
        limiter.check_mcp_at(ip2, t0).unwrap();

        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 32));
        assert!(matches!(
            limiter.check_mcp_at(ip3, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "global MCP rate limit exceeded"
        ));

        let later = t0 + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(later).unwrap(), 0);
    }

    #[test]
    fn dynamic_sweep_watermark_doubles_during_burst_without_sweeping_every_request() {
        let limiter = EndpointRateLimiter::with_limits(RateLimitConfig {
            deploy_ip_hourly_limit: 2,
            deploy_global_hourly_limit: 2_000,
            fund_cooldown: Duration::from_secs(3_600),
            fund_ip_hourly_limit: 2,
            fund_global_hourly_limit: 2_000,
            sponsor_ip_hourly_limit: 3,
            sponsor_wallet_hourly_limit: 2,
            sponsor_global_hourly_limit: 2_000,
            prepare_ip_hourly_limit: 2,
            prepare_global_hourly_limit: 2_000,
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 2_000,
            mcp_ip_hourly_limit: 2,
            mcp_global_hourly_limit: 2_000,
            public_rpc_ip_hourly_limit: 2,
            public_rpc_global_hourly_limit: 2_000,
            admin_auth_ip_hourly_limit: 2,
            admin_auth_global_hourly_limit: 2_000,
        });
        let start = Instant::now();

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(guard.next_sweep_key_threshold, SWEEP_KEY_THRESHOLD);
        }

        // Insert 1,000 unique keys within 1 second (well below SWEEP_INTERVAL = 30s).
        // Advancing `now` by 1ms per call lets us assert the exact call that triggered the last sweep.
        for i in 0..1_000u32 {
            let ip = IpAddr::V4(Ipv4Addr::new(
                10,
                ((i >> 8) & 0xff) as u8,
                (i & 0xff) as u8,
                1,
            ));
            let now = start + Duration::from_millis(u64::from(i));
            limiter.check_deploy_at(ip, now).unwrap();

            if i == 256 {
                let guard = limiter.state.lock().unwrap();
                assert_eq!(guard.next_sweep_key_threshold, SWEEP_KEY_THRESHOLD * 2);
                assert_eq!(guard.last_sweep, Some(now));
            } else if i == 512 {
                let guard = limiter.state.lock().unwrap();
                assert_eq!(guard.next_sweep_key_threshold, SWEEP_KEY_THRESHOLD * 4);
                assert_eq!(guard.last_sweep, Some(now));
            }
        }

        let guard = limiter.state.lock().unwrap();
        assert_eq!(EndpointRateLimiter::total_map_keys(&guard), 1_000);
        assert_eq!(guard.next_sweep_key_threshold, 1_024);
        // The last sweep happened at key 512, not on request 999.
        assert_eq!(guard.last_sweep, Some(start + Duration::from_millis(512)));
    }

    #[test]
    fn dynamic_sweep_watermark_resets_after_expiry_and_time_based_sweep() {
        let limiter = EndpointRateLimiter::with_limits(RateLimitConfig {
            deploy_ip_hourly_limit: 2,
            deploy_global_hourly_limit: 2_000,
            fund_cooldown: Duration::from_secs(3_600),
            fund_ip_hourly_limit: 2,
            fund_global_hourly_limit: 2_000,
            sponsor_ip_hourly_limit: 3,
            sponsor_wallet_hourly_limit: 2,
            sponsor_global_hourly_limit: 2_000,
            prepare_ip_hourly_limit: 2,
            prepare_global_hourly_limit: 2_000,
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 2_000,
            mcp_ip_hourly_limit: 2,
            mcp_global_hourly_limit: 2_000,
            public_rpc_ip_hourly_limit: 2,
            public_rpc_global_hourly_limit: 2_000,
            admin_auth_ip_hourly_limit: 2,
            admin_auth_global_hourly_limit: 2_000,
        });
        let start = Instant::now();

        for i in 0..600u32 {
            let ip = IpAddr::V4(Ipv4Addr::new(
                10,
                ((i >> 8) & 0xff) as u8,
                (i & 0xff) as u8,
                2,
            ));
            limiter.check_deploy_at(ip, start).unwrap();
        }

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(guard.next_sweep_key_threshold, 1_024);
        }

        // Advance past the 1-hour window so all keys expire and a time-based sweep clears the maps.
        let later = start + HOUR + Duration::from_secs(60);
        let fresh_ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 42));
        limiter.check_deploy_at(fresh_ip, later).unwrap();

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(EndpointRateLimiter::total_map_keys(&guard), 1);
            assert_eq!(guard.next_sweep_key_threshold, SWEEP_KEY_THRESHOLD);
        }
    }

    #[test]
    fn public_rpc_limits_enforce_per_ip_global_and_sweep_expired_keys() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 40));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 41));

        limiter.check_public_rpc_at(ip1, t0).unwrap();
        limiter.check_public_rpc_at(ip1, t0).unwrap();
        assert!(matches!(
            limiter.check_public_rpc_at(ip1, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP public RPC rate limit exceeded"
        ));

        limiter.check_public_rpc_at(ip2, t0).unwrap();
        limiter.check_public_rpc_at(ip2, t0).unwrap();

        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 42));
        assert!(matches!(
            limiter.check_public_rpc_at(ip3, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "global public RPC rate limit exceeded"
        ));

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(guard.public_rpc_by_ip.len(), 2);
            assert_eq!(EndpointRateLimiter::total_map_keys(&guard), 2);
        }

        let later = t0 + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(later).unwrap(), 0);
    }

    #[test]
    fn admin_auth_limits_enforce_per_ip_global_and_sweep_expired_keys() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip1 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 60));
        let ip2 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 61));

        limiter.check_admin_auth_at(ip1, t0).unwrap();
        limiter.check_admin_auth_at(ip1, t0).unwrap();
        assert!(matches!(
            limiter.check_admin_auth_at(ip1, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP admin auth rate limit exceeded"
        ));

        limiter.check_admin_auth_at(ip2, t0).unwrap();
        limiter.check_admin_auth_at(ip2, t0).unwrap();

        let ip3 = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 62));
        assert!(matches!(
            limiter.check_admin_auth_at(ip3, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "global admin auth rate limit exceeded"
        ));

        {
            let guard = limiter.state.lock().unwrap();
            assert_eq!(guard.admin_auth_by_ip.len(), 2);
            assert_eq!(EndpointRateLimiter::total_map_keys(&guard), 2);
        }

        let later = t0 + Duration::from_secs(3_660);
        assert_eq!(limiter.sweep_and_count_at(later).unwrap(), 0);
    }

    #[test]
    fn peek_deploy_and_peek_fund_do_not_consume_quota() {
        let limiter = test_limiter();
        let t0 = Instant::now();
        let ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 50));

        // Repeated peeks must not consume deploy slots.
        for _ in 0..5 {
            limiter.peek_deploy_at(ip, t0).unwrap();
        }
        limiter.check_deploy_at(ip, t0).unwrap();
        limiter.peek_deploy_at(ip, t0).unwrap();
        limiter.check_deploy_at(ip, t0).unwrap();
        assert!(matches!(
            limiter.peek_deploy_at(ip, t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP deployment rate limit exceeded"
        ));

        // Repeated peeks must not consume faucet cooldown or IP slots.
        for _ in 0..5 {
            limiter.peek_fund_at(ip, "C_WALLET_1", t0).unwrap();
        }
        limiter.check_fund_at(ip, "C_WALLET_1", t0).unwrap();
        assert!(matches!(
            limiter.peek_fund_at(ip, "C_WALLET_1", t0),
            Err(AppError::RateLimited { message, .. })
                if message.contains("faucet cooldown active")
        ));
        limiter.peek_fund_at(ip, "C_WALLET_2", t0).unwrap();
        limiter.check_fund_at(ip, "C_WALLET_2", t0).unwrap();
        assert!(matches!(
            limiter.peek_fund_at(ip, "C_WALLET_3", t0),
            Err(AppError::RateLimited { message, .. })
                if message == "per-IP faucet rate limit exceeded"
        ));
    }
}
