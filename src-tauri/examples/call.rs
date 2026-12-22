//! 开发用：在命令行调用只读的后端函数，和 Electron 版的结果对比
use aitools_lib::*;
use serde_json::{json, Value};
fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let arg: Value = a.get(1).and_then(|x| serde_json::from_str(x).ok()).unwrap_or(Value::Null);
    let quiet = |_: Value| {};
    let r = match a[0].as_str() {
        "junk" => junk::scan_junk(arg.as_f64().unwrap_or(7.0), &quiet),
        "project" => junk::scan_projects(arg.as_str().unwrap(), &quiet),
        "safe" => json!(util::strings(&arg).iter().map(|p| junk::is_safe_to_delete(p)).collect::<Vec<_>>()),
        "categorize" => json!(arg.as_array().unwrap().iter().map(appcategory::categorize).collect::<Vec<_>>()),
        "apps" => json!(apps::scan_apps(&quiet).into_iter().map(|mut x| { x["category"] = json!(appcategory::categorize(&x)); x }).collect::<Vec<_>>()),
        "sizes" => apps::app_sizes(&util::strings(&arg), &[]),
        "leftovers" => json!(arg.as_array().unwrap().iter().map(apps::find_leftovers).collect::<Vec<_>>()),
        "memstats" => memory::stats(),
        "procs" => memory::list_processes(),
        "labels" => json!(util::strings(&arg).iter().map(|x| memory::script_label(x)).collect::<Vec<_>>()),
        "meminfo" => memory::parse_meminfo(arg.as_str().unwrap()),
        "hwraw" => hardware::collect_mac(&quiet),
        "hwbuild" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); let s = d["displays"].as_array().cloned().unwrap_or_default();
            json!(match arg.as_str().unwrap() { "mac" => hardware::build_mac(&d["data"]), "win" => hardware::build_win(&d["data"], &s), _ => hardware::build_linux(&d["data"], &s) }) }
        "disk" => diskhealth::check(),
        "diskwin" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); json!(diskhealth::merge_win(&d["facts"], d.get("deep").filter(|x| !x.is_null())).iter().map(diskhealth::evaluate).collect::<Vec<_>>()) }
        "disktext" => json!(diskhealth::to_text(&arg)),
        "fixan" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); json!(d.as_array().unwrap().iter().map(|c| sysfix::analyze(&c[0], &c[1], c[2].as_str().unwrap_or(""))).collect::<Vec<_>>()) }
        "fixscript" => json!([sysfix::build_script(&util::strings(&arg), true), sysfix::build_script(&util::strings(&arg), false)]),
        "netcheck" => sysfix::net_check(),
        "bsod" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); json!(d.as_array().unwrap().iter().map(|c| { let r = bsod::analyze(&c[0], c[1].as_object().unwrap()); json!([r, bsod::report_text(&r)]) }).collect::<Vec<_>>()) }
        "bsoddeep" => json!([bsod::deep_script("C:\\a'b\\cdb.exe", "'x.dmp', 'y.dmp'", "C:\\t"), arg.as_array().unwrap().iter().map(bsod::parse_deep).collect::<Vec<_>>()]),
        "ifaces" => json!(printers::interfaces()),
        "prinst" => json!([printers::installed(), printers::drivers().iter().map(|d| [d.id.clone(), d.name.clone()]).collect::<Vec<_>>()]),
        "prscan" => printers::scan(&arg, &quiet),
        "prpure" => { let g = |k: &str| arg[k].as_array().cloned().unwrap_or_default(); let st = |v: &Value| v.as_str().unwrap_or("").to_string(); let hx = |x: &Value| { let x = st(x); (0..x.len()/2).map(|i| u8::from_str_radix(&x[i*2..i*2+2], 16).unwrap()).collect::<Vec<u8>>() };
            json!({ "range": g("range").iter().map(|r| printers::parse_range(&st(&r[0]), &st(&r[1]))).collect::<Vec<_>>(), "score": g("score").iter().map(|r| printers::match_score(&st(&r[0]), &st(&r[1]))).collect::<Vec<_>>(),
                "dev": g("dev").iter().map(|r| { let d = printers::device_id(&st(r)); json!({ "mfg": d.0, "mdl": d.1, "cmd": d.2 }) }).collect::<Vec<_>>(), "ipp": g("ipp").iter().map(|r| printers::ipp_parse(&hx(r))).collect::<Vec<_>>(), "req": printers::ipp_request("ipp://1.2.3.4:631/ipp/print").iter().map(|b| format!("{b:02x}")).collect::<String>(),
                "desc": g("desc").iter().map(|r| { let p: Vec<u16> = r[0].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u16).collect(); printers::describe("1.2.3.4", &p, Some(&r[1]).filter(|x| !x.is_null()), &st(&r[2])) }).collect::<Vec<_>>(),
                "snmp": g("snmp").iter().map(|r| printers::snmp_value(&hx(r))).collect::<Vec<_>>(), "pkt": printers::snmp_packet(0x01020304, "1.3.6.1.2.1.25.3.2.1.3.1").iter().map(|b| format!("{b:02x}")).collect::<String>(),
                "search": printers::parse_search(&st(&arg["searchHtml"])).into_iter().map(|(u, x)| json!({ "url": u, "title": x })).collect::<Vec<_>>(), "page": printers::parse_page("https://www.drvsky.com/x", &st(&arg["pageHtml"])), "page2": printers::parse_page("https://www.drvsky.com/x", &st(&arg["pageHtml2"])),
                "tree": g("tree").iter().map(|r| { let mut k = std::collections::HashSet::from([r[0].as_i64().unwrap()]); printers::track_tree(&mut k, r[1].as_array().unwrap(), 10000.0) }).collect::<Vec<_>>(), "win": g("win").iter().map(|r| printers::win_score(&st(r), 22631, false)).collect::<Vec<_>>(), "win10": g("win").iter().map(|r| printers::win_score(&st(r), 19045, true)).collect::<Vec<_>>() }) }
        "psan" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); let g = |c: &Value, i: usize| c[i].as_str().unwrap_or("").to_string(); json!(d.as_array().unwrap().iter().map(|c| printer_share::analyze(&c[0], &g(c, 1), &g(c, 2), &g(c, 3))).collect::<Vec<_>>()) }
        "psmisc" => json!({ "target": arg["t"].as_array().unwrap().iter().map(|x| match printer_share::parse_target(x.as_str().unwrap()) { Ok((h, s)) => json!({ "host": h, "share": s }), Err(e) => json!({ "error": e }) }).collect::<Vec<_>>(), "code": arg["c"].as_array().unwrap().iter().map(printer_share::code_of).collect::<Vec<_>>(), "script": arg["s"].as_array().unwrap().iter().map(|x| printer_share::repair_script(&util::strings(x))).collect::<Vec<_>>() }),
        "winparse" => json!([apps_win::parse_registry(arg["reg"].as_array().unwrap()), apps_win::parse_appx(arg["appx"].as_array().unwrap())]),
        "wincmd" => json!(arg.as_array().unwrap().iter().map(|x| { let f = |s| { let c = apps_win::build_command(x, s); json!([c.0, c.1, apps_win::uninstall_script(x, &c.0, &c.1)]) }; json!([f(true), f(false)]) }).collect::<Vec<_>>()),
        "winlo" => { let d: Value = serde_json::from_str(&std::fs::read_to_string(&a[2]).unwrap()).unwrap(); json!(d.as_array().unwrap().iter().map(|c| { *leftovers_win::FAKE.lock().unwrap() = Some(json!({ "env": c["env"], "fs": c["fs"] })); let mut r = leftovers_win::debug_scan(c); let i: Vec<&Value> = c["cl"].as_array().unwrap().iter().collect(); r["clean"] = json!([leftovers_win::clean_script(&i, "C:\\b'k", false), leftovers_win::clean_script(&i, "C:\\b'k", true)]); r }).collect::<Vec<_>>()) }
        "winsafe" => json!(arg.as_array().unwrap().iter().map(|x| leftovers_win::is_safe(x[0].as_str().unwrap(), x[1].as_str().unwrap())).collect::<Vec<_>>()),
        "winname" => json!(util::strings(&arg).iter().map(|x| json!([leftovers_win::clean_name(x), leftovers_win::clean_publisher(x), leftovers_win::install_dir(x), leftovers_win::exe_of(x)])).collect::<Vec<_>>()),
        "lindesk" => json!(util::strings(&arg).iter().map(|x| { let e = apps_linux::parse_desktop(x); json!([e, apps_linux::local_name(&e), apps_linux::exec_target(e.get("Exec").map(String::as_str).unwrap_or(""))]) }).collect::<Vec<_>>()),
        "lincore" => json!(util::strings(&arg).iter().map(|x| apps_linux::is_core(x)).collect::<Vec<_>>()),
        "hw" => hardware::collect(&quiet, &[]),
        "appsize" => { let id = util::str_of(&arg, "id").to_string(); apps::app_sizes(&[id.clone()], &[arg.clone()])[&id].clone() }
        "winprofile" => leftovers_win::profile(&arg),
        "fixdiag" => sysfix::diagnose(&arg),
        "prsdiag" => printer_share::diagnose(&arg),
        "bsoddiag" => bsod::diagnose(),
        "webget" => updater::check(),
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
