use super::models::EnginePhase;
use crate::state::CockpitState;
use std::sync::Arc;
use std::time::{Duration, Instant};

const HEALTHY_EVERY: Duration = Duration::from_secs(20);
const SUSPECT_EVERY: Duration = Duration::from_secs(5);
const STALL_AFTER: u32 = 2;
const FLUSH_COOLDOWN: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Keep,
    Flush(&'static str),
}

/// 连续探测失败判定卡顿；卡顿与恢复各断一次旧连接——经卡死隧道建立的 TCP 不会自己报错，
/// 只能等系统保活（macOS 约 2 分钟）才释放，表现为「断流后一直转圈」。
#[derive(Debug, Default)]
pub struct Watch {
    fails: u32,
    stalled: bool,
    last_flush: Option<Instant>,
}

impl Watch {
    pub fn observe(&mut self, ok: bool, now: Instant) -> Action {
        if ok {
            self.fails = 0;
            // 恢复时必断：卡顿期间建立的连接多半已挂死，不受冷却限制（每次卡顿至多一次）。
            return if std::mem::take(&mut self.stalled) {
                self.last_flush = Some(now);
                Action::Flush("线路恢复")
            } else {
                Action::Keep
            };
        }
        self.fails = self.fails.saturating_add(1);
        if self.fails != STALL_AFTER {
            return Action::Keep;
        }
        self.stalled = true;
        self.gate(Action::Flush("线路卡顿"), now)
    }

    pub fn resumed(&mut self, now: Instant) -> Action {
        self.fails = 0;
        self.stalled = false;
        self.last_flush = None;
        self.gate(Action::Flush("系统唤醒"), now)
    }

    pub fn ack_external_resume(&mut self, now: Instant) {
        self.fails = 0;
        self.stalled = false;
        self.last_flush = Some(now);
    }

    pub fn next_delay(&self) -> Duration {
        if self.fails > 0 { SUSPECT_EVERY } else { HEALTHY_EVERY }
    }

    fn gate(&mut self, action: Action, now: Instant) -> Action {
        if action == Action::Keep {
            return action;
        }
        if self.last_flush.is_some_and(|t| now.duration_since(t) < FLUSH_COOLDOWN) {
            return Action::Keep;
        }
        self.last_flush = Some(now);
        action
    }
}

async fn probe_leaf() -> Option<bool> {
    let leaf = crate::mihomo::proxies::catalog().await.leaf?;
    if leaf.eq_ignore_ascii_case("DIRECT") || leaf.eq_ignore_ascii_case("REJECT") {
        return None;
    }
    Some(crate::mihomo::proxies::delay_of(&leaf).await.is_some())
}

pub fn spawn(state: Arc<CockpitState>) {
    tauri::async_runtime::spawn(async move {
        let mut watch = Watch::default();
        let mut last_wall = chrono::Utc::now().timestamp_millis();
        let mut seen_epoch = crate::platform::power::wake_epoch();
        loop {
            let delay = watch.next_delay();
            tokio::time::sleep(delay).await;
            let now_wall = chrono::Utc::now().timestamp_millis();
            let slept = crate::poller::resumed_from_sleep(last_wall, now_wall, delay.as_secs());
            last_wall = now_wall;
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
            let status = state.engine.snapshot().await;
            if status.phase != EnginePhase::Running || status.mode == "direct" {
                watch = Watch::default();
                continue;
            }
            if !slept && crate::platform::power::in_resume_grace(now_wall, 20_000) {
                continue;
            }
            let action = if slept {
                if crate::platform::power::in_resume_grace(now_wall, 15_000) {
                    watch.ack_external_resume(Instant::now());
                    Action::Keep
                } else {
                    watch.resumed(Instant::now())
                }
            } else {
                match probe_leaf().await {
                    Some(ok) => watch.observe(ok, Instant::now()),
                    None => Action::Keep,
                }
            };
            if let Action::Flush(reason) = action {
                crate::mihomo::reset_connections().await;
                crate::subscription::live::invalidate_delay_cache();
                crate::storage::log::record("info", &format!("{reason}：已断开旧连接，应用将立即重连"));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flushes_once_on_stall_and_once_on_recovery_with_cooldown() {
        let t0 = Instant::now();
        let mut w = Watch::default();
        assert_eq!(w.observe(true, t0), Action::Keep);
        assert_eq!(w.observe(false, t0), Action::Keep);
        assert_eq!(w.next_delay(), SUSPECT_EVERY);
        assert_eq!(w.observe(false, t0), Action::Flush("线路卡顿"));
        assert_eq!(w.observe(false, t0), Action::Keep, "持续失败不反复断连");
        let later = t0 + FLUSH_COOLDOWN;
        assert_eq!(w.observe(true, later), Action::Flush("线路恢复"));
        assert_eq!(w.next_delay(), HEALTHY_EVERY);

        let mut blip = Watch::default();
        assert_eq!(blip.observe(false, t0), Action::Keep);
        assert_eq!(blip.observe(true, t0), Action::Keep, "单次失败不算卡顿");

        let mut quick = Watch::default();
        quick.observe(false, t0);
        assert_eq!(quick.observe(false, t0), Action::Flush("线路卡顿"));
        assert_eq!(quick.observe(true, t0 + Duration::from_secs(10)), Action::Flush("线路恢复"), "恢复总要清掉挂死连接");
        quick.observe(false, t0 + Duration::from_secs(20));
        assert_eq!(quick.observe(false, t0 + Duration::from_secs(25)), Action::Keep, "冷却期内不重复因卡顿断连");
        assert_eq!(quick.resumed(t0 + Duration::from_secs(26)), Action::Flush("系统唤醒"));
        quick.ack_external_resume(t0 + Duration::from_secs(30));
        assert_eq!(quick.next_delay(), HEALTHY_EVERY);
        assert_eq!(quick.observe(false, t0 + Duration::from_secs(40)), Action::Keep);
        assert_eq!(quick.observe(false, t0 + Duration::from_secs(45)), Action::Keep, "外部唤醒后进入冷却期");
    }
}
