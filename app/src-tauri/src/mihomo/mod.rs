//! Local Clash/Mihomo shield inspection (TUN, fake-ip, IPv6, QUIC, connection split).
mod ipc;
mod traffic;

use crate::models::LocalShieldStatus;
use crate::platform::clash_verge_config_dir;
use serde::Deserialize;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
pub use traffic::{ensure_traffic_stream, latest_live_traffic, subscribe_live_traffic};

const SLOW_SHIELD_TTL: Duration = Duration::from_secs(30);

#[derive(Clone)]
struct CachedSlowShield {
    fetched_at: Instant,
    mihomo_source: String,
    mode: String,
    ipv6_disabled: Option<bool>,
    tcp_concurrent: Option<bool>,
    tun_enabled: Option<bool>,
    tun_stack: Option<String>,
    fake_ip_enabled: Option<bool>,
    quic_blocked: Option<bool>,
}

#[derive(Clone)]
struct CachedDnsCheck {
    mtime: Option<SystemTime>,
    fake_ip_enabled: bool,
}

#[derive(Deserialize)]
struct MihomoTunCfg {
    enable: Option<bool>,
    stack: Option<String>,
}

#[derive(Deserialize)]
struct MihomoConfigsResp {
    mode: Option<String>,
    ipv6: Option<bool>,
    #[serde(rename = "tcp-concurrent")]
    tcp_concurrent: Option<bool>,
    tun: Option<MihomoTunCfg>,
}

#[derive(Deserialize)]
struct MihomoConnEntry {
    #[serde(default)]
    chains: Vec<String>,
}

#[derive(Deserialize)]
struct MihomoConnectionsResp {
    #[serde(default, rename = "uploadTotal")]
    upload_total: u64,
    #[serde(default, rename = "downloadTotal")]
    download_total: u64,
    #[serde(default)]
    connections: Vec<MihomoConnEntry>,
}

#[derive(Deserialize)]
struct MihomoRuleEntry {
    #[serde(default)]
    payload: String,
    #[serde(default)]
    proxy: String,
}

#[derive(Deserialize)]
struct MihomoRulesResp {
    #[serde(default)]
    rules: Vec<MihomoRuleEntry>,
}

static PREV_TRAFFIC: Mutex<Option<(Instant, u64, u64)>> = Mutex::new(None);
static SLOW_SHIELD_CACHE: OnceLock<Mutex<Option<CachedSlowShield>>> = OnceLock::new();
static DNS_FILE_CACHE: OnceLock<Mutex<Option<CachedDnsCheck>>> = OnceLock::new();

async fn check_fake_ip_config_async() -> Option<bool> {
    let dns_path = clash_verge_config_dir().await?.join("dns_config.yaml");
    let mtime = tokio::fs::metadata(&dns_path).await.ok()?.modified().ok();

    {
        let cache = DNS_FILE_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.mtime == mtime && mtime.is_some() {
                    return Some(entry.fake_ip_enabled);
                }
            }
        }
    }

    let content = tokio::fs::read_to_string(&dns_path).await.ok()?;
    let enabled = content.contains("fake-ip");
    if let Ok(mut guard) = DNS_FILE_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(CachedDnsCheck {
            mtime,
            fake_ip_enabled: enabled,
        });
    }
    Some(enabled)
}

async fn refresh_slow_shield_cache() -> Option<CachedSlowShield> {
    let (cfg_res, rules_res, fake_ip_enabled) = tokio::join!(
        ipc::get_typed::<MihomoConfigsResp>("/configs"),
        ipc::get_typed::<MihomoRulesResp>("/rules"),
        check_fake_ip_config_async()
    );

    let (cfg, src) = cfg_res.ok()?;
    let quic_blocked = rules_res.ok().map(|(rules, _)| {
        rules.rules.iter().any(|r| {
            r.proxy.eq_ignore_ascii_case("REJECT")
                && r.payload.to_ascii_uppercase().contains("UDP")
                && r.payload.contains("443")
        })
    });

    let entry = CachedSlowShield {
        fetched_at: Instant::now(),
        mihomo_source: src.to_string(),
        mode: cfg.mode.unwrap_or_else(|| "rule".to_string()),
        ipv6_disabled: cfg.ipv6.map(|b| !b),
        tcp_concurrent: cfg.tcp_concurrent,
        tun_enabled: cfg.tun.as_ref().and_then(|t| t.enable),
        tun_stack: cfg.tun.and_then(|t| t.stack),
        fake_ip_enabled,
        quic_blocked,
    };

    if let Ok(mut guard) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(entry.clone());
    }
    Some(entry)
}

