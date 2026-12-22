//! 共享打印机（\\主机\打印机）故障检测和修复，只用于 Windows
//! 检测不需要管理员；修复在用户勾选后一次执行，只弹一次 UAC；连接使用当前用户（WScript.Network）
//! 错误代码、修复项和脚本在 assets/prshare.json
use crate::hardware::{n, t};
use crate::sysfix::{arr, facts, fix_item, os_name};
use crate::util::*;
use crate::winps::{ps, ps_elevated, psq};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::LazyLock;

static DEF: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/prshare.json")).unwrap());
fn error_info(c: &str) -> Option<&'static Value> { DEF["errors"].as_array().unwrap().iter().find(|e| e["code"] == c) }
fn fix(id: &str) -> &'static Value { &DEF["fixes"][id] }
pub fn meta() -> Value { json!({ "errors": DEF["errors"].as_array().unwrap().iter().map(|e| json!({ "code": e["code"], "title": e["title"] })).collect::<Vec<_>>(), "supported": cfg!(windows) }) }

/// Win32 错误代码 → 界面上的错误代码
pub fn code_of(v: &Value) -> Option<String> {
    if v.is_null() || v == "" { return None; }
    let x = n(v) as i64 as u32;
    Some(match x { 53 | 0x8007_0035 => "0x80070035".into(), 1326 | 86 => "0x0000052e".into(), x if x >> 16 == 0x8007 => format!("0x{:08x}", x & 0xffff), x => format!("0x{x:08x}") })
}
/// 解析用户输入：\\host\share、\\host、host、host\share、//host/share、smb://host/share
pub fn parse_target(x: &str) -> Result<(String, String), String> {
    static H: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9._-]{1,253}$").unwrap());
    let x = x.trim();
    let x = if x.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("smb:")) { &x[4..] } else { x };
    let x = x.replace('/', "\\");
    if x.is_empty() { return Ok(Default::default()); }
    let x = x.trim_start_matches('\\');
    let (host, share) = x.split_once('\\').unwrap_or((x, ""));
    let (host, share) = (host.trim(), share.trim_end_matches('\\').trim());
    if !H.is_match(host) { return Err("主机名或 IP 地址不正确。请输入例如 \\\\192.168.1.5\\HP 或 192.168.1.5".into()); }
    if share.contains(['\\', '"']) { return Err("共享打印机名称不正确".into()); }
    Ok((host.into(), share.into()))
}
fn running(x: &Value) -> bool { str_of(x, "status").eq_ignore_ascii_case("running") }
fn status_text(x: &str) -> String {
    let r = x.split(',').map(|p| p.trim_start()).filter(|p| !p.is_empty()).map(|p| DEF["status"][p].as_str().unwrap_or(p)).collect::<Vec<_>>().join("、");
    if r.is_empty() { "未知".into() } else { r }
}
fn bad_status(x: &str) -> bool {
    let l = x.to_lowercase();
    ["offline", "error", "notavailable", "serverunknown", "userintervention", "paperjam", "notoner", "paperout", "dooropen"].iter().any(|k| l.contains(k))
}

