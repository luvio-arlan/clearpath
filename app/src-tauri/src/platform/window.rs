use std::sync::atomic::{AtomicU8, Ordering};
use tauri::window::{Color, Effect, EffectsBuilder};
#[cfg(target_os = "macos")]
use tauri::window::EffectState;
use tauri::{App, AppHandle, Manager, Theme, WebviewWindow};

#[cfg(windows)]
use windows_sys::Win32::{
    Graphics::Dwm::*,
    UI::{
        Controls::MARGINS,
        WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE},
    },
};

const POPOVER_GLASS_RADIUS: f64 = 20.0;
static APPLIED_APPEARANCE_KEY: AtomicU8 = AtomicU8::new(u8::MAX);

fn appearance_key(theme: &str) -> u8 {
    u8::from(theme == "obsidian")
}

#[cfg(any(target_os = "macos", test))]
fn is_kvo_notifying_class(class_name: &str) -> bool {
    class_name.starts_with("NSKVONotifying_")
}

#[cfg(any(target_os = "macos", test))]
fn should_dismiss_for_local_click(
    event_window_number: isize,
    popover_window_number: isize,
    parent_window_number: Option<isize>,
    window_class_name: Option<&str>,
) -> bool {
    if popover_window_number > 0
        && (event_window_number == popover_window_number
            || parent_window_number == Some(popover_window_number))
    {
        return false;
    }
    if window_class_name.is_some_and(|c| c.contains("StatusBar")) {
        return false;
    }
    true
}

#[cfg(any(target_os = "macos", test))]
fn should_disarm_for_seq(armed_seq: u64, disarm_seq: Option<u64>) -> bool {
    disarm_seq.is_none_or(|seq| armed_seq <= seq)
}

fn should_reapply_effects_on_theme_change() -> bool {
    cfg!(windows)
}

fn set_window_theme(window: &WebviewWindow, theme: &str) {
    let _ = window.set_theme(Some(if theme == "obsidian" {
        Theme::Dark
    } else {
        Theme::Light
    }));
}

fn apply_glass_surface(window: &WebviewWindow, theme: &str, radius: Option<f64>) {
    let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
    set_window_theme(window, theme);

    #[cfg(target_os = "macos")]
    {
        let primary = Effect::LiquidGlassRegular;
        let fallback = if radius.is_some() {
            Effect::HudWindow
        } else {
            Effect::UnderWindowBackground
        };
        let mut builder = EffectsBuilder::new()
            .effects([primary, fallback])
            .state(EffectState::Active)
            .interactive(true);
        if let Some(r) = radius {
            builder = builder.radius(r);
        }
        let _ = window.set_effects(builder.build());
    }

    #[cfg(windows)]
    {
        let _ = radius;
        if let Ok(hwnd) = window.hwnd() {
            let dark = i32::from(theme == "obsidian");
            let margins = MARGINS {
                cxLeftWidth: -1,
                cxRightWidth: -1,
                cyTopHeight: -1,
                cyBottomHeight: -1,
            };
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                    (&dark as *const i32).cast(),
                    4,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&DWMWCP_ROUND as *const i32).cast(),
                    4,
                );
                let _ = DwmExtendFrameIntoClientArea(hwnd.0, &margins);
            }
        }
        let _ = window.set_effects(EffectsBuilder::new().effect(Effect::Acrylic).build());
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (theme, radius);
    }
}

pub fn configure_main_window(app: &App, theme: &str) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        let _ = window.set_decorations(false);
        apply_glass_surface(&window, theme, None);
    }
    if let Some(pop) = app.get_webview_window("popover") {
        // 必须先将浮窗改类为 NSPanel，再挂 NSGlassEffectView：后者会给窗口挂 opaque KVO，后改类会冲掉 NSKVONotifying_* 导致切主题时崩。
        #[cfg(target_os = "macos")]
        make_popover_nonactivating(&pop);
        apply_glass_surface(&pop, theme, Some(POPOVER_GLASS_RADIUS));
    }
    APPLIED_APPEARANCE_KEY.store(appearance_key(theme), Ordering::SeqCst);
}

