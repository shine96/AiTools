//! AI 垃圾扫描与清理
use crate::junk_rules::{build_rules, match_pattern, PATTERNS, SKIP_DIRS};
use crate::util::*;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

const DAY: f64 = 86_400_000.0;
fn risk(safe: bool) -> &'static str { if safe { "safe" } else { "caution" } }

/// 扫描全局 AI 垃圾；keep_days：受 age 影响的规则只保留超过 N 天未修改的项
pub fn scan_junk(keep_days: f64, on: Progress) -> Value {
    let rules = build_rules();
    let cutoff = now_ms() - keep_days * DAY;
    let pending = Mutex::new((0usize, rules.iter().map(|r| format!("{} · {}", r.tool, r.name)).collect::<Vec<_>>()));
    let total = rules.len();
    let mut results: Vec<Value> = rules.par_iter().filter_map(|rule| {
        let mut items: Vec<(PathBuf, f64, u64)> = rule.targets.iter().flat_map(|t| t.paths()).filter(|p| exists(p))
            .map(|p| { let m = mtime_of(&p); (p, m, 0) })
            .filter(|x| !(rule.age && keep_days > 0.0 && x.1 > cutoff)).collect();
        items.par_iter_mut().for_each(|x| x.2 = size_of(&x.0));
        items.retain(|x| x.2 > 0 || rule.safe);
        items.sort_by(|a, b| b.2.cmp(&a.2));
        {
            let mut g = pending.lock().unwrap();
            g.0 += 1;
            let key = format!("{} · {}", rule.tool, rule.name);
            if let Some(i) = g.1.iter().position(|x| *x == key) { g.1.remove(i); }
            // 最后几项通常是体积很大的目录，显示还在计算哪些，避免看起来像卡住了
            let left = &g.1;
            let current = if !left.is_empty() && left.len() <= 6 {
                format!("正在计算：{}{}", left.iter().take(3).cloned().collect::<Vec<_>>().join("、"), if left.len() > 3 { format!(" 等 {} 项", left.len()) } else { String::new() })
            } else { key };
            on(json!({ "done": g.0, "total": total, "current": current }));
        }
        if items.is_empty() { return None; }
        Some(json!({ "id": rule.id, "tool": rule.tool, "name": rule.name, "desc": rule.desc, "risk": risk(rule.safe), "ageFilter": rule.age,
            "size": items.iter().map(|x| x.2).sum::<u64>(),
            "items": items.iter().map(|x| json!({ "path": s(&x.0), "mtime": x.1, "size": x.2 })).collect::<Vec<_>>() }))
    }).collect();
    // 按工具分组排序：先按工具总大小，再按规则大小
    let mut tool: HashMap<String, u64> = HashMap::new();
    let sz = |r: &Value| r["size"].as_u64().unwrap_or(0);
    for r in &results { *tool.entry(str_of(r, "tool").into()).or_default() += sz(r); }
    results.sort_by(|a, b| {
        let (ta, tb) = (str_of(a, "tool"), str_of(b, "tool"));
        tool[tb].cmp(&tool[ta]).then_with(|| ta.to_lowercase().cmp(&tb.to_lowercase())).then_with(|| sz(b).cmp(&sz(a)))
    });
    Value::Array(results)
}

