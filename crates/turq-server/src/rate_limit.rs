//! Sliding-window and cooldown rate limiting for Testnet relayer deploy, faucet, and sponsorship endpoints.

use std::{
    collections::{HashMap, VecDeque},
    hash::Hash,
    net::IpAddr,
    sync::Mutex,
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
    /// Per-IP hourly cap on browser pairing session starts.
    pub pairing_ip_hourly_limit: usize,
    /// Global hourly cap on browser pairing session starts.
    pub pairing_global_hourly_limit: usize,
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
            pairing_ip_hourly_limit: cfg.pairing_ip_hourly_limit,
            pairing_global_hourly_limit: cfg.pairing_global_hourly_limit,
        }
    }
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
    pairing_global: VecDeque<Instant>,
    pairing_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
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
            pairing_global: VecDeque::new(),
            pairing_by_ip: HashMap::new(),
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
            + guard.pairing_by_ip.len()
    }

    fn sweep_expired(&self, guard: &mut RateLimitState, now: Instant) {
        Self::prune_window(&mut guard.deploy_global, now, HOUR);
        Self::prune_window(&mut guard.fund_global, now, HOUR);
        Self::prune_window(&mut guard.sponsor_global, now, HOUR);
        Self::prune_window(&mut guard.pairing_global, now, HOUR);

        Self::sweep_window_map(&mut guard.deploy_by_ip, now);
        Self::sweep_window_map(&mut guard.fund_by_ip, now);
        Self::sweep_window_map(&mut guard.sponsor_by_ip, now);
        Self::sweep_window_map(&mut guard.sponsor_by_wallet, now);
        Self::sweep_window_map(&mut guard.pairing_by_ip, now);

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

    /// Consumes a deployment slot for `ip` using current wall clock if within ceilings.
    pub fn check_deploy(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_deploy_at(ip, Instant::now())
    }

    /// Consumes a deployment slot for `ip` at `now` if within per-IP and global hourly ceilings.
    pub fn check_deploy_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;
        self.maybe_sweep(&mut guard, now);

        Self::check_global(
            &mut guard.deploy_global,
            self.limits.deploy_global_hourly_limit,
            now,
            "global deployment rate limit exceeded",
        )?;
        Self::check_keyed(
            &mut guard.deploy_by_ip,
            &ip,
            self.limits.deploy_ip_hourly_limit,
            now,
            "per-IP deployment rate limit exceeded",
        )?;

        guard.deploy_global.push_back(now);
        Self::record_keyed(&mut guard.deploy_by_ip, ip, now);
        Ok(())
    }

    /// Consumes a Testnet faucet drip slot using current wall clock if within cooldown and hourly limits.
    pub fn check_fund(&self, ip: IpAddr, c_address: &str) -> Result<(), AppError> {
        self.check_fund_at(ip, c_address, Instant::now())
    }

    /// Consumes a Testnet faucet drip slot at `now` if `ip` and `c_address` satisfy limits.
    pub fn check_fund_at(&self, ip: IpAddr, c_address: &str, now: Instant) -> Result<(), AppError> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;
        self.maybe_sweep(&mut guard, now);

        if let Some(&last_funded) = guard.fund_by_account.get(c_address) {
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
            guard.fund_by_account.remove(c_address);
        }

        Self::check_global(
            &mut guard.fund_global,
            self.limits.fund_global_hourly_limit,
            now,
            "global faucet rate limit exceeded",
        )?;
        Self::check_keyed(
            &mut guard.fund_by_ip,
            &ip,
            self.limits.fund_ip_hourly_limit,
            now,
            "per-IP faucet rate limit exceeded",
        )?;

        guard.fund_global.push_back(now);
        guard.fund_by_account.insert(c_address.to_owned(), now);
        Self::record_keyed(&mut guard.fund_by_ip, ip, now);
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
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;
        self.maybe_sweep(&mut guard, now);

        Self::check_global(
            &mut guard.sponsor_global,
            self.limits.sponsor_global_hourly_limit,
            now,
            "global transaction sponsorship rate limit exceeded",
        )?;
        Self::check_keyed(
            &mut guard.sponsor_by_ip,
            &ip,
            self.limits.sponsor_ip_hourly_limit,
            now,
            "per-IP transaction sponsorship rate limit exceeded",
        )?;

        Self::check_keyed(
            &mut guard.sponsor_by_wallet,
            c_address,
            self.limits.sponsor_wallet_hourly_limit,
            now,
            "per-wallet transaction sponsorship rate limit exceeded",
        )?;

        guard.sponsor_global.push_back(now);
        Self::record_keyed(&mut guard.sponsor_by_ip, ip, now);
        Self::record_keyed(&mut guard.sponsor_by_wallet, c_address.to_owned(), now);
        Ok(())
    }

    /// Consumes a browser pairing session slot for `ip` using current wall clock.
    pub fn check_pairing(&self, ip: IpAddr) -> Result<(), AppError> {
        self.check_pairing_at(ip, Instant::now())
    }

    /// Consumes a browser pairing session slot at `now` if per-IP and global ceilings allow.
    pub fn check_pairing_at(&self, ip: IpAddr, now: Instant) -> Result<(), AppError> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;
        self.maybe_sweep(&mut guard, now);

        Self::check_global(
            &mut guard.pairing_global,
            self.limits.pairing_global_hourly_limit,
            now,
            "global pairing rate limit exceeded",
        )?;
        Self::check_keyed(
            &mut guard.pairing_by_ip,
            &ip,
            self.limits.pairing_ip_hourly_limit,
            now,
            "per-IP pairing rate limit exceeded",
        )?;

        guard.pairing_global.push_back(now);
        Self::record_keyed(&mut guard.pairing_by_ip, ip, now);
        Ok(())
    }

    /// Sweeps expired entries at `now` and returns the remaining tracked key/queue count.
    pub fn sweep_and_count_at(&self, now: Instant) -> Result<usize, AppError> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;
        self.sweep_expired(&mut guard, now);
        let count = Self::total_map_keys(&guard)
            + usize::from(!guard.deploy_global.is_empty())
            + usize::from(!guard.fund_global.is_empty())
            + usize::from(!guard.sponsor_global.is_empty())
            + usize::from(!guard.pairing_global.is_empty());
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
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 4,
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
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 2_000,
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
            pairing_ip_hourly_limit: 2,
            pairing_global_hourly_limit: 2_000,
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
}
