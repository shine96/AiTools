//! 开发和测试用：在命令行调用后端函数，结果以 JSON 输出（见 scripts/ci/smoke.js）
use aitools_lib::*;
use serde_json::{json, Value};
fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let arg: Value = a.get(1).and_then(|x| serde_json::from_str(x).ok()).unwrap_or(Value::Null);
    let quiet = |_: Value| {};
    let r = match a[0].as_str() {
        "junk" => junk::scan_junk(arg.as_f64().unwrap_or(7.0), &quiet),
        "apps" => json!(apps::scan_apps(&quiet).into_iter().map(|mut x| { x["category"] = json!(appcategory::categorize(&x)); x }).collect::<Vec<_>>()),
        "sizes" => apps::app_sizes(&util::strings(&arg), &[]),
        "leftovers" => json!(arg.as_array().unwrap().iter().map(apps::find_leftovers).collect::<Vec<_>>()),
        "memstats" => memory::stats(),
        "procs" => memory::list_processes(),
        "disk" => diskhealth::check(),
        "netcheck" => sysfix::net_check(),
        "ifaces" => json!(printers::interfaces()),
        "prinst" => json!([printers::installed(), printers::drivers().iter().map(|d| [d.id.clone(), d.name.clone()]).collect::<Vec<_>>()]),
        "prscan" => printers::scan(&arg, &quiet),
        "ports" => portscan::scan(&arg, &quiet),
        "hw" => hardware::collect(&quiet, &[]),
        "appsize" => { let id = util::str_of(&arg, "id").to_string(); apps::app_sizes(&[id.clone()], &[arg.clone()])[&id].clone() }
        "fixdiag" => sysfix::diagnose(&arg),
        "prsdiag" => printer_share::diagnose(&arg),
        "bsoddiag" => bsod::diagnose(),
        "webget" => updater::check(),
        "swapscript" => { let g = |k: &str| std::path::PathBuf::from(util::str_of(&arg, k)); json!(quick::swap_script(999_999, &g("exe"), &g("new"), &g("old"), &g("state"), &g("err"), "1.2.3")) }
        // 会改动系统的操作：只在一次性的测试机器上运行
        c @ ("uninstall" | "delete" | "kill" | "release" | "repair" | "upgrade") => {
            assert!(std::env::var("AITOOLS_ALLOW_CHANGES").as_deref() == Ok("1"), "需要设置 AITOOLS_ALLOW_CHANGES=1");
            match c {
                "uninstall" => {
                    let all = apps::scan_apps(&quiet);
                    let x = all.iter().find(|x| util::str_of(x, "name").contains(arg.as_str().unwrap())).expect("没有找到软件").clone();
                    let id = util::str_of(&x, "id").to_string();
                    let before = apps::find_leftovers(&x);
                    let prof = if cfg!(windows) { leftovers_win::profile(&x) } else { Value::Null };
                    let r = apps::uninstall(&x, &[], true).unwrap_or_else(|e| json!({ "error": e }));
                    let left = if cfg!(windows) { leftovers_win::scan(&x, &prof, &all, &[id.clone()].into()) } else { apps::find_leftovers(&x) };
                    let cleaned = if cfg!(windows) { leftovers_win::clean(&left, &util::s(&std::env::temp_dir().join("aitools-regbackup"))) } else { Value::Null };
                    let again = if cfg!(windows) { leftovers_win::scan(&x, &prof, &all, &[id.clone()].into()) } else { vec![] };
                    json!({ "app": x, "before": before, "profile": prof, "result": r, "leftovers": left, "cleaned": cleaned, "after": again, "stillListed": apps::scan_apps(&quiet).iter().any(|y| util::str_of(y, "id") == id) })
                }
                "delete" => junk::delete_paths(&util::strings(&arg), false, &quiet),
                "kill" => { memory::list_processes(); memory::kill_groups(&util::strings(&arg)) }
                "release" => memory::release(),
                "repair" => sysfix::repair(&util::strings(&arg), &quiet),
                _ => { let c = updater::check(); if c["hasUpdate"] != json!(true) { c } else { json!([c, updater::download(&quiet), updater::install(&quiet)]) } }
            }
        }
        x => panic!("未知命令 {x}"),
    };
    println!("{r}");
}
