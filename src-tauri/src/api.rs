//! 界面调用的全部功能（界面通过 shim.js 里的 window.api 调用）
use crate::{appcategory, apps, bsod, leftovers_win, printer_share, printers, sysfix, diskhealth, hardware, junk, memory, portscan, updater, util::*};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

type R = Result<Value, String>;

#[derive(Default)]
struct State {
    apps: Vec<Value>,                              // 最近一次扫描的应用列表（卸载时以此为准，不信任界面传来的数据）
    junk: HashSet<String>,                         // 最近一次扫描出的可清理路径
    leftover_paths: HashMap<String, HashSet<String>>, // 应用 id → 残留路径
    hardware: Value,
    profiles: HashMap<String, Value>,              // Windows：应用 id → 卸载前的安装目录和 exe 名称
    leftover_items: HashMap<String, Value>,        // 残留项 id → 残留项（清理时只接受这里面的 id）
}
static ST: LazyLock<Mutex<State>> = LazyLock::new(Default::default);
fn st() -> MutexGuard<'static, State> { ST.lock().unwrap_or_else(|e| e.into_inner()) }

/// 数据目录与 Electron 版相同（升级后设置保留）：macOS ~/Library/Application Support/AiTools、Windows %APPDATA%\AiTools、Linux ~/.config/AiTools
pub fn user_data() -> PathBuf { dirs::config_dir().unwrap_or_else(home).join("AiTools") }

pub fn window(app: &AppHandle) -> Option<WebviewWindow> { app.get_webview_window("main") }
pub fn send(app: &AppHandle, ch: &str, data: &Value) {
    if let Some(w) = window(app) { let _ = w.eval(format!("window.__aitoolsEmit&&window.__aitoolsEmit({},{})", json!(ch), data)); }
}
fn progress(app: &AppHandle, scope: &'static str) -> impl Fn(Value) + Send + Sync {
    let app = app.clone();
    move |mut v| { v["scope"] = json!(scope); send(&app, "progress", &v); }
}
fn platform() -> &'static str { if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" } }

#[tauri::command]
pub async fn api(app: AppHandle, channel: String, args: Value) -> R {
    tauri::async_runtime::spawn_blocking(move || dispatch(&app, &channel, args)).await.map_err(|e| e.to_string())?
}

fn remember_junk(res: Value) -> R {
    let mut g = st();
    for r in res.as_array().into_iter().flatten() { for i in r["items"].as_array().into_iter().flatten() { g.junk.insert(str_of(i, "path").into()); } }
    drop(g);
    Ok(res)
}
fn find_app(id: &str) -> Option<Value> { st().apps.iter().find(|a| str_of(a, "id") == id).cloned() }

