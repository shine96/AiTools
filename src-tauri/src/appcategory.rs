//! 软件分类。规则表在 assets/categories.json（从原来的 src/appcategory.js 导出）
//! 判断顺序：例外 → AI / 运行库 / 驱动等强特征 → 应用自己声明的类别 → 名称关键字 → 发行商 → 系统 / 其它
use crate::util::str_of;
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::LazyLock;

type Rules = Vec<(String, Vec<Regex>)>;
struct Tables { categories: Value, exact: Rules, strong: Rules, keywords: Rules, publisher: Rules, mac_hint: Value }

static T: LazyLock<Tables> = LazyLock::new(|| {
    let j: Value = serde_json::from_str(include_str!("../assets/categories.json")).unwrap();
    let rules = |k: &str| -> Rules {
        j[k].as_array().unwrap().iter().map(|r| (r[0].as_str().unwrap().to_string(),
            r[1].as_array().unwrap().iter().map(|x| Regex::new(x.as_str().unwrap()).unwrap()).collect())).collect()
    };
    Tables { categories: j["categories"].clone(), exact: rules("exact"), strong: rules("strong"), keywords: rules("keywords"), publisher: rules("publisher"), mac_hint: j["macHint"].clone() }
});
static KB: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?-u:\b)KB[0-9]{6,}(?-u:\b)").unwrap());

pub fn categories() -> Value { T.categories.clone() }

fn hint_category(hint: &str) -> String {
    let h = hint.to_lowercase();
    if h.is_empty() { return String::new(); }
    if let Some(m) = h.strip_prefix("public.app-category.") {
        if !m.is_empty() && m.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
            return if m == "games" || m.ends_with("-games") { "game".into() } else { str_of(&T.mac_hint, m).to_string() };
        }
    }
    let c: HashSet<&str> = h.split([';', ',']).map(|x| x.trim()).filter(|x| !x.is_empty()).collect();
    let any = |xs: &[&str]| xs.iter().any(|x| c.contains(x));
    let r = if any(&["webbrowser"]) { "browser" }
    else if any(&["instantmessaging", "chat", "email", "videoconference", "ircclient", "telephony"]) { "chat" }
    else if any(&["filetransfer", "p2p", "remoteaccess"]) { "net" }
    else if any(&["ide", "debugger", "revisioncontrol", "guidesigner", "profiling", "translation", "development"]) { "dev" }
    else if any(&["game"]) { "game" }
    else if any(&["audiovideo", "audio", "video", "player", "recorder", "music", "tv"]) { "media" }
    else if any(&["graphics", "2dgraphics", "3dgraphics", "rastergraphics", "vectorgraphics", "photography", "scanning"]) { "design" }
    else if any(&["office", "wordprocessor", "spreadsheet", "presentation", "calendar", "contactmanagement", "projectmanagement", "education", "science", "dictionary", "viewer", "finance"]) { "office" }
    else if any(&["security", "monitor", "archiving", "compression", "filesystem", "packagemanager", "emulator", "terminalemulator"]) { if c.contains("terminalemulator") { "dev" } else { "util" } }
    else if any(&["network"]) { "net" }
    else if any(&["system", "settings", "utility", "filemanager", "accessibility"]) { "util" }
    else { "" };
    r.into()
}

pub fn categorize(app: &Value) -> String {
    let (name, bundle) = (str_of(app, "name"), str_of(app, "bundleId"));
    let find = |rules: &Rules, t: &str| rules.iter().find(|(_, rs)| rs.iter().any(|r| r.is_match(t))).map(|x| x.0.clone());
    if let Some(id) = find(&T.exact, name) { return id; }
    let spaced = bundle.replace(['.', '-', '_'], " ");
    for (id, rs) in &T.strong {
        if rs.iter().any(|r| r.is_match(name) || (id == "ai" && r.is_match(&spaced))) { return id.clone(); }
    }
    if KB.is_match(name) { return "runtime".into(); }
    let hinted = hint_category(str_of(app, "catHint"));
    if !hinted.is_empty() { return hinted; }
    find(&T.keywords, &format!("{name} {bundle}"))
        .or_else(|| find(&T.publisher, str_of(app, "publisher")))
        .unwrap_or_else(|| if app["system"].as_bool() == Some(true) { "system" } else { "other" }.into())
}
