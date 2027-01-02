#[cfg(target_os = "macos")]
pub use super::popover_dismiss::disarm_popover_dismiss_macos;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::window::{Color, Effect, EffectsBuilder};
#[cfg(target_os = "macos")]
use tauri::window::EffectState;
use tauri::{AppHandle, Manager, Theme, WebviewWindow};

#[cfg(windows)]
use windows_sys::Win32::{
    Graphics::Dwm::*,
    UI::{
        Controls::MARGINS,
        WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE},
    },
};

const POPOVER_GLASS_RADIUS: f64 = 20.0;
#[cfg(any(target_os = "macos", test))]
const MIN_APPKIT_CAN_JOIN_ALL_APPS: f64 = 2299.0;
static APPLIED_APPEARANCE_KEY: AtomicU8 = AtomicU8::new(u8::MAX);
#[cfg(target_os = "macos")]
static POPOVER_INTERACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static CONVERT_NEXT_POPOVER_PANEL: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static SUPER_SET_CONTENT_VIEW: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());
#[cfg(target_os = "macos")]
static INSTALL_PANEL_HOOK: std::sync::Once = std::sync::Once::new();

pub fn copy_subscription(link: &str) -> bool {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;
    objc2::rc::autoreleasepool(|_| {
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        // SAFETY: AppKit exports the immutable standard string pasteboard type.
        board.setString_forType(&NSString::from_str(link), unsafe { NSPasteboardTypeString })
    })
}

fn appearance_key(theme: &str) -> u8 {
    u8::from(theme == "obsidian")
}

#[cfg(any(target_os = "macos", test))]
fn is_kvo_notifying_class(class_name: &str) -> bool {
    class_name.starts_with("NSKVONotifying_")
}

#[cfg(any(target_os = "macos", test))]
fn supports_join_all_applications(appkit_version: f64) -> bool {
    appkit_version >= MIN_APPKIT_CAN_JOIN_ALL_APPS
}

#[cfg(any(target_os = "macos", test))]
fn can_swizzle_to_panel(current_name: &str, panel_name: &str, current_size: usize, panel_size: usize) -> bool {
    current_name != panel_name
        && panel_size == current_size
        && !is_kvo_notifying_class(current_name)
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

pub(crate) fn ensure_popover_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(existing) = app.get_webview_window("popover") {
        return Some(existing);
    }
    let cfg = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "popover")?;
    // The NSPanel owns AppKit observers for its entire lifetime. Keep the
    // native host and replace only its child WKWebView when the panel is idle.
    let first = app.get_window("popover").is_none();
    let create = || -> tauri::Result<()> {
        let panel = if let Some(host) = app.get_window("popover") {
            host
        } else {
            #[cfg(target_os = "macos")]
            let _panel_guard = arm_next_popover_panel_conversion();
            tauri::window::WindowBuilder::from_config(app, cfg)?.build()?
        };
        let child = tauri::webview::WebviewBuilder::from_config(cfg);
        #[cfg(not(target_os = "macos"))]
        let child = child.auto_resize();
        panel.add_child(child, tauri::LogicalPosition::new(0., 0.), panel.inner_size()?)?;
        Ok(())
    };
    if let Err(err) = create() {
        crate::storage::log::record("warn", &format!("popover webview build failed: {err}"));
        return None;
    }
    let win = app.get_webview_window("popover")?;
    let theme = if APPLIED_APPEARANCE_KEY.load(Ordering::SeqCst) == 1 { "obsidian" } else { "titanium" };
    if first {
        #[cfg(target_os = "macos")]
        make_popover_nonactivating(&win);
        apply_glass_surface(&win, theme, Some(POPOVER_GLASS_RADIUS));
    } else {
        set_window_theme(&win, theme);
    }
    Some(win)
}

