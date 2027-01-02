use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use tauri::AppHandle;
use tokio::sync::Notify;

#[derive(Default)]
pub struct PowerTracker {
    system_asleep: AtomicBool,
    screen_asleep: AtomicBool,
    #[cfg(any(target_os = "macos", test))]
    sleep_started_ms: AtomicI64,
    pending_sleep_start_ms: AtomicI64,
    pending_wake_ms: AtomicI64,
    last_wake_ms: AtomicI64,
    started_at_ms: AtomicI64,
    wake_epoch: AtomicU64,
}

impl PowerTracker {
    pub fn mark_started(&self, now_ms: i64) {
        let _ = self
            .started_at_ms
            .compare_exchange(0, now_ms, Ordering::SeqCst, Ordering::SeqCst);
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn mark_sleep(&self, now_ms: i64) {
        if !self.system_asleep.swap(true, Ordering::SeqCst) {
            self.sleep_started_ms.store(now_ms, Ordering::SeqCst);
        }
        self.screen_asleep.store(true, Ordering::SeqCst);
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn mark_wake(&self, now_ms: i64) -> bool {
        let was_asleep = self.system_asleep.swap(false, Ordering::SeqCst);
        self.screen_asleep.store(false, Ordering::SeqCst);
        let sleep_start = self.sleep_started_ms.swap(0, Ordering::SeqCst);
        if was_asleep {
            let start = if sleep_start > 0 { sleep_start } else { now_ms };
            self.pending_sleep_start_ms.store(start, Ordering::SeqCst);
            self.pending_wake_ms.store(now_ms, Ordering::SeqCst);
            self.last_wake_ms.store(now_ms, Ordering::SeqCst);
            self.wake_epoch.fetch_add(1, Ordering::SeqCst);
        }
        was_asleep
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn mark_screen_sleep(&self) {
        self.screen_asleep.store(true, Ordering::SeqCst);
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn mark_screen_wake(&self, now_ms: i64) -> bool {
        let was_dark = self.screen_asleep.swap(false, Ordering::SeqCst);
        if self.system_asleep.load(Ordering::SeqCst) {
            return self.mark_wake(now_ms);
        }
        was_dark
    }

    pub fn record_resume(&self, wake_ms: i64) {
        self.last_wake_ms.store(wake_ms, Ordering::SeqCst);
        self.wake_epoch.fetch_add(1, Ordering::SeqCst);
    }

    pub fn take_pending_resume(&self) -> Option<(i64, i64)> {
        let wake = self.pending_wake_ms.swap(0, Ordering::SeqCst);
        if wake <= 0 {
            return None;
        }
        let start = self.pending_sleep_start_ms.swap(0, Ordering::SeqCst);
        Some((if start > 0 { start } else { wake }, wake))
    }

    pub fn is_system_asleep(&self) -> bool {
        self.system_asleep.load(Ordering::SeqCst)
    }

    pub fn is_screen_asleep(&self) -> bool {
        self.screen_asleep.load(Ordering::SeqCst)
    }

    pub fn wake_epoch(&self) -> u64 {
        self.wake_epoch.load(Ordering::SeqCst)
    }

    pub fn in_grace(&self, now_ms: i64, grace_ms: i64) -> bool {
        let within = |since: i64| since > 0 && now_ms >= since && now_ms - since < grace_ms;
        within(self.last_wake_ms.load(Ordering::SeqCst))
            || within(self.started_at_ms.load(Ordering::SeqCst))
    }
}

static TRACKER: PowerTracker = PowerTracker {
    system_asleep: AtomicBool::new(false),
    screen_asleep: AtomicBool::new(false),
    #[cfg(any(target_os = "macos", test))]
    sleep_started_ms: AtomicI64::new(0),
    pending_sleep_start_ms: AtomicI64::new(0),
    pending_wake_ms: AtomicI64::new(0),
    last_wake_ms: AtomicI64::new(0),
    started_at_ms: AtomicI64::new(0),
    wake_epoch: AtomicU64::new(0),
};
static WAKE_NOTIFY: OnceLock<Arc<Notify>> = OnceLock::new();

pub fn is_system_asleep() -> bool {
    TRACKER.is_system_asleep()
}

pub fn is_screen_asleep() -> bool {
    TRACKER.is_screen_asleep()
}

pub fn take_pending_resume() -> Option<(i64, i64)> {
    TRACKER.take_pending_resume()
}

pub fn wake_epoch() -> u64 {
    TRACKER.wake_epoch()
}

pub fn record_resume(wake_ms: i64) {
    TRACKER.record_resume(wake_ms);
}

pub fn in_resume_grace(now_ms: i64, grace_ms: i64) -> bool {
    TRACKER.in_grace(now_ms, grace_ms)
}

#[cfg(target_os = "macos")]
fn notify_wake() {
    if let Some(n) = WAKE_NOTIFY.get() {
        n.notify_one();
    }
}

#[cfg(target_os = "macos")]
objc2::define_class!(
    #[unsafe(super(objc2::runtime::NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "ClearpathPowerObserver"]
    struct PowerObserver;

    impl PowerObserver {
        #[unsafe(method(onWillSleep:))]
        fn on_will_sleep(&self, _note: &objc2_foundation::NSNotification) {
            TRACKER.mark_sleep(crate::clock::now_ms());
        }

        #[unsafe(method(onDidWake:))]
        fn on_did_wake(&self, _note: &objc2_foundation::NSNotification) {
            if TRACKER.mark_wake(crate::clock::now_ms()) {
                notify_wake();
            }
        }

        #[unsafe(method(onScreensDidSleep:))]
        fn on_screens_did_sleep(&self, _note: &objc2_foundation::NSNotification) {
            TRACKER.mark_screen_sleep();
        }

        #[unsafe(method(onScreensDidWake:))]
        fn on_screens_did_wake(&self, _note: &objc2_foundation::NSNotification) {
            if TRACKER.mark_screen_wake(crate::clock::now_ms()) {
                notify_wake();
            }
        }
    }
);

pub fn install(app: &AppHandle, wake_notify: Arc<Notify>) {
    TRACKER.mark_started(crate::clock::now_ms());
    let _ = WAKE_NOTIFY.set(wake_notify);
    #[cfg(target_os = "macos")]
    {
        use objc2::{msg_send, sel, MainThreadMarker};
        use objc2_app_kit::{
            NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidSleepNotification,
            NSWorkspaceScreensDidWakeNotification, NSWorkspaceWillSleepNotification,
        };
        let _ = app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let observer: objc2::rc::Retained<PowerObserver> =
                unsafe { msg_send![mtm.alloc::<PowerObserver>(), init] };
            let center = NSWorkspace::sharedWorkspace().notificationCenter();
            unsafe {
                center.addObserver_selector_name_object(
                    &observer,
                    sel!(onWillSleep:),
                    Some(NSWorkspaceWillSleepNotification),
                    None,
                );
                center.addObserver_selector_name_object(
                    &observer,
                    sel!(onDidWake:),
                    Some(NSWorkspaceDidWakeNotification),
                    None,
                );
                center.addObserver_selector_name_object(
                    &observer,
                    sel!(onScreensDidSleep:),
                    Some(NSWorkspaceScreensDidSleepNotification),
                    None,
                );
                center.addObserver_selector_name_object(
                    &observer,
                    sel!(onScreensDidWake:),
                    Some(NSWorkspaceScreensDidWakeNotification),
                    None,
                );
            }
            std::mem::forget(observer);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sleep_suppresses_darkwake_until_full_wake_and_tracks_grace_window() {
        let p = PowerTracker::default();
        p.mark_started(10_000);
        assert!(p.in_grace(25_000, 30_000));
        assert!(!p.in_grace(45_000, 30_000));

        p.mark_sleep(100_000);
        assert!(p.is_system_asleep());
        assert!(p.is_screen_asleep());
        assert!(p.take_pending_resume().is_none());

        assert!(p.mark_wake(500_000));
        assert!(!p.is_system_asleep());
        assert!(!p.is_screen_asleep());
        assert_eq!(p.take_pending_resume(), Some((100_000, 500_000)));
        assert!(p.take_pending_resume().is_none());
        assert!(p.in_grace(515_000, 30_000));
        assert!(!p.in_grace(535_000, 30_000));
        assert_eq!(p.wake_epoch(), 1);

        p.mark_screen_sleep();
        assert!(p.is_screen_asleep() && !p.is_system_asleep());
        assert!(p.mark_screen_wake(550_000));
        assert!(!p.mark_screen_wake(550_001));
        assert!(p.take_pending_resume().is_none());
        assert_eq!(p.wake_epoch(), 1);
        assert!(!p.is_screen_asleep());

        p.mark_sleep(600_000);
        assert!(p.mark_screen_wake(700_000), "screen wake rescues missed DidWake");
        assert!(!p.is_system_asleep());
        assert_eq!(p.take_pending_resume(), Some((600_000, 700_000)));
    }
}
