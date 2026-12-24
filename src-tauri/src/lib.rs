pub mod api;
pub mod appcategory;
#[cfg(target_os = "macos")]
pub mod apps_mac;
pub mod apps_linux;
pub mod apps_win;
pub mod leftovers_win;
#[cfg(target_os = "macos")]
pub use apps_mac as apps;
#[cfg(windows)]
pub use apps_win as apps;
#[cfg(target_os = "linux")]
pub use apps_linux as apps;
pub mod bsod;
pub mod diskhealth;
pub mod portscan;
pub mod printer_share;
pub mod printers;
pub mod quick;
pub mod sysfix;
pub mod hardware;
pub mod icons;
pub mod junk;
pub mod junk_rules;
pub mod memory;
pub mod tray;
pub mod updater;
pub mod util;
#[cfg(windows)]
pub mod winicon;
pub mod winps;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn create_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let b = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("AiTools").inner_size(1180.0, 780.0).min_inner_size(960.0, 600.0).center()
        .initialization_script(format!("window.__aitoolsTheme={};{}", tray::theme(), include_str!("shim.js")));
    // macOS 保留红绿灯按钮，标题栏透明
    #[cfg(target_os = "macos")]
    let b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    // 仅开发版：页面加载后运行 AITOOLS_TEST_JS 指定的测试脚本
    #[cfg(debug_assertions)]
    let b = match std::env::var("AITOOLS_TEST_JS").ok().and_then(|p| std::fs::read_to_string(p).ok()) {
        Some(js) => b.initialization_script(format!("addEventListener('load',()=>setTimeout(async()=>{{const out=(d)=>window.__TAURI_INTERNALS__.invoke('api',{{channel:'dbg',args:d}});try{{{js}}}catch(e){{out('ERR '+(e.stack||e))}}}},500))")),
        None => b,
    };
    let _w = b.build()?;
    #[cfg(windows)]
    if let Ok(h) = _w.hwnd() { winicon::set_taskbar_icon(h.0); }
    tray::apply_theme(app);
    Ok(())
}
pub fn show_window(app: &tauri::AppHandle) {
    match app.get_webview_window("main") {
        Some(w) => { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
        None => { let _ = create_window(app); }
    }
}

/// Windows：界面依赖系统的 WebView2（Windows 11 和更新过的 Windows 10 自带）。没有时询问后从微软下载安装
#[cfg(windows)]
fn ensure_webview() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    if tauri::webview_version().is_ok() { return true; }
    let ask = |text: &str, flags| {
        let w = |x: &str| x.encode_utf16().chain([0]).collect::<Vec<u16>>();
        unsafe { MessageBoxW(std::ptr::null_mut(), w(text).as_ptr(), w("AiTools").as_ptr(), flags) }
    };
    if ask("AiTools 需要微软的 WebView2 组件才能显示界面，这台电脑还没有安装。\n\n现在从微软官网下载并安装吗？（约需 1～3 分钟，完成后自动打开 AiTools）", MB_YESNO | MB_ICONQUESTION) != IDYES { return false; }
    // 只运行带有微软有效签名的安装程序
    let r = winps::ps("$f = Join-Path $env:TEMP 'MicrosoftEdgeWebview2Setup.exe'\n[Net.ServicePointManager]::SecurityProtocol = 'Tls12'\nInvoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $f -ErrorAction Stop\n$s = Get-AuthenticodeSignature -LiteralPath $f\nif ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw '安装程序的签名无效' }\n$p = Start-Process -FilePath $f -ArgumentList '/silent','/install' -PassThru -Wait\nRemove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue\nexit $p.ExitCode", 900_000);
    if tauri::webview_version().is_ok() { return true; }
    ask(&format!("WebView2 没有安装成功{}\n\n可以打开 https://developer.microsoft.com/microsoft-edge/webview2 手动下载安装，然后重新打开 AiTools。", if r.first_err().is_empty() { "。".into() } else { format!("：{}", r.first_err()) }), MB_OK | MB_ICONWARNING);
    false
}

pub fn run() {
    #[cfg(unix)]
    quick::boot();
    #[cfg(windows)]
    if !ensure_webview() { return; }
    tauri::Builder::default()
        // 只允许运行一个 AiTools：再次打开时把已有窗口调到最前面
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![api::api])
        .setup(|app| { create_window(app.handle())?; let _ = tray::setup(app.handle());
            #[cfg(windows)]
            winicon::refresh_if_changed();
            Ok(())
        })
        .on_window_event(|w, e| if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            // 关闭窗口时隐藏到托盘，应用在后台继续运行（托盘菜单里可以关掉）
            if tray::hide_on_close() { api.prevent_close(); let _ = w.hide(); tray::hint_once(w.app_handle()); }
        })
        .build(tauri::generate_context!())
        .expect("启动失败")
        .run(|_app, _e| {
            // macOS：点程序坞图标时显示隐藏的窗口
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _e { show_window(_app); }
        });
}