pub(crate) fn rebuild_main(app: &AppHandle, tab: &str) -> Option<WebviewWindow> {
    let mut cfg = app.config().app.windows.iter().find(|w| w.label == "main")?.clone();
    // Only internal navigation keys reach this function, never a URL or a draft.
    if !tab.is_empty() { cfg.url = tauri::WebviewUrl::App(format!("index.html?tab={tab}").into()); }
    cfg.visible = false;
    match tauri::WebviewWindowBuilder::from_config(app, &cfg).and_then(|b| b.build()) {
        Ok(win) => {
            let theme = if APPLIED_APPEARANCE_KEY.load(Ordering::SeqCst) == 1 { "obsidian" } else { "titanium" };
            apply_glass_surface(&win, theme, None);
            Some(win)
        }
        Err(err) => {
            crate::storage::log::record("warn", &format!("main window rebuild failed: {err}"));
            None
        }
    }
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
    // 与 tao::TaoWindow 的 WindowState（两个 Cell<bool>）保持同等实例体积，满足 object_setClass 布局约束。
    #[ivars = [u8; 2]]
    struct PopoverPanel;

    impl PopoverPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            POPOVER_INTERACTIVE.load(Ordering::SeqCst)
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

#[cfg(target_os = "macos")]
fn popover_collection_behavior() -> objc2_app_kit::NSWindowCollectionBehavior {
    use objc2_app_kit::{NSAppKitVersionNumber, NSWindowCollectionBehavior};
    let mut behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
        | NSWindowCollectionBehavior::FullScreenAuxiliary
        | NSWindowCollectionBehavior::Stationary
        | NSWindowCollectionBehavior::IgnoresCycle;
    if supports_join_all_applications(unsafe { NSAppKitVersionNumber }) {
        behavior |= NSWindowCollectionBehavior::CanJoinAllApplications;
    }
    behavior
}

#[cfg(target_os = "macos")]
fn convert_ns_window_ptr_to_nonactivating_panel(ptr: *mut std::ffi::c_void) -> bool {
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSPopUpMenuWindowLevel, NSWindowStyleMask};

    if ptr.is_null() {
        return false;
    }
    let obj = unsafe { &*(ptr as *const AnyObject) };
    let current = obj.class();
    let panel_class = PopoverPanel::class();
    let current_name = current.name().to_string_lossy();
    let panel_name = panel_class.name().to_string_lossy();
    if !can_swizzle_to_panel(
        &current_name,
        &panel_name,
        current.instance_size(),
        panel_class.instance_size(),
    ) {
        return false;
    }
    unsafe { AnyObject::set_class(obj, panel_class) };
    let panel = unsafe { &*(ptr as *const NSPanel) };
    panel.setStyleMask(panel.styleMask() | NSWindowStyleMask::NonactivatingPanel);
    panel.setFloatingPanel(true);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(false);
    panel.setLevel(NSPopUpMenuWindowLevel);
    panel.setCollectionBehavior(popover_collection_behavior());
    true
}

#[cfg(target_os = "macos")]
fn convert_popover_to_nonactivating_panel(win: &WebviewWindow) {
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSPopUpMenuWindowLevel, NSWindow};
    use objc2_foundation::NSObjectProtocol;

    let Ok(ptr) = win.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    let _ = convert_ns_window_ptr_to_nonactivating_panel(ptr);
    let ns_win = unsafe { &*(ptr as *const NSWindow) };
    ns_win.setLevel(NSPopUpMenuWindowLevel);
    ns_win.setCollectionBehavior(popover_collection_behavior());
    if !ns_win.isKindOfClass(NSPanel::class()) {
        crate::storage::log::record("warn", "popover window failed to convert to NSPanel");
    }
}

#[cfg(target_os = "macos")]
unsafe extern "C" fn tao_window_set_content_view_hook(
    this: *mut objc2::runtime::AnyObject,
    cmd: objc2::runtime::Sel,
    view: *mut objc2::runtime::AnyObject,
) {
    if !this.is_null() && CONVERT_NEXT_POPOVER_PANEL.swap(false, Ordering::SeqCst) {
        let _ = convert_ns_window_ptr_to_nonactivating_panel(this.cast());
    }
    let imp = SUPER_SET_CONTENT_VIEW.load(Ordering::Acquire);
    if !imp.is_null() {
        let orig: unsafe extern "C" fn(
            *mut objc2::runtime::AnyObject,
            objc2::runtime::Sel,
            *mut objc2::runtime::AnyObject,
        ) = std::mem::transmute(imp);
        orig(this, cmd, view);
    }
}

#[cfg(target_os = "macos")]
struct PopoverPanelHookGuard;

#[cfg(target_os = "macos")]
impl Drop for PopoverPanelHookGuard {
    fn drop(&mut self) {
        CONVERT_NEXT_POPOVER_PANEL.store(false, Ordering::SeqCst);
    }
}

