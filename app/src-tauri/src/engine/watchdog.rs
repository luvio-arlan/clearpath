use super::models::EnginePhase;
use crate::state::CockpitState;
use std::sync::Arc;
use std::time::{Duration, Instant};

const HEALTHY_EVERY: Duration = Duration::from_secs(25);
const SUSPECT_EVERY: Duration = Duration::from_secs(5);
const STALL_AFTER: u32 = 3;
const FLUSH_COOLDOWN: Duration = Duration::from_secs(90);
const RESUME_GRACE_MS: i64 = 45_000;
const LIVE_TRAFFIC_ACTIVE_BPS: u64 = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Keep,
    Flush(&'static str),
}

/// 连续多次探活失败（且当前无实时吞吐、本机物理上联可达）才判定隧道卡死并仅清理代理连接；
/// 线路恢复时不再二次断连，避免刚重连成功的长连接（如 AI 流式会话）被再次切断。
#[derive(Debug, Default)]
pub struct Watch {
    route: Option<(u64, String)>,
    fails: u32,
    stalled: bool,
    last_flush: Option<Instant>,
}

impl Watch {
    fn observe_route(&mut self, epoch: u64, leaf: String, ok: bool, now: Instant) -> (Action, bool) {
        if self.route.as_ref().is_none_or(|(e, l)| *e != epoch || l != &leaf) {
            self.fails = 0;
            self.stalled = false;
            self.route = Some((epoch, leaf));
        }
        let was_stalled = self.stalled;
        let action = self.observe(ok, now);
        (action, was_stalled && ok)
    }

    pub fn observe(&mut self, ok: bool, now: Instant) -> Action {
        if ok {
            self.fails = 0;
            self.stalled = false;
            return Action::Keep;
        }
        self.fails = self.fails.saturating_add(1);
        // 冷却期只延后本次清理，持续失败仍需重新判断。一旦执行，恢复前不重复清理。
        if self.fails < STALL_AFTER || self.stalled
            || self.last_flush.is_some_and(|t| now.duration_since(t) < FLUSH_COOLDOWN)
        {
            return Action::Keep;
        }
        self.stalled = true;
        self.last_flush = Some(now);
        Action::Flush("线路卡顿")
    }

    pub fn ack_external_resume(&mut self, now: Instant) {
        self.fails = 0;
        self.stalled = false;
        self.last_flush = Some(now);
    }

    pub fn next_delay(&self) -> Duration {
        if self.fails > 0 { SUSPECT_EVERY } else { HEALTHY_EVERY }
    }
}

fn has_active_traffic() -> bool {
    crate::mihomo::latest_live_traffic()
        .is_some_and(|s| s.down_bps >= LIVE_TRAFFIC_ACTIVE_BPS || s.up_bps >= LIVE_TRAFFIC_ACTIVE_BPS)
}

async fn probe_leaf() -> Option<(String, bool)> {
    let leaf = crate::mihomo::proxies::active_route().await.leaf?;
    if crate::mihomo::is_non_proxy_outbound(&leaf) {
        return None;
    }
    if has_active_traffic() {
        return Some((leaf, true));
    }
    let ok = crate::mihomo::proxies::delay_of(&leaf).await.is_some();
    Some((leaf, ok))
}