pub fn analyze(f: &Value, host: &str, share: &str, code: &str) -> Value {
    let mut checks: Vec<Value> = vec![];
    let mut rec: Vec<String> = vec![];
    let mut avail: Vec<String> = vec!["spooler".into(), "clearQueue".into()];
    let put = |v: &mut Vec<String>, x: &str| if !v.iter().any(|y| y == x) { v.push(x.into()) };
    let mut add = |st: &str, title: String, detail: String, extra: Value| {
        let mut o = json!({ "status": st, "title": title, "detail": detail });
        if let Some(m) = extra.as_object() { for (k, v) in m { o[k] = v.clone(); } }
        checks.push(o);
    };
    let nil = Value::Null;
    let build = n(&f["build"]);
    let reg = |k: &str, v: f64| f["reg"][k].as_f64() == Some(v);
    let svcs = arr(&f["services"]);
    let svc = |k: &str| svcs.iter().find(|x| x["name"] == k);
    let stopped = |k: &str| svc(k).is_some_and(|x| !running(x));
    let printers = arr(&f["printers"]);
    let conns: Vec<&Value> = printers.iter().filter(|p| p["type"] == "Connection").collect();
    let here: Vec<&Value> = printers.iter().filter(|p| p["shared"] == json!(true) && p["type"] != "Connection").collect();
    let err = if code.is_empty() { None } else { error_info(code) };
    let pipe = build >= 22000.0 && !reg("namedPipe", 1.0);
    if pipe { put(&mut avail, "namedPipe"); }

    // ---- 本机服务 ----
    match svc("Spooler") {
        None => add("fail", "没有找到打印服务（Print Spooler）".into(), "系统的打印组件可能被精简或损坏。".into(), nil.clone()),
        Some(x) if !running(x) => { add("fail", "打印服务（Print Spooler）没有运行".into(), if x["start"] == "Disabled" { "打印服务被禁用了，打印机都无法使用。" } else { "打印服务停止后，所有打印机都无法使用。" }.into(), nil.clone()); put(&mut rec, "spooler"); }
        _ => add("ok", "打印服务正常运行".into(), String::new(), nil.clone()),
    }
    if stopped("LanmanWorkstation") { add("fail", "「工作站」服务没有运行".into(), "这个服务停止后无法访问其他电脑的共享。".into(), nil.clone()); put(&mut rec, "services"); put(&mut avail, "services"); }

    // ---- 打印队列 ----
    let stuck: Vec<String> = printers.iter().filter(|p| n(&p["jobs"]) > 0.0 && bad_status(str_of(p, "status"))).map(|p| t(&p["name"])).collect();
    if !stuck.is_empty() { add("warn", format!("有打印任务卡在队列中：{}", stuck.join("、")), "打印机出错时任务会一直卡在队列里，后面的任务也打印不出来。".into(), nil.clone()); put(&mut rec, "clearQueue"); }

    // ---- 已连接的共享打印机 ----
    for p in &conns {
        let bad = bad_status(str_of(p, "status"));
        add(if bad { "warn" } else { "ok" }, format!("已连接的共享打印机 {}：{}", t(&p["name"]), status_text(str_of(p, "status"))), if bad { "可以点「重新连接」删除这个连接后重新添加；如果主机关机了，请先打开主机。" } else { "" }.into(), json!({ "reconnect": p["name"] }));
    }

    // ---- 主机 ----
    let mut host_printers = Value::Null;
    let hx = &f["host"];
    let p445 = hx["ports"]["p445"] == json!(true);
    let p135 = hx["ports"]["p135"] == json!(true);
    if !host.is_empty() && hx.is_object() {
        let addrs: Vec<String> = arr(&hx["addrs"]).iter().map(t).collect();
        if addrs.is_empty() { add("fail", format!("找不到主机 {host}"), "请检查主机名是否正确，或者直接输入主机的 IP 地址（在主机上打开命令提示符运行 ipconfig 查看）。".into(), nil.clone()); }
        else if !p445 && !p135 { add("fail", format!("无法连接到主机 {host}{}", if addrs[0] != host { format!("（{}）", addrs[0]) } else { String::new() }), "主机可能没有开机、和这台电脑不在同一个网络，或者主机的防火墙拦截了「文件和打印机共享」。请在主机上运行 AiTools 的「共享打印机修复」，修复防火墙和网络类型。".into(), nil.clone()); }
        else {
            if !p445 { add("fail", "主机的文件共享端口（445）无法连接".into(), "共享打印机需要通过 445 端口连接。请在主机上打开「文件和打印机共享」，并在防火墙中放行（可以在主机上运行 AiTools 修复）。".into(), nil.clone()); }
            else if !p135 {
                add("warn", "主机的 RPC 端口（135）无法连接".into(), "Windows 11 22H2 以后默认通过 135 端口连接共享打印机，端口不通时会报 0x00000709 或 0x0000011b。改用命名管道连接（445 端口）可以解决。".into(), nil.clone());
                if pipe { put(&mut rec, "namedPipe"); }
            }
            if p445 && hx["netViewExit"].as_f64() == Some(0.0) { add("ok", format!("可以访问主机 {host} 的共享"), String::new(), nil.clone()); }
            else if p445 && !hx["netViewError"].is_null() {
                let open = json!({ "openHost": true });
                match n(&hx["netViewError"]) as i64 as u32 {
                    5 => add("fail", "主机拒绝访问（错误 5）".into(), "需要用主机上的账户登录：点「打开主机」，在弹出的窗口中输入主机的用户名和密码，并勾选「记住我的凭据」，然后再检测一次。".into(), open),
                    1326 | 86 => add("fail", "用户名或密码不正确".into(), "点「打开主机」，用主机上的账户和密码重新登录，并勾选「记住我的凭据」。".into(), open),
                    e @ (1272 | 3227320323 | 2148073478) => {
                        add("fail", if e == 1272 { "这台电脑阻止了来宾访问（错误 1272）" } else { "主机不支持 SMB 签名，连接被拒绝" }.into(), "主机的共享不需要密码（来宾访问），但这台电脑的安全策略阻止了这种访问。可以「允许以来宾方式访问共享」，或者在主机上设置账户和密码后用密码登录。".into(), open);
                        put(&mut rec, "guest"); put(&mut avail, "guest");
                    }
                    53 => add("fail", "找不到主机的共享（错误 53）".into(), "主机可能没有开启「文件和打印机共享」，或者「服务器」服务没有运行。".into(), nil.clone()),
                    67 => add("fail", "找不到主机上的共享名（错误 67）".into(), String::new(), nil.clone()),
                    1219 => add("warn", "已经用另一个账户连接了这台主机（错误 1219）".into(), "在命令提示符中运行 net use * /delete 断开原来的连接后再试。".into(), nil.clone()),
                    e => add("warn", format!("访问主机的共享失败（错误 {e}）"), String::new(), nil.clone()),
                }
            }
            if hx["rpcOk"] == json!(true) {
                let hp = arr(&hx["printers"]);
                if hp.is_empty() { add("warn", format!("主机 {host} 上没有共享的打印机"), "在主机上打开「设置 → 打印机和扫描仪 → 打印机属性 → 共享」，勾选「共享这台打印机」。".into(), nil.clone()); }
                else {
                    add("ok", format!("主机上有 {} 台共享打印机", hp.len()), String::new(), nil.clone());
                    let sl = share.to_lowercase();
                    if !share.is_empty() && !hp.iter().any(|p| [&p["shareName"], &p["name"]].iter().any(|x| t(x).to_lowercase() == sl)) {
                        add("warn", format!("主机上没有名为「{share}」的共享打印机"), format!("主机共享的打印机：{}", hp.iter().map(shown).collect::<Vec<_>>().join("、")), nil.clone());
                    }
                }
                host_printers = json!(hp);
            } else if hx["rpcOk"] == json!(false) {
                let c = code_of(&hx["rpcCode"]);
                let info = c.as_deref().and_then(error_info);
                add("warn", format!("无法读取主机上的打印机{}", c.map(|c| format!("（{c}）")).unwrap_or_default()), info.map(|i| t(&i["why"])).unwrap_or_else(|| t(&hx["rpcError"])), nil.clone());
                if let Some(i) = info { for x in strings(&i["fixes"]) { put(&mut rec, &x); put(&mut avail, &x); } }
                if n(&hx["rpcCode"]) == 1722.0 && pipe { put(&mut rec, "namedPipe"); }
            }
        }
    }
    // ---- 遇到的错误代码 ----
    if let Some(e) = err {
        add("info", format!("错误 {} 的常见原因", t(&e["title"])), t(&e["why"]), json!({ "openHost": e["openHost"] == json!(true) && !host.is_empty() }));
        for x in strings(&e["fixes"]) { put(&mut avail, &x); put(&mut rec, &x); }
    }
    // ---- 系统设置 ----
    if !reg("restrictDriver", 0.0) { put(&mut avail, "pointAndPrint"); }
    if !reg("guest", 1.0) || reg("guestPolicy", 0.0) || reg("signing", 1.0) { put(&mut avail, "guest"); }
    if !reg("legacyDefault", 1.0) { put(&mut avail, "defaultPrinter"); }
    if code == "0x80070035" && !host.is_empty() && p445 { put(&mut rec, "guest"); put(&mut avail, "guest"); }

    // ---- 这台电脑共享的打印机（本机是主机） ----
    if !here.is_empty() {
        add("info", format!("这台电脑共享了打印机：{}", here.iter().map(|p| shown(p)).collect::<Vec<_>>().join("、")), "下面同时检查了其他电脑连接这台电脑时需要的设置。".into(), nil.clone());
        put(&mut avail, "services");
        if stopped("LanmanServer") { add("fail", "「服务器」服务没有运行".into(), "这个服务停止后，其他电脑无法连接这台电脑共享的打印机。".into(), nil.clone()); put(&mut rec, "services"); }
        if stopped("FDResPub") { add("warn", "「功能发现资源发布」服务没有运行".into(), "其他电脑在「网络」中看不到这台电脑（直接输入地址仍可以连接）。".into(), nil.clone()); put(&mut rec, "services"); }
        if n(&f["firewall"]["total"]) > 0.0 && n(&f["firewall"]["enabled"]) == 0.0 { add("fail", "防火墙没有放行「文件和打印机共享」".into(), "其他电脑连接这台电脑的共享打印机时会被拦截。".into(), nil.clone()); put(&mut rec, "firewall"); put(&mut avail, "firewall"); }
        let nets: Vec<String> = arr(&f["networks"]).iter().filter(|x| t(&x["category"]).to_lowercase().contains("public")).map(|x| Some(t(&x["name"])).filter(|y| !y.is_empty()).unwrap_or_else(|| t(&x["alias"]))).collect();
        if !nets.is_empty() { add("warn", format!("当前网络「{}」是公用网络", nets.join("、")), "公用网络下其他电脑可能无法连接这台电脑的共享。".into(), nil.clone()); put(&mut rec, "privateNetwork"); put(&mut avail, "privateNetwork"); }
        if !reg("privacy", 0.0) {
            put(&mut avail, "rpcPrivacy");
            if err.is_some_and(|e| strings(&e["hostFixes"]).iter().any(|x| x == "rpcPrivacy")) { put(&mut rec, "rpcPrivacy"); }
        }
    }
    // 已经设置好的项目不再推荐
    for (id, done) in [("namedPipe", reg("namedPipe", 1.0)), ("pointAndPrint", reg("restrictDriver", 0.0)), ("defaultPrinter", reg("legacyDefault", 1.0))] { if done { rec.retain(|x| x != id); avail.retain(|x| x != id); } }
    if build > 0.0 && build < 22000.0 { rec.retain(|x| x != "namedPipe"); }
    for x in &rec { put(&mut avail, x); }

    let problems = checks.iter().filter(|c| c["status"] == "fail" || c["status"] == "warn").count();
    let mut fixes: Vec<Value> = avail.iter().filter(|x| fix(x).is_object()).map(|x| fix_item(x, fix(x), rec.contains(x))).collect();
    fixes.sort_by_key(|x| (x["recommended"] != json!(true), !t(&x["risk"]).is_empty()));
    let os = [os_name(f), t(&f["displayVersion"]), if build > 0.0 { format!("内部版本 {build}") } else { String::new() }].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
    let connections: Vec<Value> = conns.iter().map(|p| json!({ "name": p["name"], "status": status_text(str_of(p, "status")), "bad": bad_status(str_of(p, "status")) })).collect();
    json!({ "os": os, "checks": checks, "fixes": fixes, "problems": problems, "hostPrinters": host_printers, "host": host, "share": share, "connections": connections })
}
fn shown(p: &Value) -> String { Some(t(&p["shareName"])).filter(|x| !x.is_empty()).unwrap_or_else(|| t(&p["name"])) }