/// `with_connections = false` (no window visible) skips the potentially large `/connections`
/// payload; the tray speed comes from the `/traffic` stream and the counters are not shown.
pub async fn probe_local_shield(force_slow: bool, with_connections: bool) -> LocalShieldStatus {
    let mut shield = LocalShieldStatus {
        mihomo_source: "offline".to_string(),
        mode: "unknown".to_string(),
        ..Default::default()
    };

    let cached_slow = if !force_slow {
        SLOW_SHIELD_CACHE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|c| c.fetched_at.elapsed() < SLOW_SHIELD_TTL)
    } else {
        None
    };

    let conns_fut = async {
        if with_connections {
            Some(ipc::get_typed::<MihomoConnectionsResp>("/connections").await)
        } else {
            None
        }
    };
    let (slow_opt, conns_res) = if let Some(cached) = cached_slow {
        match conns_fut.await {
            Some(Err(e)) => {
                if let Ok(mut g) = SLOW_SHIELD_CACHE.get_or_init(|| Mutex::new(None)).lock() {
                    *g = None;
                }
                (None, Some(Err(e)))
            }
            conns => (Some(cached), conns),
        }
    } else {
        tokio::join!(refresh_slow_shield_cache(), conns_fut)
    };

    if let Some(slow) = slow_opt {
        shield.mihomo_connected = true;
        shield.mihomo_source = slow.mihomo_source;
        shield.mode = slow.mode;
        shield.ipv6_disabled = slow.ipv6_disabled;
        shield.tcp_concurrent = slow.tcp_concurrent;
        shield.tun_enabled = slow.tun_enabled;
        shield.tun_stack = slow.tun_stack;
        shield.fake_ip_enabled = slow.fake_ip_enabled;
        shield.quic_blocked = slow.quic_blocked;
    }

    if shield.mihomo_connected {
        ensure_traffic_stream();
        let live_sample = latest_live_traffic();

        if let Some(s) = live_sample {
            shield.local_up_bps = s.up_bps;
            shield.local_down_bps = s.down_bps;
            shield.local_up_total = s.up_total;
            shield.local_down_total = s.down_total;
        }

        if let Some(Ok((conns, _))) = conns_res {
            if shield.local_up_total == 0 {
                shield.local_up_total = conns.upload_total;
            }
            if shield.local_down_total == 0 {
                shield.local_down_total = conns.download_total;
            }

            if live_sample.is_none() {
                let now = Instant::now();
                if let Ok(mut guard) = PREV_TRAFFIC.lock() {
                    if let Some((prev_t, prev_up, prev_down)) = *guard {
                        let dt = now.duration_since(prev_t).as_secs_f64();
                        if dt >= 0.25 {
                            shield.local_up_bps =
                                (conns.upload_total.saturating_sub(prev_up) as f64 / dt) as u64;
                            shield.local_down_bps =
                                (conns.download_total.saturating_sub(prev_down) as f64 / dt) as u64;
                        }
                    }
                    *guard = Some((now, conns.upload_total, conns.download_total));
                }
            }

            shield.active_connections = conns.connections.len();
            let (direct, proxy) = split_direct_proxy(conns.connections.iter().map(|c| c.chains.first()));
            shield.direct_connections = direct;
            shield.proxy_connections = proxy;
        }
    }

    shield
}

/// `(direct, proxied)` by each connection's outbound (first chain hop). REJECT/REJECT-DROP
/// outbounds are blocked traffic, not proxied traffic, so they count toward neither.
fn split_direct_proxy<'a>(outbounds: impl Iterator<Item = Option<&'a String>>) -> (usize, usize) {
    outbounds.fold((0, 0), |(direct, proxy), out| match out.map(|s| s.to_ascii_uppercase()) {
        Some(o) if o == "DIRECT" => (direct + 1, proxy),
        Some(o) if o.starts_with("REJECT") => (direct, proxy),
        _ => (direct, proxy + 1),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_outbounds_are_neither_direct_nor_proxied() {
        let chains = ["DIRECT", "🇺🇸 US-1", "REJECT", "reject-drop", "direct"].map(String::from);
        assert_eq!(split_direct_proxy(chains.iter().map(Some).chain([None])), (2, 2));
    }
}