pub fn spawn(state: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        let mut watch = Watch::default();
        let mut seen_epoch = crate::platform::power::wake_epoch();
        loop {
            let delay = watch.next_delay();
            let last_wall = crate::clock::now_ms();
            tokio::time::sleep(delay).await;
            let now_wall = crate::clock::now_ms();
            let slept = crate::poller::resumed_from_sleep(last_wall, now_wall, delay.as_secs());
            if crate::platform::power::is_system_asleep() {
                watch = Watch::default();
                continue;
            }
            let cur_epoch = crate::platform::power::wake_epoch();
            if cur_epoch != seen_epoch {
                seen_epoch = cur_epoch;
                watch.ack_external_resume(Instant::now());
                continue;
            }
            let epoch = state.engine.net_epoch();
            let status = state.engine.snapshot().await;
            if status.phase != EnginePhase::Running || status.mode == "direct" {
                watch = Watch::default();
                continue;
            }
            if slept {
                state.poll_wake.notify_one();
                watch.ack_external_resume(Instant::now());
                continue;
            }
            if crate::platform::power::in_resume_grace(now_wall, RESUME_GRACE_MS) {
                continue;
            }
            let action = {
                match probe_leaf().await {
                    Some((leaf, ok)) if epoch == state.engine.net_epoch() => {
                        let (act, recovered) = watch.observe_route(epoch, leaf, ok, Instant::now());
                        if recovered {
                            crate::subscription::live::invalidate_delay_cache();
                        }
                        act
                    }
                    _ => {
                        watch = Watch::default();
                        Action::Keep
                    }
                }
            };
            if let Action::Flush(reason) = action {
                if crate::platform::uplink::local_uplink_reachable().await != Some(true) {
                    watch = Watch::default();
                    continue;
                }
                let Ok(_op) = state.engine.op_lock.try_lock() else {
                    watch = Watch::default();
                    continue;
                };
                let current = crate::mihomo::proxies::active_route().await.leaf;
                if current.as_ref() != watch.route.as_ref().map(|(_, leaf)| leaf)
                    || has_active_traffic()
                    || state.engine.net_epoch() != epoch
                    || crate::platform::power::wake_epoch() != cur_epoch
                    || crate::platform::power::is_system_asleep()
                {
                    watch = Watch::default();
                    continue;
                }
                let Some(leaf) = current else { continue };
                crate::mihomo::reset_stalled_leaf(&leaf).await;
                crate::subscription::live::invalidate_delay_cache();
                crate::storage::log::record("info", &format!("{reason}：已尝试清理代理连接，保留直连与 Fake-IP"));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_do_not_cross_manual_or_automatic_route_changes() {
        let now = Instant::now();
        let mut w = Watch::default();
        assert_eq!(w.observe_route(1, "a".into(), false, now), (Action::Keep, false));
        assert_eq!(w.observe_route(1, "b".into(), false, now), (Action::Keep, false));
        assert_eq!(w.observe_route(2, "b".into(), false, now), (Action::Keep, false));
        assert_eq!(w.observe_route(2, "b".into(), false, now), (Action::Keep, false));
        assert_eq!(w.observe_route(2, "b".into(), false, now), (Action::Flush("线路卡顿"), false));
        assert_eq!(w.observe_route(2, "b".into(), true, now), (Action::Keep, true));
        assert_eq!(w.observe_route(3, "b".into(), true, now), (Action::Keep, false));
    }

    #[test]
    fn stall_during_resume_cooldown_is_rechecked_once_afterwards() {
        let mut watch = Watch::default();
        let now = Instant::now();
        watch.ack_external_resume(now);
        for elapsed in [45, 50, 55, 60, 89] {
            assert_eq!(watch.observe(false, now + Duration::from_secs(elapsed)), Action::Keep);
        }
        assert_eq!(watch.observe(false, now + FLUSH_COOLDOWN), Action::Flush("线路卡顿"));
        assert_eq!(watch.observe(false, now + FLUSH_COOLDOWN * 2), Action::Keep);
        assert_eq!(watch.observe(true, now + FLUSH_COOLDOWN * 2), Action::Keep);
    }

    #[test]
    fn flushes_once_after_three_failures_and_never_double_kills_on_recovery() {
        let t0 = Instant::now();
        let mut w = Watch::default();
        assert_eq!(w.observe(true, t0), Action::Keep);
        assert_eq!(w.observe(false, t0), Action::Keep);
        assert_eq!(w.next_delay(), SUSPECT_EVERY);
        assert_eq!(w.observe(false, t0), Action::Keep);
        assert_eq!(w.observe(false, t0), Action::Flush("线路卡顿"));
        assert_eq!(w.observe(false, t0), Action::Keep, "持续失败不反复断连");
        let later = t0 + FLUSH_COOLDOWN;
        assert_eq!(w.observe(true, later), Action::Keep, "恢复时不断开已重连的新会话");
        assert_eq!(w.next_delay(), HEALTHY_EVERY);

        let mut blip = Watch::default();
        assert_eq!(blip.observe(false, t0), Action::Keep);
        assert_eq!(blip.observe(false, t0), Action::Keep);
        assert_eq!(blip.observe(true, t0), Action::Keep, "两次瞬时抖动不算卡死");

        let mut quick = Watch::default();
        quick.observe(false, t0);
        quick.observe(false, t0);
        assert_eq!(quick.observe(false, t0), Action::Flush("线路卡顿"));
        assert_eq!(quick.observe(true, t0 + Duration::from_secs(10)), Action::Keep);
        quick.observe(false, t0 + Duration::from_secs(20));
        quick.observe(false, t0 + Duration::from_secs(25));
        assert_eq!(quick.observe(false, t0 + Duration::from_secs(30)), Action::Keep, "冷却期内不重复因卡顿断连");
        quick.ack_external_resume(t0 + Duration::from_secs(35));
        assert_eq!(quick.next_delay(), HEALTHY_EVERY);
        quick.observe(false, t0 + Duration::from_secs(40));
        quick.observe(false, t0 + Duration::from_secs(45));
        assert_eq!(quick.observe(false, t0 + Duration::from_secs(50)), Action::Keep, "外部唤醒后进入冷却期");
    }
}
