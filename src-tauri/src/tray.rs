//! 托盘图标与后台运行：关闭窗口时默认隐藏到托盘（托盘菜单里可以关掉），第一次隐藏时发一条通知
//! 设置保存在 userData/app-settings.json，格式与 Electron 版相同
use crate::{api, show_window};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Theme};
use tauri_plugin_notification::NotificationExt;

static ACTIVE: AtomicBool = AtomicBool::new(false);
static TO_TRAY: AtomicBool = AtomicBool::new(true);

fn file() -> std::path::PathBuf { api::user_data().join("app-settings.json") }
fn load() -> Value { std::fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).filter(|v: &Value| v.is_object()).unwrap_or_else(|| json!({})) }
fn save(k: &str, v: impl Into<Value>) {
    let mut j = load();
    j[k] = v.into();
    let _ = std::fs::create_dir_all(api::user_data());
    let _ = std::fs::write(file(), j.to_string());
}

/// 主题名、是否深色、窗口底色（与 src/style.css 里的 --bg 相同）；auto 跟随系统，不在表里
const THEMES: &[(&str, bool, u32)] = &[
    ("light", false, 0xffffff),
    ("dark", true, 0x111113),
    ("paper", false, 0xfaf6ee),
    ("sakura", false, 0xfffafb),
    ("mint", false, 0xf8fcfa),
    ("midnight", true, 0x0e1526),
    ("dusk", true, 0x181322),
    ("mocha", true, 0x1c1714),
    ("xmas", true, 0x10201a),
];

/// 界面主题：{ theme, base }，base 是圣诞主题结束后要恢复的主题
pub fn theme() -> Value { let j = load(); json!({ "theme": j["theme"], "base": j["themeBase"] }) }
pub fn set_theme(app: &AppHandle, theme: &str, base: &str) {
    let known = |t: &str| t == "auto" || THEMES.iter().any(|x| x.0 == t);
    if !known(theme) || !known(base) || base == "xmas" { return; }
    save("theme", theme);
    save("themeBase", base);
    apply_theme(app);
}
/// 让窗口标题栏、系统控件和窗口底色与主题一致
pub fn apply_theme(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let j = load();
    let name = j["theme"].as_str().unwrap_or("auto");
    let find = |n: &str| THEMES.iter().find(|x| x.0 == n);
    let own = find(name);
    let _ = w.set_theme(own.map(|x| if x.1 { Theme::Dark } else { Theme::Light }));
    let sys = || if w.theme().map(|t| t == Theme::Dark).unwrap_or(true) { "dark" } else { "light" };
    let c = own.or_else(|| find(sys())).map_or(0x111113, |x| x.2);
    let _ = w.set_background_color(Some(Color((c >> 16) as u8, (c >> 8) as u8, c as u8, 0xff)));
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    TO_TRAY.store(load()["closeToTray"] != json!(false), SeqCst);
    let keep = CheckMenuItem::with_id(app, "keep", "关闭窗口时最小化到托盘", true, TO_TRAY.load(SeqCst), None::<&str>)?;
    let menu = Menu::with_items(app, &[
        &MenuItem::with_id(app, "show", "显示 AiTools", true, None::<&str>)?,
        &MenuItem::with_id(app, "update", "检查更新", true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?, &keep, &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "quit", "退出 AiTools", true, None::<&str>)?,
    ])?;
    let b = TrayIconBuilder::with_id("main");
    // macOS 菜单栏用单色图标，系统会按菜单栏的深浅自动变色
    #[cfg(target_os = "macos")]
    let b = b.icon_templated(tauri::image::Image::from_bytes(include_bytes!("../icons/tray-mac.png"))?);
    #[cfg(not(target_os = "macos"))]
    let b = b.icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?);
    b.tooltip("AiTools").menu(&menu)
        // Windows / Linux：单击打开窗口、右键是菜单；macOS 单击就显示菜单
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(move |app, e| match e.id().as_ref() {
            "show" => show_window(app),
            "update" => { show_window(app); api::send(app, "tray", &json!("checkUpdate")); }
            "keep" => { let v = keep.is_checked().unwrap_or(true); TO_TRAY.store(v, SeqCst); save("closeToTray", v); }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            let open = matches!(e, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) && !cfg!(target_os = "macos");
            if open || matches!(e, TrayIconEvent::DoubleClick { .. }) { show_window(t.app_handle()); }
        })
        .build(app)?;
    ACTIVE.store(true, SeqCst);
    Ok(())
}
/// 关闭窗口时是否改为隐藏到托盘（系统不支持托盘时直接退出，否则窗口无法找回）
pub fn hide_on_close() -> bool { ACTIVE.load(SeqCst) && TO_TRAY.load(SeqCst) }
pub fn hint_once(app: &AppHandle) {
    if load()["trayHintShown"] == json!(true) { return; }
    save("trayHintShown", true);
    let w = if cfg!(windows) { "任务栏右下角的通知区域（可能在 ^ 里）" } else if cfg!(target_os = "macos") { "屏幕顶部的菜单栏" } else { "系统托盘" };
    notify(app, "AiTools 仍在后台运行", &format!("可以在{w}找到 AiTools，右键图标可以退出。"));
}
pub fn notify(app: &AppHandle, title: &str, body: &str) { let _ = app.notification().builder().title(title).body(body).show(); }
/// 窗口隐藏时才用系统通知提示
pub fn notify_hidden(app: &AppHandle, title: &str, body: &str) {
    if app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true)) {
        notify(app, &title.chars().take(80).collect::<String>(), &body.chars().take(200).collect::<String>());
    }
}