fn dispatch(app: &AppHandle, ch: &str, a: Value) -> R {
    Ok(match ch {
        "env" => json!({ "platform": platform(), "version": updater::version(), "categories": appcategory::categories() }),
        #[cfg(debug_assertions)]
        "dbg" => { println!("DBG {a}"); Value::Null } // 仅开发版：界面测试脚本输出结果
        "win:drag" => { if let Some(w) = window(app) { let _ = w.start_dragging(); } Value::Null }
        "win:toggleMaximize" => { if let Some(w) = window(app) { let _ = if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() }; } Value::Null }

        // ---- AI 垃圾 ----
        "junk:scan" => return remember_junk(junk::scan_junk(a["keepDays"].as_f64().unwrap_or(7.0), &progress(app, "junk"))),
        "junk:pickProject" => {
            let mut d = app.dialog().file().set_title("选择要扫描的项目目录");
            if let Some(w) = window(app) { d = d.set_parent(&w); }
            json!(d.blocking_pick_folder().map(|p| p.to_string()))
        }
        "junk:scanProject" => return remember_junk(junk::scan_projects(a.as_str().unwrap_or(""), &progress(app, "junk"))),
        "junk:delete" => {
            let paths: Vec<String> = { let g = st(); strings(&a["paths"]).into_iter().filter(|p| g.junk.contains(p)).collect() }; // 只允许删除扫描结果中的路径
            let r = junk::delete_paths(&paths, a["permanent"] == json!(true), &progress(app, "junk-del"));
            let mut g = st();
            for p in strings(&r["ok"]) { g.junk.remove(&p); }
            r
        }

        // ---- 软件管理 ----
        "apps:scan" => {
            let mut l = apps::scan_apps(&progress(app, "apps"));
            for x in &mut l { x["category"] = json!(appcategory::categorize(x)); }
            st().apps = l.clone();
            Value::Array(l)
        }
        "apps:sizes" => {
            let list = st().apps.clone();
            let r = apps::app_sizes(&strings(&a), &list);
            for x in &mut st().apps { if let Some(n) = r.get(str_of(x, "id")).filter(|n| !n.is_null()) { x["size"] = n.clone(); } }
            r
        }
        "apps:icon" => match find_app(a.as_str().unwrap_or("")) {
            Some(x) => json!(crate::icons::app_icon(app, &x)),
            None => Value::Null,
        },
        "apps:leftovers" => {
            let id = a.as_str().unwrap_or("");
            let Some(x) = find_app(id) else { return Ok(json!([])) };
            let r = apps::find_leftovers(&x);
            st().leftover_paths.insert(id.into(), r.iter().map(|i| str_of(i, "path").to_string()).collect());
            Value::Array(r)
        }
        "apps:uninstall" => {
            let id = str_of(&a, "id");
            let Some(x) = find_app(id) else { return Ok(json!({ "ok": false, "error": "未找到该应用，请重新扫描" })) };
            if x["uninstallable"] != json!(true) { return Ok(json!({ "ok": false, "error": Some(str_of(&x, "blockReason")).filter(|s| !s.is_empty()).unwrap_or("该软件不可卸载") })); }
            let known = st().leftover_paths.get(id).cloned().unwrap_or_default();
            let lo: Vec<String> = strings(&a["leftovers"]).into_iter().filter(|p| known.contains(p) && junk::is_safe_to_delete(p)).collect();
            // 卸载前记下安装目录和其中的 exe（卸载后通常就没有了），用于之后查找残留
            if cfg!(windows) { let p = leftovers_win::profile(&x); st().profiles.insert(id.into(), p); }
            apps::uninstall(&x, &lo, a["silent"] != json!(false)).unwrap_or_else(|e| json!({ "ok": false, "error": e }))
        }
        "apps:leftoverScan" => {
            let mut out = json!({});
            let removed: HashSet<String> = strings(&a).into_iter().collect();
            for id in strings(&a) {
                let Some(x) = find_app(&id) else { out[&id] = json!([]); continue };
                send(app, "progress", &json!({ "scope": "leftovers", "name": x["name"] }));
                let items = if cfg!(windows) {
                    let (p, all) = { let g = st(); (g.profiles.get(&id).cloned().unwrap_or(json!({})), g.apps.clone()) };
                    leftovers_win::scan(&x, &p, &all, &removed)
                } else { leftover_scan(&id, &x) };
                let mut g = st();
                for it in &items { let mut v = it.clone(); v["appId"] = json!(id); g.leftover_items.insert(str_of(it, "id").into(), v); }
                out[&id] = json!(items);
            }
            out
        }
        "apps:leftoverClean" => {
            let items: Vec<Value> = { let g = st(); strings(&a).iter().filter_map(|i| g.leftover_items.get(i).cloned()).collect() };
            if cfg!(windows) && !items.is_empty() { leftovers_win::clean(&items, &s(&user_data().join("registry-backup").join(chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()))) } else { leftover_clean(&items) }
        }
        "apps:openBackup" => {
            let root = user_data().join("registry-backup");
            let p = Path::new(a.as_str().unwrap_or(""));
            if p.starts_with(&root) && !p.components().any(|c| c == std::path::Component::ParentDir) { let _ = app.opener().open_path(s(p), None::<&str>); }
            Value::Null
        }
        "reveal" => { let _ = app.opener().reveal_item_in_dir(a.as_str().unwrap_or("")); Value::Null }

        // ---- 内存清理 ----
        "mem:stats" => memory::stats(),
        "mem:procs" => memory::list_processes(),
        "mem:kill" => memory::kill_groups(&strings(&a)),
        "mem:release" => memory::release(),
        "mem:icon" => { let p = a.as_str().unwrap_or(""); if memory::icon_allowed(p) { json!(crate::icons::file_icon(app, p)) } else { Value::Null } } // 只给最近一次进程列表里的路径取图标

        // ---- 硬件信息 / 硬盘健康 ----
        "hw:scan" => { let r = hardware::collect(&progress(app, "hw"), &displays(app)); st().hardware = r.clone(); r }
        "hw:copy" => { let h = st().hardware.clone(); if !h.is_null() { copy(app, hardware::to_text(&h)); } json!(!h.is_null()) }
        "disk:check" => diskhealth::check(),
        "disk:deep" => diskhealth::deep_check(),
        "disk:copy" => json!(copy(app, diskhealth::to_text(&a))),

        // ---- 打印机 / 共享打印机 ----
        "pr:ifaces" => json!(printers::interfaces()),
        "pr:range" => printers::parse_range(str_of(&a, "ip"), str_of(&a, "mask")),
        "pr:scan" => printers::scan(&a, &progress(app, "printer")),
        "pr:cancelScan" => { printers::cancel_scan(); Value::Null }
        "pr:add" => printers::add(str_of(&a, "id"), str_of(&a, "driver"), str_of(&a, "name")),
        "pr:findDrivers" => printers::find_drivers(a.as_str().unwrap_or("")),
        "pr:driverChoices" => printers::choices(a.as_str().unwrap_or("")),
        "pr:driverIds" => json!(printers::drivers().into_iter().map(|d| d.id).collect::<Vec<_>>()),
        "pr:download" => printers::download(a.as_str().unwrap_or(""), &progress(app, "driver")),
        "pr:cancelDownload" => { printers::cancel_download(); Value::Null }
        "pr:install" => printers::wait_install(str_of(&a, "id"), &strings(&a["before"]), &progress(app, "driverWait")),
        "pr:installControl" => json!(printers::install_control(a.as_str().unwrap_or(""))),
        "pr:driverAfter" => printers::driver_after(str_of(&a, "id"), &strings(&a["before"]), &strings(&a["infNames"]), None),
        "pr:openPage" => { let u = a.as_str().unwrap_or(""); if u.starts_with("https://www.drvsky.com/") { let _ = app.opener().open_url(u, None::<&str>); } Value::Null }
        "prs:meta" => printer_share::meta(),
        "prs:diagnose" => printer_share::diagnose(&a),
        "prs:repair" => printer_share::repair(&strings(&a)),
        "prs:connect" => printer_share::connect(a.as_str().unwrap_or("")),
        "prs:reconnect" => printer_share::reconnect(a.as_str().unwrap_or("")),
        "prs:openHost" => printer_share::open_host(a.as_str().unwrap_or("")),

        // ---- 网络增强 ----
        "net:scan" => portscan::scan(&a, &progress(app, "port")),
        "net:cancel" => { portscan::cancel(); Value::Null }
        "net:open" => { let u = a.as_str().unwrap_or(""); if portscan::url_allowed(u) { let _ = app.opener().open_url(u, None::<&str>); } Value::Null }
        "net:copy" => json!(copy(app, a.as_str().unwrap_or("").into())),

        // ---- 系统修复 / 蓝屏诊断 ----
        "fix:meta" => sysfix::meta(),
        "fix:diagnose" => sysfix::diagnose(&a),
        "fix:repair" => sysfix::repair(&strings(&a), &progress(app, "sysfix")),
        "bsod:diagnose" => bsod::diagnose(),
        "bsod:deep" => bsod::deep_analyze(),
        "bsod:export" => {
            let desk = dirs::desktop_dir().unwrap_or_else(home);
            let r = bsod::export(&crate::util::s(&desk), &if a.is_object() { bsod::report_text(&a) } else { String::new() });
            if r["ok"] == json!(true) { let _ = app.opener().open_path(str_of(&r, "dir"), None::<&str>); }
            r
        }
        "bsod:getWinDbg" => { let _ = app.opener().open_url("ms-windows-store://pdp/?productid=9PGJGD53TN86", None::<&str>); Value::Null }

        // ---- 应用内更新 ----
        "update:check" => updater::check(),
        "update:download" => updater::download(&progress(app, "update")),
        "update:cancel" => { updater::cancel(); Value::Null }
        "update:install" => {
            let on = progress(app, "update");
            let r = updater::install(&|mut v| { v["phase"] = json!("install"); on(v) });
            if r["ok"] == json!(true) { let a = app.clone(); std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(800)); a.exit(0); }); }
            r
        }
        "update:result" => updater::take_result(),
        "update:open" => { let u = a.as_str().unwrap_or(""); if updater::url_allowed(u) { let _ = app.opener().open_url(u, None::<&str>); } Value::Null }
        "update:getSource" => updater::get_source(),
        "update:setSource" => updater::set_source(&a),
        "ui:theme" => { crate::tray::set_theme(app, str_of(&a, "theme"), str_of(&a, "base")); Value::Null }
        "tray:notify" => { crate::tray::notify_hidden(app, str_of(&a, "title"), str_of(&a, "body")); Value::Null }
        _ => return Err(format!("未知的功能：{ch}")),
    })
}