pub fn diagnose(o: &Value) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let (host, share) = match parse_target(str_of(o, "target")) { Ok(x) => x, Err(e) => return json!({ "error": e }) };
    let f = facts(ps(&t(&DEF["collect"]).replace("__HOST__", &psq(&host)), 120_000), "读取系统信息失败");
    if !f["error"].is_null() { return json!({ "error": f["error"] }); }
    analyze(&f, &host, &share, str_of(o, "code"))
}

pub fn repair_script(ids: &[String]) -> String {
    let list: Vec<String> = strings(&DEF["order"]).into_iter().filter(|x| ids.contains(x)).collect();
    let restart = list.iter().any(|x| fix(x)["restart"] == json!(true)) && !list.iter().any(|x| x == "spooler" || x == "clearQueue");
    let body = list.iter().map(|id| format!("try {{\n{}\n$done += '{id}' }} catch {{ $failed['{id}'] = $_.Exception.Message }}", t(&DEF["snippets"][id.as_str()]))).collect::<Vec<_>>().join("\n");
    format!("{}{body}{}\n@{{ done = @($done); failed = $failed }}", t(&DEF["head"]), if restart { "\ntry { Restart-Service -Name Spooler -Force -ErrorAction Stop } catch { $failed['restart'] = $_.Exception.Message }" } else { "" })
}
/// 返回 { done: [id], failed: { id: 消息 } } 或 { canceled } / { error }
pub fn repair(ids: &[String]) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let ids: Vec<String> = ids.iter().filter(|x| fix(x).is_object()).cloned().collect();
    let (mut done, mut failed) = (vec![], Map::new());
    if ids.iter().any(|x| x == "defaultPrinter") {
        let r = ps(str_of(&DEF, "defaultPrinter"), 30_000);
        let l = r.stdout.trim();
        if l == "ok" { done.push(json!("defaultPrinter")); } else {
            let m = [l.trim_start_matches("error:"), r.stderr.trim(), "设置失败"].into_iter().find(|x| !x.is_empty()).unwrap().to_string();
            failed.insert("defaultPrinter".into(), json!(m));
        }
    }
    let admin: Vec<String> = ids.into_iter().filter(|x| fix(x)["admin"] == json!(true)).collect();
    if !admin.is_empty() {
        let r = ps_elevated(&repair_script(&admin), 300_000);
        if r["canceled"] == json!(true) { return if done.is_empty() { json!({ "canceled": true }) } else { json!({ "done": done, "failed": failed, "canceled": true }) }; }
        if !r["error"].is_null() { return json!({ "error": r["error"], "done": done, "failed": failed }); }
        done.extend(arr(&r["done"]));
        if let Some(m) = r["failed"].as_object() { failed.extend(m.clone()); }
    }
    json!({ "done": done, "failed": failed })
}

