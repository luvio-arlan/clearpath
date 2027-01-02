#[cfg(target_os = "macos")]
use std::cell::RefCell;
#[cfg(target_os = "macos")]
use std::sync::Arc;
#[cfg(target_os = "macos")]
use tauri::{AppHandle, WebviewWindow};

#[derive(Clone, Copy, Debug)]
pub(super) struct ScreenRect {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
}

impl ScreenRect {
    fn contains(self, px: f64, py: f64) -> bool {
        self.width > 0.0
            && self.height > 0.0
            && px >= self.x
            && px <= self.x + self.width
            && py >= self.y
            && py <= self.y + self.height
    }
}

pub(super) fn should_dismiss_for_mouse_down(
    click_point: (f64, f64),
    popover_frame: Option<ScreenRect>,
    hit_window_number: isize,
    popover_window_number: isize,
    parent_window_number: Option<isize>,
    window_class_name: Option<&str>,
) -> bool {
    // 非激活 NSPanel 不会激活应用，macOS 在应用非激活态下点击浮窗内部仍可能触发全局鼠标监听；
    // 命中浮窗区域、浮窗/子窗口或状态栏图标窗口时一律放行，避免在 mouseDown 阶段吞掉按钮点击。
    if popover_frame.is_some_and(|r| r.contains(click_point.0, click_point.1)) {
        return false;
    }
    if popover_window_number > 0
        && (hit_window_number == popover_window_number
            || parent_window_number == Some(popover_window_number))
    {
        return false;
    }
    if window_class_name.is_some_and(|c| c.contains("StatusBar")) {
        return false;
    }
    true
}

pub(super) fn should_dismiss_for_workspace_activation(
    activated_pid: Option<i32>,
    own_pid: i32,
) -> bool {
    activated_pid != Some(own_pid)
}

pub(super) fn should_disarm_for_seq(armed_seq: u64, disarm_seq: Option<u64>) -> bool {
    disarm_seq.is_none_or(|seq| armed_seq <= seq)
}

#[cfg(target_os = "macos")]
objc2::define_class!(
    #[unsafe(super(objc2::runtime::NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "ClearpathPopoverWorkspaceObserver"]
    struct PopoverWorkspaceObserver;

    impl PopoverWorkspaceObserver {
        #[unsafe(method(onWorkspaceDismiss:))]
        fn on_workspace_dismiss(&self, note: &objc2_foundation::NSNotification) {
            use objc2_app_kit::{NSRunningApplication, NSWorkspaceApplicationKey};
            let activated_pid = note.userInfo().and_then(|info| {
                let obj = info.objectForKey(unsafe { NSWorkspaceApplicationKey })?;
                obj.downcast_ref::<NSRunningApplication>()
                    .map(|app| app.processIdentifier())
            });
            if should_dismiss_for_workspace_activation(activated_pid, std::process::id() as i32) {
                trigger_on_main();
            }
        }
    }
);

#[cfg(target_os = "macos")]
struct PopoverDismissGuards {
    seq: u64,
    global_monitor: Option<objc2::rc::Retained<objc2::runtime::AnyObject>>,
    local_monitor: Option<objc2::rc::Retained<objc2::runtime::AnyObject>>,
    workspace_observer: Option<objc2::rc::Retained<PopoverWorkspaceObserver>>,
    on_dismiss: Arc<dyn Fn() + Send + Sync>,
}

#[cfg(target_os = "macos")]
std::thread_local! {
    static POPOVER_DISMISS: RefCell<Option<PopoverDismissGuards>> = const { RefCell::new(None) };
}

#[cfg(target_os = "macos")]
fn trigger_on_main() {
    let cb = POPOVER_DISMISS.with(|slot| {
        slot.borrow()
            .as_ref()
            .map(|g| Arc::clone(&g.on_dismiss))
    });
    if let Some(cb) = cb {
        cb();
    }
}

#[cfg(target_os = "macos")]
fn live_popover_geometry(win: &WebviewWindow) -> Option<(isize, ScreenRect)> {
    let ptr = win.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    let ns_win = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
    let f = ns_win.frame();
    Some((
        ns_win.windowNumber(),
        ScreenRect {
            x: f.origin.x,
            y: f.origin.y,
            width: f.size.width,
            height: f.size.height,
        },
    ))
}

#[cfg(target_os = "macos")]
fn own_window_meta(win: Option<&objc2_app_kit::NSWindow>) -> (Option<isize>, Option<String>) {
    let parent_num = win.and_then(|w| w.parentWindow()).map(|p| p.windowNumber());
    let class_name = win.map(|w| {
        let obj: &objc2::runtime::AnyObject = w;
        obj.class().name().to_string_lossy().into_owned()
    });
    (parent_num, class_name)
}

#[cfg(target_os = "macos")]
pub(super) fn disarm_on_main(max_seq: Option<u64>) {
    use objc2_app_kit::{NSEvent, NSWorkspace};

    if objc2::MainThreadMarker::new().is_none() {
        return;
    }
    let taken = POPOVER_DISMISS.with(|slot| {
        let mut guard = slot.borrow_mut();
        if guard
            .as_ref()
            .is_some_and(|g| should_disarm_for_seq(g.seq, max_seq))
        {
            guard.take()
        } else {
            None
        }
    });
    if let Some(guards) = taken {
        if let Some(monitor) = guards.global_monitor {
            unsafe { NSEvent::removeMonitor(&monitor) };
        }
        if let Some(monitor) = guards.local_monitor {
            unsafe { NSEvent::removeMonitor(&monitor) };
        }
        if let Some(observer) = guards.workspace_observer {
            let center = NSWorkspace::sharedWorkspace().notificationCenter();
            unsafe { center.removeObserver(&observer) };
        }
    }
}