pub fn sync_window_appearance(app: &AppHandle, theme: &str) {
    let key = appearance_key(theme);
    if APPLIED_APPEARANCE_KEY.swap(key, Ordering::SeqCst) == key {
        return;
    }
    let reapply = should_reapply_effects_on_theme_change();
    if let Some(window) = app.get_webview_window("main") {
        if reapply {
            apply_glass_surface(&window, theme, None);
        } else {
            set_window_theme(&window, theme);
        }
    }
    if let Some(pop) = app.get_webview_window("popover") {
        if reapply {
            apply_glass_surface(&pop, theme, Some(POPOVER_GLASS_RADIUS));
        } else {
            set_window_theme(&pop, theme);
        }
        invalidate_window_shadow(&pop);
    }
}

pub fn invalidate_window_shadow(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ptr) = win.ns_window() {
                if !ptr.is_null() {
                    let ns_win = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                    ns_win.setOpaque(false);
                    ns_win.invalidateShadow();
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }
}

#[cfg(target_os = "macos")]
objc2::define_class!(
    #[unsafe(super(objc2_app_kit::NSPanel, objc2_app_kit::NSWindow, objc2_app_kit::NSResponder, objc2::runtime::NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "ClearpathPopoverPanel"]
    struct PopoverPanel;

    impl PopoverPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

#[cfg(target_os = "macos")]
fn convert_popover_to_nonactivating_panel(win: &WebviewWindow) {
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSWindowStyleMask};

    let Ok(ptr) = win.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    let obj = unsafe { &*(ptr as *const AnyObject) };
    let current = obj.class();
    let panel_class = PopoverPanel::class();
    if current == panel_class
        || panel_class.instance_size() > current.instance_size()
        || is_kvo_notifying_class(&current.name().to_string_lossy())
    {
        return;
    }
    unsafe { AnyObject::set_class(obj, panel_class) };
    let panel = unsafe { &*(ptr as *const NSPanel) };
    panel.setStyleMask(panel.styleMask() | NSWindowStyleMask::NonactivatingPanel);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(false);
}

/// 浮窗激活整个应用会让应用菜单占据菜单栏，刘海屏下系统把用户拖到左侧的托盘图标挤回「≫」。
/// 仅限 `configure_main_window` 在挂液态玻璃之前调用，避免 `set_class` 冲掉 KVO 子类。
#[cfg(target_os = "macos")]
fn make_popover_nonactivating(window: &WebviewWindow) {
    if objc2::MainThreadMarker::new().is_some() {
        convert_popover_to_nonactivating_panel(window);
        return;
    }
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        convert_popover_to_nonactivating_panel(&win);
    });
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug)]
pub struct PopoverFrame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(target_os = "macos")]
objc2::define_class!(
    #[unsafe(super(objc2::runtime::NSObject))]
    #[thread_kind = objc2::MainThreadOnly]
    #[name = "ClearpathPopoverWorkspaceObserver"]
    struct PopoverWorkspaceObserver;

    impl PopoverWorkspaceObserver {
        #[unsafe(method(onWorkspaceDismiss:))]
        fn on_workspace_dismiss(&self, _note: &objc2_foundation::NSNotification) {
            trigger_popover_dismiss_on_main();
        }
    }
);

#[cfg(target_os = "macos")]
struct PopoverDismissGuards {
    seq: u64,
    global_monitor: Option<objc2::rc::Retained<objc2::runtime::AnyObject>>,
    local_monitor: Option<objc2::rc::Retained<objc2::runtime::AnyObject>>,
    workspace_observer: Option<objc2::rc::Retained<PopoverWorkspaceObserver>>,
    on_dismiss: std::sync::Arc<dyn Fn() + Send + Sync>,
}

