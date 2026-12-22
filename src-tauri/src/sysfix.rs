//! 系统修复（Windows）：检查常见的系统问题并修复
//! 检测不需要管理员；修复在用户勾选后执行，需要管理员的部分一次 UAC 完成，需要以当前用户执行的在普通权限下执行
//! 文字、脚本和修复项的定义在 assets/sysfix.json
use crate::hardware::{fixed, n, t};
use crate::util::*;
use crate::winps::{ps, ps_elevated, PsOut};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub static DEF: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/sysfix.json")).unwrap());
const STORE_HOSTS: [&str; 2] = ["https://storeedgefd.dsx.mp.microsoft.com/", "https://displaycatalog.mp.microsoft.com/"];
pub fn fixes() -> &'static Map<String, Value> { DEF["fixes"].as_object().unwrap() }
fn flag(id: &str, k: &str) -> bool { DEF["fixes"][id][k] == json!(true) }

pub fn meta() -> Value {
    json!({ "issues": DEF["issues"].as_array().unwrap().iter().map(|i| json!({ "id": i["id"], "title": i["title"] })).collect::<Vec<_>>(), "supported": cfg!(windows) })
}
pub fn arr(v: &Value) -> Vec<Value> { match v { Value::Array(a) => a.clone(), Value::Null => vec![], v => vec![v.clone()] } }
/// 收集脚本的输出 → JSON，失败时返回 { error }
pub fn facts(r: PsOut, fail: &str) -> Value {
    serde_json::from_str(r.stdout.trim()).unwrap_or_else(|_| {
        let e: String = if r.stderr.is_empty() { &r.stdout } else { &r.stderr }.trim().chars().take(500).collect();
        json!({ "error": if e.is_empty() { fail.to_string() } else { e } })
    })
}
pub fn os_name(f: &Value) -> String { let x = t(&f["osName"]); if n(&f["build"]) >= 22000.0 { x.replacen("Windows 10", "Windows 11", 1) } else { x } }