// ---- 连接 ----
/// 用当前用户添加共享打印机连接；失败时返回 { error, code }
pub fn connect(target: &str) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    match parse_target(target) {
        Err(e) => json!({ "error": e }),
        Ok((_, sh)) if sh.is_empty() => json!({ "error": "请输入完整的共享打印机地址，例如 \\\\192.168.1.5\\HP" }),
        Ok((h, sh)) => run_connect(&format!("\\\\{h}\\{sh}"), ""),
    }
}
/// 删除已有的连接后重新添加
pub fn reconnect(name: &str) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    if !name.starts_with("\\\\") { return json!({ "error": "这不是共享打印机连接" }); }
    match parse_target(name) {
        Err(e) => json!({ "error": e }),
        Ok((h, sh)) if h.is_empty() || sh.is_empty() => json!({ "error": "这不是共享打印机连接" }),
        Ok((h, sh)) => run_connect(&format!("\\\\{h}\\{sh}"), name),
    }
}
fn run_connect(path: &str, old: &str) -> Value {
    let r = ps(&t(&DEF["connect"]).replace("__PATH__", &psq(path)).replace("__OLD__", &psq(old)), 300_000);
    let Some(v) = r.last_json() else { let e = r.stderr.trim(); return json!({ "error": if e.is_empty() { "连接失败" } else { e } }) };
    if v["ok"] == json!(true) { return json!({ "ok": true, "name": path }); }
    let code = code_of(&v["code"]);
    let info = code.as_deref().and_then(error_info);
    let m = t(&v["message"]);
    json!({ "error": if m.trim().is_empty() { "连接失败" } else { m.trim() }, "code": code, "why": info.map(|i| t(&i["why"])).unwrap_or_default(), "fixes": info.map(|i| i["fixes"].clone()).unwrap_or(json!([])) })
}
/// 在资源管理器中打开 \\host，让用户输入主机的账户和密码
pub fn open_host(target: &str) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    match parse_target(target) {
        Err(e) => json!({ "error": e }),
        Ok((h, _)) if h.is_empty() => json!({ "error": "请先输入主机地址" }),
        Ok((h, _)) => { let _ = std::process::Command::new("explorer.exe").arg(format!("\\\\{h}")).spawn(); json!({ "ok": true }) }
    }
}