#[cfg(target_os = "macos")]
std::thread_local! {
    static POPOVER_DISMISS: std::cell::RefCell<Option<PopoverDismissGuards>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "macos")]
fn trigger_popover_dismiss_on_main() {
    let cb = POPOVER_DISMISS.with(|slot| slot.borrow().as_ref().map(|g| std::sync::Arc::clone(&g.on_dismiss)));
    if let Some(cb) = cb {
        cb();
    }
}

#[cfg(target_os = "macos")]
fn disarm_popover_dismiss_on_main(max_seq: Option<u64>) {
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
fn arm_popover_dismiss_on_main(
    mtm: objc2::MainThreadMarker,
    popover_window_number: isize,
    seq: u64,
    on_dismiss: std::sync::Arc<dyn Fn() + Send + Sync>,
) {
    use block2::RcBlock;
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{
        NSEvent, NSEventMask, NSWorkspace, NSWorkspaceActiveSpaceDidChangeNotification,
        NSWorkspaceDidActivateApplicationNotification,
    };
    use std::ptr::NonNull;
    use std::sync::Arc;

    disarm_popover_dismiss_on_main(None);

    let mask =
        NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::OtherMouseDown;

    let on_global = Arc::clone(&on_dismiss);
    let global_block = RcBlock::new(move |_event: NonNull<NSEvent>| {
        on_global();
    });
    let global_monitor = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global_block);

    let on_local = Arc::clone(&on_dismiss);
    let local_block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        let ev = unsafe { event.as_ref() };
        let ev_win_num = ev.windowNumber();
        let ev_win = MainThreadMarker::new().and_then(|m| ev.window(m));
        let parent_win_num = ev_win
            .as_ref()
            .and_then(|w| w.parentWindow())
            .map(|p| p.windowNumber());
        let class_name = ev_win.as_ref().map(|w| {
            let obj: &objc2::runtime::AnyObject = w;
            obj.class().name().to_string_lossy().into_owned()
        });
        if should_dismiss_for_local_click(
            ev_win_num,
            popover_window_number,
            parent_win_num,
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
        disarm_popover_dismiss_on_main(Some(seq));
    });
}

#[cfg(target_os = "macos")]
pub fn present_popover_macos(
    window: &WebviewWindow,
    frame: PopoverFrame,
    interactive: bool,
    seq: u64,
    is_current: std::sync::Arc<dyn Fn() -> bool + Send + Sync>,
    on_dismiss: Option<std::sync::Arc<dyn Fn() + Send + Sync>>,
) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior};
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};

    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        if !is_current() {
            return;
        }
        let Ok(ptr) = win.ns_window() else { return };
        if ptr.is_null() {
            return;
        }
        let primary_h = NSScreen::screens(mtm)
            .firstObject()
            .map_or(956.0, |s| s.frame().size.height);
        let rect = CGRect::new(
            CGPoint::new(frame.x, primary_h - frame.y - frame.height),
            CGSize::new(frame.width, frame.height),
        );
        let ns_win = unsafe { &*(ptr as *const NSWindow) };
        ns_win.setLevel(NSStatusWindowLevel);
        ns_win.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns_win.setMovable(false);
        ns_win.setOpaque(false);
        ns_win.setFrame_display(rect, true);
        if interactive {
            ns_win.makeKeyAndOrderFront(None);
            if let Some(cb) = on_dismiss {
                arm_popover_dismiss_on_main(mtm, ns_win.windowNumber(), seq, cb);
            }
        } else {
            disarm_popover_dismiss_on_main(Some(seq));
            ns_win.orderFrontRegardless();
        }
        ns_win.invalidateShadow();
    });
}