/// 在用户选择的项目目录中递归查找 AI/开发垃圾
pub fn scan_projects(root: &str, on: Progress) -> Value {
    let rootp = Path::new(root);
    let deep = |e: &std::fs::DirEntry| -> bool {
        let n = e.file_name().to_string_lossy().into_owned();
        e.file_type().is_ok_and(|t| t.is_dir()) && !SKIP_DIRS.contains(&n.as_str()) && match_pattern(&n, &base(root), true).is_none()
    };
    let top = std::fs::read_dir(rootp).map(|r| r.flatten().filter(|e| deep(e)).count()).unwrap_or(0);
    struct W<'a> { visited: usize, done: usize, top: usize, found: Vec<Vec<PathBuf>>, on: Progress<'a> }
    impl W<'_> {
        fn report(&self, cur: &Path) {
            let t = self.top as f64;
            let (pct, next) = if self.top > 0 { (90.0 * self.done as f64 / t, 90.0 * (self.done + 1).min(self.top) as f64 / t) } else { (0.0, 90.0) };
            (self.on)(json!({ "pct": pct, "next": next, "text": format!("已扫描 {} 个目录", self.visited), "current": s(cur) }));
        }
        fn walk(&mut self, dir: &Path, depth: usize) {
            if depth > 8 { return; }
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            self.visited += 1;
            if self.visited % 200 == 0 { self.report(dir); }
            let parent = dir.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
            for e in rd.flatten() {
                let Ok(ft) = e.file_type() else { continue };
                if ft.is_symlink() { continue; }
                let (name, p) = (e.file_name().to_string_lossy().into_owned(), e.path());
                if let Some(i) = match_pattern(&name, &parent, ft.is_dir()) { self.found[i].push(p); continue; } // 匹配到的目录不再深入
                if ft.is_dir() && !SKIP_DIRS.contains(&name.as_str()) {
                    self.walk(&p, depth + 1);
                    if depth == 0 { self.done += 1; self.report(&p); }
                }
            }
        }
    }
    let mut w = W { visited: 0, done: 0, top, found: PATTERNS.iter().map(|_| vec![]).collect(), on };
    w.walk(rootp, 0);
    let all: usize = w.found.iter().map(|x| x.len()).sum();
    on(json!({ "pct": 90, "text": format!("正在计算 {all} 项的大小…") }));
    let sized = AtomicUsize::new(0);
    let mut out = vec![];
    for (i, pat) in PATTERNS.iter().enumerate() {
        if w.found[i].is_empty() { continue; }
        let mut items: Vec<(String, f64, u64)> = w.found[i].par_iter().map(|p| {
            let r = (s(p), mtime_of(p), size_of(p));
            let n = sized.fetch_add(1, Ordering::SeqCst) + 1;
            on(json!({ "pct": 90.0 + 10.0 * n as f64 / all.max(1) as f64, "text": format!("正在计算大小 {n}/{all}"), "current": r.0 }));
            r
        }).collect();
        items.sort_by(|a, b| b.2.cmp(&a.2));
        out.push(json!({ "id": format!("proj-{}", pat.id), "tool": format!("项目目录：{}", base(root)), "name": pat.name, "risk": risk(pat.safe),
            "desc": format!("在 {root} 中找到 {} 项", items.len()), "size": items.iter().map(|x| x.2).sum::<u64>(),
            "items": items.iter().map(|x| json!({ "path": x.0, "mtime": x.1, "size": x.2 })).collect::<Vec<_>>() }));
    }
    Value::Array(out)
}

/// 删除：默认移到废纸篓/回收站（可恢复）；permanent 时彻底删除
pub fn delete_paths(paths: &[String], permanent: bool, on: Progress) -> Value {
    let (mut ok, mut failed) = (vec![], vec![]);
    for (i, p) in paths.iter().enumerate() {
        on(json!({ "phase": "start", "done": i, "total": paths.len(), "current": p }));
        let r = if !is_safe_to_delete(p) { Err("受保护路径，已拒绝删除".to_string()) } else if permanent { remove(Path::new(p)) } else { trash_path(p) };
        let success = r.is_ok();
        match r { Ok(()) => ok.push(p.clone()), Err(e) => failed.push(json!({ "path": p, "error": e })) }
        on(json!({ "phase": "done", "ok": success, "done": i + 1, "total": paths.len(), "current": p }));
    }
    json!({ "ok": ok, "failed": failed })
}
fn remove(p: &Path) -> Result<(), String> {
    let Ok(md) = p.symlink_metadata() else { return Ok(()) };
    // 符号链接只删除链接本身，绝不跟随
    if md.is_dir() && !md.file_type().is_symlink() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }.map_err(|e| e.to_string())
}

/// 去掉 . 和 ..（不访问磁盘）
fn normalize(p: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for c in Path::new(p).components() {
        match c { Component::CurDir => {} Component::ParentDir => { out.pop(); } c => out.push(c) }
    }
    out
}

/// 安全兜底：永远不删除根目录、用户主目录本身、系统目录等
pub fn is_safe_to_delete(p: &str) -> bool {
    if !Path::new(p).is_absolute() { return false; }
    let abs = normalize(p);
    let h = home();
    let mut f: Vec<PathBuf> = ["", "Library", "Desktop", "Documents", "Downloads", ".config", ".local", ".local/share", ".local/state", ".cache", "snap", ".var", ".var/app", ".local/share/applications"]
        .iter().map(|x| if x.is_empty() { h.clone() } else { h.join(x) }).collect();
    f.extend(["/", "/System", "/Applications", "/usr", "/bin", "/Library", "/etc", "/opt", "/var", "/home", "/snap", "/usr/share", "/usr/share/applications", "/usr/local", "/usr/local/share/applications",
        "C:\\", "C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)"].iter().map(PathBuf::from));
    for k in ["APPDATA", "LOCALAPPDATA"] { if let Some(v) = std::env::var_os(k) { f.push(v.into()); } }
    let low = s(&abs).to_lowercase();
    if f.iter().any(|x| s(&normalize(&s(x))).to_lowercase() == low) { return false; }
    // 路径层级太浅（Windows 的盘符算一级，和原来的规则一致）
    let depth = abs.components().filter(|c| matches!(c, Component::Normal(_) | Component::Prefix(_))).count();
    depth >= 3
}