/// 非激活 NSPanel 不会激活整个应用，点击桌面或其他应用窗口时系统未必触发 windowDidResignKey；
/// 仅在交互浮窗打开期间挂接鼠标按下与工作区切换监听，收起时即刻卸载。
#[cfg(target_os = "macos")]
pub(super) fn arm_on_main(
    mtm: objc2::MainThreadMarker,
    win: &WebviewWindow,
    seq: u64,
    status: ScreenRect,
    on_dismiss: Arc<dyn Fn() + Send + Sync>,
) {
    use block2::RcBlock;
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{
        NSApplication, NSEvent, NSEventMask, NSWindow, NSWorkspace,
        NSWorkspaceActiveSpaceDidChangeNotification, NSWorkspaceDidActivateApplicationNotification,
    };
    use std::ptr::NonNull;

    disarm_on_main(None);

    let mask =
        NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::OtherMouseDown;

    let on_global = Arc::clone(&on_dismiss);
    let win_global = win.clone();
    let global_block = RcBlock::new(move |_event: NonNull<NSEvent>| {
        let loc = NSEvent::mouseLocation();
        // The status item now belongs to the service. Its mouse-down is a
        // global event here. Only the service should toggle or switch the panel.
        if status.contains(loc.x, loc.y) { return; }
        let (pop_num, pop_frame) =
            live_popover_geometry(&win_global).map_or((0, None), |(n, f)| (n, Some(f)));
        let (hit_num, hit_own) = MainThreadMarker::new().map_or((0, None), |m| {
            let num = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(loc, 0, m);
            let own = NSApplication::sharedApplication(m).windowWithWindowNumber(num);
            (num, own)
        });
        let (parent_num, class_name) = own_window_meta(hit_own.as_deref());
        if should_dismiss_for_mouse_down(
            (loc.x, loc.y),
            pop_frame,
            hit_num,
            pop_num,
            parent_num,
            class_name.as_deref(),
        ) {
            on_global();
        }
    });
    let global_monitor = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global_block);

    let on_local = Arc::clone(&on_dismiss);
    let win_local = win.clone();
    let local_block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        let ev = unsafe { event.as_ref() };
        let loc = NSEvent::mouseLocation();
        let (pop_num, pop_frame) =
            live_popover_geometry(&win_local).map_or((0, None), |(n, f)| (n, Some(f)));
        let ev_win_num = ev.windowNumber();
        let ev_win = MainThreadMarker::new().and_then(|m| ev.window(m));
        let (parent_num, class_name) = own_window_meta(ev_win.as_deref());
        if should_dismiss_for_mouse_down(
            (loc.x, loc.y),
            pop_frame,
            ev_win_num,
            pop_num,
            parent_num,
            class_name.as_deref(),
        ) {
            on_local();
        }
        event.as_ptr()
    });
    let local_monitor =
        unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local_block) };

    let observer: objc2::rc::Retained<PopoverWorkspaceObserver> =
        unsafe { msg_send![mtm.alloc::<PopoverWorkspaceObserver>(), init] };
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    unsafe {
        center.addObserver_selector_name_object(
            &observer,
            sel!(onWorkspaceDismiss:),
            Some(NSWorkspaceDidActivateApplicationNotification),
            None,
        );
        center.addObserver_selector_name_object(
            &observer,
            sel!(onWorkspaceDismiss:),
            Some(NSWorkspaceActiveSpaceDidChangeNotification),
            None,
        );
    }

    POPOVER_DISMISS.with(|slot| {
        *slot.borrow_mut() = Some(PopoverDismissGuards {
            seq,
            global_monitor,
            local_monitor,
            workspace_observer: Some(observer),
            on_dismiss,
        });
    });
}

#[cfg(target_os = "macos")]
pub fn disarm_popover_dismiss_macos(app: &AppHandle, seq: u64) {
    let _ = app.run_on_main_thread(move || {
        disarm_on_main(Some(seq));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mouse_down_dismiss_exempts_popover_rect_windows_and_status_bar() {
        let frame = Some(ScreenRect { x: 700.0, y: 400.0, width: 408.0, height: 492.0 });
        assert!(!should_dismiss_for_mouse_down((1050.0, 420.0), frame, 0, 42, None, None));
        assert!(!should_dismiss_for_mouse_down((100.0, 100.0), frame, 42, 42, None, Some("ClearpathPopoverPanel")));
        assert!(!should_dismiss_for_mouse_down((100.0, 100.0), frame, 99, 42, Some(42), Some("NSPopoverWindow")));
        assert!(!should_dismiss_for_mouse_down((900.0, 930.0), frame, 7, 42, None, Some("NSStatusBarWindow")));
        assert!(should_dismiss_for_mouse_down((200.0, 200.0), frame, 12, 42, None, Some("TaoWindow")));
        assert!(should_dismiss_for_mouse_down((200.0, 200.0), frame, 0, 42, None, None));
        assert!(should_dismiss_for_mouse_down((200.0, 200.0), None, 0, 0, None, None));
    }

    #[test]
    fn workspace_activation_ignores_own_process() {
        assert!(!should_dismiss_for_workspace_activation(Some(1234), 1234));
        assert!(should_dismiss_for_workspace_activation(Some(5678), 1234));
        assert!(should_dismiss_for_workspace_activation(None, 1234));
    }

    #[test]
    fn disarm_seq_ignores_stale_hide_after_newer_open() {
        assert!(should_disarm_for_seq(5, None));
        assert!(should_disarm_for_seq(5, Some(5)));
        assert!(should_disarm_for_seq(5, Some(6)));
        assert!(!should_disarm_for_seq(6, Some(5)));
    }
}