/// 在 `wry` 通过 `setContentView:` 挂入 `WKWebView` 之前把 `TaoWindow` 改类为非激活 `NSPanel`，
/// 避免 WebKit 率先触发 `NSKVONotifying_TaoWindow` 导致改类被跳过、全屏空间无法浮显。
#[cfg(target_os = "macos")]
fn arm_next_popover_panel_conversion() -> PopoverPanelHookGuard {
    use objc2::ffi;
    use objc2::runtime::{AnyClass, Imp};
    use objc2::{sel, ClassType};
    use objc2_app_kit::NSWindow;

    INSTALL_PANEL_HOOK.call_once(|| {
        let Some(tao_cls) = AnyClass::get(c"TaoWindow") else {
            return;
        };
        let sel = sel!(setContentView:);
        let Some(super_method) = NSWindow::class().instance_method(sel) else {
            return;
        };
        let super_imp = super_method.implementation();
        SUPER_SET_CONTENT_VIEW.store(super_imp as *mut std::ffi::c_void, Ordering::Release);
        let hook_imp: Imp = unsafe {
            std::mem::transmute::<
                unsafe extern "C" fn(
                    *mut objc2::runtime::AnyObject,
                    objc2::runtime::Sel,
                    *mut objc2::runtime::AnyObject,
                ),
                Imp,
            >(tao_window_set_content_view_hook)
        };
        let added = unsafe {
            ffi::class_addMethod(
                tao_cls as *const AnyClass as *mut AnyClass,
                sel,
                hook_imp,
                c"v@:@".as_ptr(),
            )
        };
        if !added.as_bool() {
            let method = unsafe { ffi::class_getInstanceMethod(tao_cls, sel) };
            if !method.is_null() {
                if let Some(prev) = unsafe { ffi::method_setImplementation(method, hook_imp) } {
                    SUPER_SET_CONTENT_VIEW.store(prev as *mut std::ffi::c_void, Ordering::Release);
                }
            }
        }
    });
    CONVERT_NEXT_POPOVER_PANEL.store(true, Ordering::SeqCst);
    PopoverPanelHookGuard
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
// AppKit resizes the NSPanel directly. A hidden host may start at zero size,
// so a proportional child layout can leave the WebView at 0 × 0 forever.
fn fit_popover_webview(win: &WebviewWindow, frame: PopoverFrame) {
    if let Some(view) = win.app_handle().get_webview("popover") {
        let bounds = tauri::Rect {
            position: tauri::LogicalPosition::new(0., 0.).into(),
            size: tauri::LogicalSize::new(frame.width, frame.height).into(),
        };
        if view.set_bounds(bounds).is_err() || view.show().is_err() {
            crate::storage::log::record("warn", "popover content layout failed");
        }
    }
}

#[cfg(target_os = "macos")]
pub fn present_popover_macos(
    window: &WebviewWindow,
    frame: PopoverFrame,
    anchor: PopoverFrame,
    interactive: bool,
    seq: u64,
    is_current: std::sync::Arc<dyn Fn() -> bool + Send + Sync>,
    on_dismiss: Option<std::sync::Arc<dyn Fn() + Send + Sync>>,
) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSPopUpMenuWindowLevel, NSScreen, NSWindow};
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
        ns_win.setLevel(NSPopUpMenuWindowLevel);
        ns_win.setCollectionBehavior(popover_collection_behavior());
        ns_win.setMovable(false);
        ns_win.setOpaque(false);
        POPOVER_INTERACTIVE.store(interactive, Ordering::SeqCst);
        ns_win.setIgnoresMouseEvents(!interactive);
        ns_win.setFrame_display(rect, true);
        fit_popover_webview(&win, frame);
        if interactive {
            // 非激活 NSPanel 必须用 orderFrontRegardless 浮显到当前活动/全屏空间之上，避免激活应用导致切空间或顶栏图标被刘海挤进「≫」。
            ns_win.orderFrontRegardless();
            if let Some(cb) = on_dismiss {
                let status = super::popover_dismiss::ScreenRect {
                    x: anchor.x,
                    y: primary_h - anchor.y - anchor.height,
                    width: anchor.width,
                    height: anchor.height,
                };
                super::popover_dismiss::arm_on_main(mtm, &win, seq, status, cb);
            }
        } else {
            super::popover_dismiss::disarm_on_main(Some(seq));
            ns_win.orderFrontRegardless();
        }
        ns_win.invalidateShadow();
    });
}

#[cfg(target_os = "macos")]
pub fn deactivate_popover_macos(
    window: &WebviewWindow,
    is_current: std::sync::Arc<dyn Fn() -> bool + Send + Sync>,
) {
    use objc2_app_kit::NSWindow;

    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        if !is_current() {
            return;
        }
        POPOVER_INTERACTIVE.store(false, Ordering::SeqCst);
        if let Ok(ptr) = win.ns_window() {
            if !ptr.is_null() {
                let ns_win = unsafe { &*(ptr as *const NSWindow) };
                ns_win.setIgnoresMouseEvents(true);
            }
        }
    });
}

#[cfg(target_os = "macos")]
pub fn repin_popover_frame_macos(
    window: &WebviewWindow,
    frame: PopoverFrame,
    is_current: std::sync::Arc<dyn Fn() -> bool + Send + Sync>,
) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSScreen, NSWindow};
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
            fit_popover_webview(&win, frame);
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
        assert!(can_swizzle_to_panel("TaoWindow", "ClearpathPopoverPanel", 536, 536));
        assert!(!can_swizzle_to_panel("NSKVONotifying_TaoWindow", "ClearpathPopoverPanel", 536, 536));
        assert!(!can_swizzle_to_panel("ClearpathPopoverPanel", "ClearpathPopoverPanel", 536, 536));
        assert!(!can_swizzle_to_panel("TaoWindow", "ClearpathPopoverPanel", 536, 528));
        assert!(!can_swizzle_to_panel("TaoWindow", "ClearpathPopoverPanel", 520, 528));
        assert!(!supports_join_all_applications(2115.0));
        assert!(supports_join_all_applications(2299.0));
        assert!(supports_join_all_applications(2775.2));
        assert_eq!(should_reapply_effects_on_theme_change(), cfg!(windows));
    }
}
