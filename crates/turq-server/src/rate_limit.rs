//! Sliding-window and cooldown rate limiting for Testnet relayer deploy & faucet endpoints.

use std::{
    collections::{HashMap, VecDeque},
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use crate::error::AppError;

const HOUR: Duration = Duration::from_secs(3_600);

#[derive(Debug, Default)]
struct RateLimitState {
    deploy_global: VecDeque<Instant>,
    deploy_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    fund_by_ip: HashMap<IpAddr, VecDeque<Instant>>,
    fund_by_account: HashMap<String, Instant>,
}

/// Thread-safe rate limiter protecting the Testnet fee-payer and faucet account from drain.
#[derive(Debug)]
pub struct EndpointRateLimiter {
    deploy_ip_hourly_limit: usize,
    deploy_global_hourly_limit: usize,
    fund_cooldown: Duration,
    fund_ip_hourly_limit: usize,
    state: Mutex<RateLimitState>,
}

impl EndpointRateLimiter {
    /// Creates a new rate limiter using the configured thresholds.
    #[must_use]
    pub fn new(
        deploy_ip_hourly_limit: usize,
        deploy_global_hourly_limit: usize,
        fund_cooldown_secs: u64,
        fund_ip_hourly_limit: usize,
    ) -> Self {
        Self {
            deploy_ip_hourly_limit,
            deploy_global_hourly_limit,
            fund_cooldown: Duration::from_secs(fund_cooldown_secs),
            fund_ip_hourly_limit,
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

    /// Consumes a deployment slot for `ip` if within per-IP and global hourly ceilings.
    pub fn check_deploy(&self, ip: IpAddr) -> Result<(), AppError> {
        let now = Instant::now();
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;

        Self::prune_window(&mut guard.deploy_global, now, HOUR);
        if self.deploy_global_hourly_limit == 0
            || guard.deploy_global.len() >= self.deploy_global_hourly_limit
        {
            let retry = guard
                .deploy_global
                .front()
                .map_or(60, |t| {
                    HOUR.saturating_sub(now.duration_since(*t)).as_secs()
                })
                .max(1);
            return Err(AppError::RateLimited {
                retry_after_secs: retry,
                message: "global deployment rate limit exceeded".to_owned(),
            });
        }

        let per_ip_len = {
            let entry = guard.deploy_by_ip.entry(ip).or_default();
            Self::prune_window(entry, now, HOUR);
            entry.len()
        };

        if self.deploy_ip_hourly_limit == 0 || per_ip_len >= self.deploy_ip_hourly_limit {
            let retry = guard
                .deploy_by_ip
                .get(&ip)
                .and_then(|q| q.front())
                .map_or(60, |t| {
                    HOUR.saturating_sub(now.duration_since(*t)).as_secs()
                })
                .max(1);
            return Err(AppError::RateLimited {
                retry_after_secs: retry,
                message: "per-IP deployment rate limit exceeded".to_owned(),
            });
        }

        guard.deploy_global.push_back(now);
        guard.deploy_by_ip.entry(ip).or_default().push_back(now);
        Ok(())
    }

    /// Consumes a Testnet faucet drip slot if `ip` and `c_address` satisfy limits.
    pub fn check_fund(&self, ip: IpAddr, c_address: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let mut guard = self
            .state
            .lock()
            .map_err(|_| AppError::Internal("rate limiter mutex poisoned".to_owned()))?;

        if let Some(&last_funded) = guard.fund_by_account.get(c_address) {
            let elapsed = now.saturating_duration_since(last_funded);
            if elapsed < self.fund_cooldown {
                let remaining = self.fund_cooldown.saturating_sub(elapsed).as_secs().max(1);
                return Err(AppError::RateLimited {
                    retry_after_secs: remaining,
                    message: format!("smart account faucet cooldown active; retry in {remaining}s"),
                });
            }
        }

        let ip_len = {
            let entry = guard.fund_by_ip.entry(ip).or_default();
            Self::prune_window(entry, now, HOUR);
            entry.len()
        };
        if self.fund_ip_hourly_limit == 0 || ip_len >= self.fund_ip_hourly_limit {
            let retry = guard
                .fund_by_ip
                .get(&ip)
                .and_then(|q| q.front())
                .map_or(60, |t| {
                    HOUR.saturating_sub(now.duration_since(*t)).as_secs()
                })
                .max(1);
            return Err(AppError::RateLimited {
                retry_after_secs: retry,
                message: "per-IP faucet rate limit exceeded".to_owned(),
            });
        }

        guard.fund_by_account.insert(c_address.to_owned(), now);
        guard.fund_by_ip.entry(ip).or_default().push_back(now);
        Ok(())
    }
}