#[cfg(target_os = "macos")]
pub fn repin_popover_frame_macos(window: &WebviewWindow, frame: PopoverFrame) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};

    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Ok(ptr) = win.ns_window() else { return };
        if ptr.is_null() {
            return;
        }
        let primary_h = NSScreen::screens(mtm)
            .firstObject()
            .map_or(956.0, |s| s.frame().size.height);
        let target = CGRect::new(
            CGPoint::new(frame.x, primary_h - frame.y - frame.height),
            CGSize::new(frame.width, frame.height),
        );
        let ns_win = unsafe { &*(ptr as *const NSWindow) };
        let cur = ns_win.frame();
        if (cur.origin.x - target.origin.x).abs() > 1.0
            || (cur.origin.y - target.origin.y).abs() > 1.0
            || (cur.size.width - target.size.width).abs() > 1.0
            || (cur.size.height - target.size.height).abs() > 1.0
        {
            ns_win.setFrame_display(target, true);
            ns_win.invalidateShadow();
        }
    });
}

/// 浮窗激活时应用菜单会占据菜单栏：刘海屏空间不足时系统把托盘图标挤进「≫」折叠区，故只保留快捷键必需的三组菜单。
#[cfg(target_os = "macos")]
pub fn compact_app_menu<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, PredefinedMenuItem as P, Submenu};
    let app_menu = Submenu::with_items(
        app,
        "Clearpath",
        true,
        &[&P::about(app, None, None)?, &P::separator(app)?, &P::hide(app, None)?, &P::hide_others(app, None)?, &P::separator(app)?, &P::quit(app, None)?],
    )?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[&P::undo(app, None)?, &P::redo(app, None)?, &P::separator(app)?, &P::cut(app, None)?, &P::copy(app, None)?, &P::paste(app, None)?, &P::select_all(app, None)?],
    )?;
    let window = Submenu::with_items(app, "窗口", true, &[&P::minimize(app, None)?, &P::close_window(app, None)?])?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

#[cfg(not(target_os = "macos"))]
pub fn show_floating_no_activate(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
            }
        } else {
            let _ = window.show();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.show();
    }
}

pub fn load_tray_icon(_app: &tauri::App) -> tauri::Result<(tauri::image::Image<'static>, bool)> {
    #[cfg(target_os = "macos")]
    let bytes = include_bytes!("../../icons/tray-icon.png");
    #[cfg(not(target_os = "macos"))]
    let bytes = include_bytes!("../../icons/tray-icon-win.png");
    Ok((
        tauri::image::Image::from_bytes(bytes)?,
        cfg!(target_os = "macos"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_key_tracks_theme_only() {
        assert_ne!(appearance_key("titanium"), appearance_key("obsidian"));
        assert_eq!(appearance_key("titanium"), appearance_key("unknown"));
    }

    #[test]
    fn guards_kvo_swizzled_classes_and_macos_theme_sync_skips_effect_teardown() {
        assert!(is_kvo_notifying_class("NSKVONotifying_TaoWindow"));
        assert!(!is_kvo_notifying_class("TaoWindow"));
        assert!(!is_kvo_notifying_class("ClearpathPopoverPanel"));
        assert_eq!(should_reapply_effects_on_theme_change(), cfg!(windows));
    }

    #[test]
    fn local_click_dismiss_exempts_popover_children_and_status_bar_only() {
        assert!(!should_dismiss_for_local_click(42, 42, None, Some("ClearpathPopoverPanel")));
        assert!(!should_dismiss_for_local_click(99, 42, Some(42), Some("NSPopoverWindow")));
        assert!(!should_dismiss_for_local_click(7, 42, None, Some("NSStatusBarWindow")));
        assert!(should_dismiss_for_local_click(12, 42, None, Some("TaoWindow")));
        assert!(should_dismiss_for_local_click(0, 42, None, None));
        assert!(should_dismiss_for_local_click(0, 0, None, None));
    }

    #[test]
    fn disarm_seq_ignores_stale_hide_after_newer_open() {
        assert!(should_disarm_for_seq(5, None));
        assert!(should_disarm_for_seq(5, Some(5)));
        assert!(should_disarm_for_seq(5, Some(6)));
        assert!(!should_disarm_for_seq(6, Some(5)));
    }
}