fn copy(app: &AppHandle, text: String) -> bool { use tauri_plugin_clipboard_manager::ClipboardExt; app.clipboard().write_text(text).is_ok() }
/// 显示器列表，格式同 Electron 的 screen.getAllDisplays()（逻辑尺寸 + 缩放比例）
fn displays(app: &AppHandle) -> Vec<Value> {
    app.available_monitors().unwrap_or_default().iter().map(|m| {
        let (f, z) = (m.scale_factor(), m.size());
        let name = m.name().cloned().unwrap_or_default();
        let inner = ["eDP", "LVDS", "DSI"].iter().any(|x| name.starts_with(x));
        json!({ "size": { "width": z.width as f64 / f, "height": z.height as f64 / f }, "scaleFactor": f, "label": name.trim_start_matches("\\\\.\\"), "internal": inner })
    }).collect()
}
fn leftover_scan(id: &str, x: &Value) -> Vec<Value> {
    apps::find_leftovers(x).into_iter().filter(|r| junk::is_safe_to_delete(str_of(r, "path"))).enumerate().map(|(i, r)| {
        let p = str_of(&r, "path");
        let auto = p.contains("LaunchAgents") || p.contains("autostart");
        let pref = p.contains("/Preferences/");
        json!({ "id": format!("{id}#{i}"), "type": if p.contains("/autostart/") || p.ends_with(".desktop") { "shortcut" } else if pref { "pref" } else { "file" },
            "path": p, "label": p, "size": r["size"], "conf": "high", "checked": true, "admin": false,
            "why": if auto { "开机启动项" } else if pref { "偏好设置" } else { "软件数据" } })
    }).collect()
}
fn leftover_clean(items: &[Value]) -> Value {
    let (mut done, mut failed) = (vec![], vec![]);
    for it in items {
        let p = str_of(it, "path");
        let r = if !junk::is_safe_to_delete(p) { Err("受保护的位置，已拒绝删除".to_string()) } else if Path::new(p).exists() { trash_path(p) } else { Ok(()) };
        match r { Ok(()) => done.push(it["id"].clone()), Err(e) => failed.push(json!({ "id": it["id"], "error": e })) }
    }
    json!({ "done": done, "failed": failed })
}