/// 能否连接应用商店服务器，并用服务器时间检查本机时钟（使用系统代理设置）
pub fn net_check() -> Value {
    let Ok(c) = reqwest::blocking::Client::builder().timeout(Duration::from_secs(8)).redirect(reqwest::redirect::Policy::none()).build() else { return json!({}) };
    let now = || SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let one = |url: &str| {
        let t0 = now();
        match c.head(url).send() {
            Ok(r) => {
                let t1 = now();
                let date = r.headers().get("date").and_then(|d| d.to_str().ok()).and_then(|d| chrono::DateTime::parse_from_rfc2822(d).ok());
                // 正数：本机时间快了（秒）。Date 头只精确到秒，取请求的中间时刻比较
                json!({ "url": url, "ok": true, "skew": date.map(|d| (((t0 + t1) / 2.0 - d.timestamp_millis() as f64) / 1000.0).round() as i64) })
            }
            Err(e) => json!({ "url": url, "ok": false, "error": e.to_string() }),
        }
    };
    let list: Vec<Value> = std::thread::scope(|s| {
        let hs: Vec<_> = [STORE_HOSTS[0], STORE_HOSTS[1], "https://www.microsoft.com/"].into_iter().map(|u| { let one = &one; s.spawn(move || one(u)) }).collect();
        hs.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    if list.len() < 3 { return json!({}); }
    json!({ "store": list[..2], "web": list[2], "skew": list.iter().map(|x| x["skew"].clone()).find(|x| !x.is_null()) })
}

fn gb(x: f64) -> String { fixed(x / 1073741824.0, 1) + " GB" }
fn loopback_proxy(p: &Value) -> bool {
    static R: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(^|[=;\s])(127\.[0-9]+\.[0-9]+\.[0-9]+|localhost|\[?::1\]?)(:|;|$)").unwrap());
    n(&p["enable"]) == 1.0 && R.is_match(&t(&p["server"]))
}
/// 有序、不重复的 id 集合
#[derive(Default)]
struct Ids(Vec<String>);
impl Ids {
    fn add(&mut self, x: &str) { if !self.has(x) { self.0.push(x.into()); } }
    fn has(&self, x: &str) -> bool { self.0.iter().any(|y| y == x) }
    fn del(&mut self, x: &str) { self.0.retain(|y| y != x); }
}

/// 根据检测信息给出结果和修复建议
pub fn analyze(f: &Value, net: &Value, issue: &str) -> Value {
    let mut checks: Vec<Value> = vec![];
    let (mut rec, mut avail) = (Ids::default(), Ids::default());
    for x in ["storeReset", "flushDns", "wuReset", "dism", "sfc", "winsock"] { avail.add(x); }
    let mut add = |st: &str, title: String, detail: String| checks.push(json!({ "status": st, "title": title, "detail": detail }));
    let build = n(&f["build"]);
    let svcs = arr(&f["services"]);

    // ---- 应用商店 ----
    let st = &f["store"];
    let has_store = !st.is_null();
    if !has_store {
        add("fail", "没有找到 Microsoft Store".into(), "应用商店可能被卸载了，或者被精简系统删除了。".into());
        if build >= 19044.0 { rec.add("storeInstall"); avail.add("storeInstall"); }
        avail.del("storeReset");
    } else {
        avail.add("storeReregister");
        let bad: Vec<String> = arr(&st["deps"]).iter().filter(|d| !matches!(t(&d["status"]).as_str(), "" | "Ok")).map(|d| t(&d["name"])).collect();
        let status = t(&st["status"]);
        if !status.is_empty() && status != "Ok" { add("fail", format!("应用商店的安装包状态异常（{status}）"), "安装包损坏或被修改，需要重新注册。".into()); rec.add("storeReregister"); }
        else if st["manifest"] == json!(false) { add("fail", "应用商店的安装文件不完整".into(), "找不到 AppXManifest.xml。".into()); rec.add("storeReregister"); }
        else { add("ok", format!("Microsoft Store 已安装（{}）", t(&st["version"])), String::new()); }
        if !bad.is_empty() { add("fail", format!("应用商店依赖的组件异常：{}", bad.join("、")), "重新注册时会一并修复。".into()); rec.add("storeReregister"); }
        if n(&f["storeCrashes"]) > 0.0 { add("warn", format!("应用商店最近 14 天崩溃了 {} 次", t(&f["storeCrashes"])), "通常是缓存或安装包损坏，重新注册并清除缓存可以解决。".into()); rec.add("storeReregister"); rec.add("storeReset"); }
    }
    let pol = |k: &str| n(&f["policy"][k]) == 1.0;
    if pol("removeStore") || pol("removeStoreUser") || pol("disableApps") {
        add("fail", "应用商店被组策略禁用了".into(), if pol("disableApps") { "组策略「禁用所有应用」已启用。" } else { "组策略「关闭应用商店应用程序」已启用，打开应用商店会提示被管理员阻止。" }.into());
        rec.add("storePolicy"); avail.add("storePolicy");
    }

    // ---- 服务 ----
    let disabled = DEF["services"].as_object().unwrap().iter().filter(|(k, _)| svcs.iter().any(|s| t(&s["name"]) == **k && t(&s["start"]).to_lowercase().contains("disabled"))).map(|(_, v)| t(&v["name"])).collect::<Vec<_>>().join("、");
    if !disabled.is_empty() {
        add("fail", format!("这些系统服务被禁用了：{disabled}"), "常见于用「禁用 Windows 更新」类工具之后。应用商店下载和更新应用依赖这些服务。".into());
        rec.add("services"); avail.add("services");
    } else if !svcs.is_empty() { add("ok", "应用商店和更新依赖的服务都没有被禁用".into(), String::new()); }

    // ---- 网络 ----
    let px = &f["proxy"];
    let server = t(&px["server"]);
    if loopback_proxy(px) {
        if f["loopbackExempt"] == json!(true) { add("ok", format!("系统代理指向本机（{server}），应用商店已允许使用本机代理"), String::new()); }
        else {
            add("fail", format!("系统代理指向本机（{server}），应用商店无法使用"), "Clash、V2Ray 等代理软件开启「系统代理」后，应用商店这类系统应用默认不能连接本机的代理，会一直转圈、显示「请检查网络连接」或打不开。可以允许应用商店使用本机代理，或者先关闭代理软件的系统代理。".into());
            rec.add("loopback"); avail.add("loopback");
        }
    } else if n(&px["enable"]) == 1.0 && !server.is_empty() { add("info", format!("系统代理：{server}"), "应用商店会通过这个代理连接，代理不可用时应用商店也无法联网。".into()); }
    let sp = &f["secureProtocols"];
    if !sp.is_null() && n(sp) as i64 & 0x800 == 0 { add("fail", "Internet 选项中没有启用 TLS 1.2".into(), "应用商店会提示无法连接（常见错误 0x80072F7D）。".into()); rec.add("tls"); avail.add("tls"); }
    let hosts: Vec<String> = arr(&f["hosts"]).iter().map(t).collect();
    if !hosts.is_empty() {
        add("warn", format!("hosts 文件中有 {} 条微软服务器的记录", hosts.len()), hosts.iter().take(5).cloned().collect::<Vec<_>>().join("\n") + if hosts.len() > 5 { "\n…" } else { "" });
        rec.add("hosts"); avail.add("hosts");
    }
    let sn = arr(&net["store"]);
    if !sn.is_empty() {
        let bad: Vec<String> = sn.iter().filter(|x| x["ok"] != json!(true)).map(|x| t(&x["url"]).trim_start_matches("https://").trim_end_matches('/').to_string()).collect();
        if bad.is_empty() { add("ok", "可以连接应用商店服务器".into(), String::new()); }
        else if net["web"].is_object() && net["web"]["ok"] != json!(true) { add("fail", "无法连接微软服务器".into(), "这台电脑可能没有联网，或者代理、DNS 设置有问题。".into()); rec.add("flushDns"); }
        else { add("fail", "无法连接应用商店服务器".into(), format!("可以打开 microsoft.com，但连不上应用商店服务器（{}）。可能是 DNS 或网络屏蔽导致的。", bad.join("、"))); rec.add("flushDns"); }
    }

    // ---- 系统 ----
    if net["skew"].is_null() { avail.add("timeSync"); } else {
        let sk = n(&net["skew"]);
        if sk.abs() > 300.0 {
            let m = (sk.abs() / 60.0).round();
            add("fail", format!("系统时间{}了约 {}", if sk > 0.0 { "快" } else { "慢" }, if m >= 120.0 { format!("{} 小时", (m / 60.0).round()) } else { format!("{m} 分钟") }), "时间不准会导致应用商店、更新和网页的证书校验失败。".into());
            rec.add("timeSync"); avail.add("timeSync");
        } else { add("ok", "系统时间准确".into(), String::new()); }
    }
    if f["rebootPending"] == json!(true) { add("warn", "有系统更新等待重启".into(), "更新装到一半时，应用商店和更新可能出错。重启电脑后再试。".into()); }
    let dk = &f["disk"];
    let (size, free, drive) = (n(&dk["size"]), n(&dk["free"]), t(&dk["drive"]));
    if size > 0.0 {
        if free < 5.0 * 1073741824.0 || free / size < 0.05 { add("warn", format!("系统盘 {drive} 剩余空间不足（剩余 {}）", gb(free)), "空间不足时应用和更新无法下载安装。可以用「AI 垃圾清理」或 Windows 的「磁盘清理」释放空间。".into()); }
        else { add("ok", format!("系统盘 {drive} 剩余 {}", gb(free)), String::new()); }
    }

    // ---- 遇到的问题 ----
    if let Some(i) = DEF["issues"].as_array().unwrap().iter().find(|x| x["id"] == issue) {
        for x in strings(&i["fixes"]) { if has_store || !["storeReregister", "storeReset"].contains(&x.as_str()) { rec.add(&x); } }
    }
    if !has_store { rec.del("storeReregister"); }
    for x in &rec.0 { avail.add(x); }
    if !has_store { avail.del("storeReregister"); }

    let problems = checks.iter().filter(|c| c["status"] == "fail" || c["status"] == "warn").count();
    // 推荐的在前，耗时长的在后；同类按定义的顺序
    let mut fx: Vec<Value> = fixes().iter().filter(|(k, _)| avail.has(k)).map(|(k, v)| fix_item(k, v, rec.has(k))).collect();
    fx.sort_by_key(|x| (x["recommended"] != json!(true), x["slow"] == json!(true)));
    if !disabled.is_empty() { for x in fx.iter_mut().filter(|x| x["id"] == "services") { x["desc"] = json!(format!("{}将恢复：{disabled}。", t(&x["desc"]))); } }
    let os = [os_name(f), t(&f["displayVersion"]), if build > 0.0 { format!("内部版本 {build}") } else { String::new() }].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
    json!({ "os": os, "checks": checks, "fixes": fx, "problems": problems })
}
pub fn fix_item(id: &str, v: &Value, recommended: bool) -> Value {
    let mut o = json!({ "id": id });
    for (k, x) in v.as_object().unwrap() { o[k] = x.clone(); }
    o["recommended"] = json!(recommended);
    o
}

pub fn diagnose(opts: &Value) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let (f, net) = std::thread::scope(|s| { let h = s.spawn(net_check); (facts(ps(str_of(&DEF, "collect"), 120_000), "读取系统信息失败"), h.join().unwrap_or(json!({}))) });
    if !f["error"].is_null() { return json!({ "error": f["error"] }); }
    analyze(&f, &net, str_of(opts, "issue"))
}

// ---------------- 修复 ----------------
pub fn build_script(ids: &[String], admin: bool) -> String {
    let (sn, order) = if admin { (&DEF["admin"], &DEF["adminOrder"]) } else { (&DEF["user"], &DEF["userOrder"]) };
    let body = strings(order).iter().filter(|x| ids.contains(x) && sn[x.as_str()].is_string()).map(|id| format!("try {{\n{}\n$done += '{id}' }} catch {{ $failed['{id}'] = [string]$_.Exception.Message }}", t(&sn[id.as_str()]))).collect::<Vec<_>>().join("\n");
    format!("$ErrorActionPreference = 'Stop'; $done = @(); $failed = @{{}}\n{body}\n$res = @{{ done = @($done); failed = $failed }}\n{}", if admin { "$res" } else { "$res | ConvertTo-Json -Depth 4 -Compress" })
}
/// 返回 { done: [id], failed: { id: 消息 }, canceled, error }
pub fn repair(ids: &[String], on: Progress) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let ids: Vec<String> = ids.iter().filter(|x| fixes().contains_key(*x)).cloned().collect();
    let mut done = Ids::default();
    let mut failed = Map::new();
    let (mut canceled, mut error) = (false, Value::Null);
    let admin: Vec<String> = ids.iter().filter(|x| flag(x, "admin")).cloned().collect();
    if !admin.is_empty() {
        let slow = admin.iter().any(|x| flag(x, "slow"));
        on(json!({ "phase": "admin", "slow": slow }));
        let r = ps_elevated(&build_script(&admin, true), if slow { 3 * 3_600_000 } else { 900_000 });
        if r["canceled"] == json!(true) { canceled = true; }
        else if !r["error"].is_null() { error = r["error"].clone(); }
        else { for x in arr(&r["done"]) { done.add(&t(&x)); } if let Some(m) = r["failed"].as_object() { failed.extend(m.clone()); } }
    }
    // 以当前用户执行的修复（storePolicy 两边都有：HKLM 需要管理员，HKCU 在这里）
    let user: Vec<String> = ids.iter().filter(|x| DEF["user"][x.as_str()].is_string() && (!flag(x, "admin") || *x == "storePolicy")).cloned().collect();
    if !user.is_empty() {
        on(json!({ "phase": "user" }));
        let r = ps(&build_script(&user, false), 600_000);
        match r.last_json() {
            None => { let e = r.stderr.trim(); for x in user.iter().filter(|x| !flag(x, "admin")) { failed.insert(x.clone(), json!(if e.is_empty() { "执行失败" } else { e })); } }
            Some(v) => {
                for x in arr(&v["done"]) { let x = t(&x); if !flag(&x, "admin") { done.add(&x); } }
                if let Some(m) = v["failed"].as_object() { for (k, e) in m { if !flag(k, "admin") || !done.has(k) { failed.insert(k.clone(), e.clone()); } } }
            }
        }
    }
    json!({ "done": done.0, "failed": failed, "canceled": canceled, "error": error })
}
