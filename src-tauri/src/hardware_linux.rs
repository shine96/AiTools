// ---------------- Linux（由 hardware.rs 包含） ----------------
// 读取 /sys、/proc 和常见命令，读不到的项目跳过；不需要管理员权限
fn rd(p: &str) -> String { std::fs::read(p).map(|b| String::from_utf8_lossy(&b).replace('\0', "").trim().to_string()).unwrap_or_default() }
fn ls(d: &str) -> Vec<String> { let mut v: Vec<String> = children(Path::new(d)).iter().map(|p| base(&s(p))).collect(); v.sort(); v }
fn real(p: &str) -> String { std::fs::canonicalize(p).map(|x| s(&x)).unwrap_or_default() }
fn link(p: &str) -> String { std::fs::read_link(p).map(|x| base(&s(&x))).unwrap_or_default() }
use std::path::Path;

fn linux_net() -> Value {
    let mut nics = vec![];
    for x in ls("/sys/class/net") {
        let d = format!("/sys/class/net/{x}");
        let dev = real(&format!("{d}/device"));
        if x == "lo" || dev.is_empty() { continue; } // 只列出真实硬件（跳过 docker、虚拟网桥、VPN 等）
        let bus = link(&format!("{dev}/subsystem"));
        let usb = |k: &str| if bus == "usb" { rd(&format!("{dev}/../{k}")) } else { String::new() };
        nics.push(json!({ "name": x, "wireless": !ls(&format!("{d}/wireless")).is_empty() || !ls(&format!("{d}/phy80211")).is_empty(), "mac": rd(&format!("{d}/address")), "speed": rd(&format!("{d}/speed")),
            "state": rd(&format!("{d}/operstate")), "driver": link(&format!("{dev}/driver")), "slot": base(&dev), "usbProduct": usb("product"), "usbMaker": usb("manufacturer"), "bus": bus }));
    }
    let bt: Vec<Value> = ls("/sys/class/bluetooth").into_iter().filter(|h| h.strip_prefix("hci").is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()))).map(|h| {
        let dev = real(&format!("/sys/class/bluetooth/{h}/device"));
        let r = |k: &str| if dev.is_empty() { String::new() } else { rd(&format!("{dev}/../{k}")) };
        json!({ "name": h, "product": r("product"), "maker": r("manufacturer"), "slot": base(&dev), "bus": if dev.is_empty() { String::new() } else { link(&format!("{dev}/subsystem")) } })
    }).collect();
    json!({ "nics": nics, "bt": bt })
}
fn linux_drm() -> Value {
    let (mut mons, mut cards) = (vec![], vec![]);
    for x in ls("/sys/class/drm") {
        let d = format!("/sys/class/drm/{x}");
        if rx!(r"^card\d+$").is_match(&x) {
            cards.push(json!({ "card": x, "slot": link(&format!("{d}/device")), "vram": rd(&format!("{d}/device/mem_info_vram_total")).parse::<f64>().unwrap_or(0.0), "driver": link(&format!("{d}/device/driver")) }));
        } else if let Some(m) = rx!(r"^card\d+-(.*)$").captures(&x) {
            if rd(&format!("{d}/status")) != "connected" { continue; }
            let e = std::fs::read(format!("{d}/edid")).unwrap_or_default();
            mons.push(json!({ "conn": &m[1], "edid": if e.len() >= 128 { e.iter().map(|b| format!("{b:02x}")).collect::<String>() } else { String::new() } }));
        }
    }
    json!({ "mons": mons, "cards": cards })
}
fn linux_battery() -> Value {
    json!(ls("/sys/class/power_supply").into_iter().filter_map(|x| {
        let d = format!("/sys/class/power_supply/{x}");
        if rd(&format!("{d}/type")) != "Battery" || rd(&format!("{d}/scope")) == "Device" { return None; }
        let mut o = json!({ "name": x });
        for k in ["manufacturer", "model_name", "serial_number", "technology", "capacity", "cycle_count", "status", "energy_full_design", "energy_full", "charge_full_design", "charge_full", "voltage_min_design"] { o[k] = json!(rd(&format!("{d}/{k}"))); }
        Some(o)
    }).collect::<Vec<_>>())
}
fn collect_linux(on: Progress, displays: &[Value]) -> Vec<Value> {
    let e = |k: &str| std::env::var(k).unwrap_or_default();
    let tasks: Vec<Task> = vec![
        ("dmi".into(), Box::new(|| json!(["sys_vendor", "product_name", "product_version", "product_family", "board_vendor", "board_name", "board_version", "bios_vendor", "bios_version", "bios_date", "chassis_type"].iter().map(|k| (k.to_string(), json!(rd(&format!("/sys/class/dmi/id/{k}"))))).collect::<Map<_, _>>()))),
        ("os".into(), Box::new(move || json!({ "release": rd("/etc/os-release"), "kernel": rd("/proc/sys/kernel/osrelease"), "host": rd("/proc/sys/kernel/hostname"), "arch": if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" }, "desktop": e("XDG_CURRENT_DESKTOP"), "session": e("XDG_SESSION_TYPE") }))),
        ("lscpu".into(), Box::new(|| cmd("lscpu", &[], 30_000))),
        ("cpuinfo".into(), Box::new(|| json!(rd("/proc/cpuinfo")))),
        ("meminfo".into(), Box::new(|| json!(rd("/proc/meminfo")))),
        ("udevmem".into(), Box::new(|| cmd("udevadm", &["info", "-q", "property", "-p", "/sys/class/dmi/id"], 30_000))),
        ("lsblk".into(), Box::new(|| cmd("lsblk", &["-J", "-b", "-o", "NAME,TYPE,MODEL,VENDOR,SIZE,ROTA,TRAN,SERIAL,REV,MOUNTPOINT,FSTYPE,LABEL,FSAVAIL,FSSIZE"], 30_000))),
        ("lspci".into(), Box::new(|| cmd("lspci", &["-vmm", "-D", "-k"], 30_000))),
        ("nvidia".into(), Box::new(|| cmd("nvidia-smi", &["--query-gpu=pci.bus_id,name,memory.total,driver_version", "--format=csv,noheader,nounits"], 15_000))),
        ("drm".into(), Box::new(linux_drm)), ("net".into(), Box::new(linux_net)), ("battery".into(), Box::new(linux_battery)),
        ("asound".into(), Box::new(|| json!(rd("/proc/asound/cards")))),
        ("ips".into(), Box::new(|| json!(run("ip", &["-o", "-4", "addr", "show"], 10_000).out().lines().rev().filter_map(|l| { let p: Vec<&str> = l.split_whitespace().collect(); Some((p.get(1)?.to_string(), json!(p.get(3)?.split('/').next()?))) }).collect::<Map<_, _>>()))),
    ];
    build_linux(&gather(tasks, on), displays)
}
/// lspci -vmm 的输出：空行分隔的设备块
fn parse_lspci(x: &str) -> Vec<Value> {
    rx!(r"\n\s*\n").split(x).map(|b| {
        let mut o = Map::new();
        for l in b.lines() { if let Some(m) = rx!(r"^(\w+):\s*(.*)$").captures(l) { o.entry(m[1].to_string()).or_insert(json!(m[2].trim())); } }
        Value::Object(o)
    }).filter(|o| truthy(&o["Slot"])).collect()
}
fn short_vendor(v: &Value) -> String {
    let x = ct(v);
    let x = rx!(r"\s*\[.*?\]\s*").replace_all(&x, " ");
    rx!(r"(?i),? (Inc|Corporation|Corp|Co\., Ltd|Ltd|Technology|Semiconductor Co|Electronics Co)(?:\.(?-u:\b)|(?-u:\b)).*$").replace(&x, "").trim().into()
}
pub fn build_linux(d: &Value, displays: &[Value]) -> Vec<Value> {
    let mut cats = vec![];
    let (dmi, os) = (&d["dmi"], &d["os"]);
    let g = |k: &str| t(&dmi[k]);
    let rel: HashMap<String, String> = str_of(os, "release").lines().filter_map(|l| { let (k, v) = l.split_once('=')?; Some((k.into(), v.strip_prefix('"').and_then(|x| x.strip_suffix('"')).unwrap_or(v).into())) }).collect();
    let r = |k: &str| rel.get(k).cloned().unwrap_or_default();
    let fam = Some(ct(&dmi["product_family"])).filter(|f| !g("product_name").contains(f.as_str())).unwrap_or_default();
    let cj = |ks: &[&str]| join(&ks.iter().map(|k| ct(&dmi[*k])).collect::<Vec<_>>(), " ");
    cats.push(cat("system", "设备", vec![item(or(&[join(&[short_vendor(&dmi["sys_vendor"]), fam, ct(&dmi["product_name"])], " "), t(&os["host"]), "Linux".into()]), ct(&dmi["product_version"]), vec![
        ("厂商", g("sys_vendor")), ("型号", g("product_name")), ("版本", g("product_version")), ("类型", table("LINUX_CHASSIS", &g("chassis_type"))), ("主板", cj(&["board_vendor", "board_name", "board_version"])), ("BIOS", cj(&["bios_vendor", "bios_version"])),
        ("BIOS 日期", g("bios_date")), ("操作系统", or(&[r("PRETTY_NAME"), r("NAME")])), ("内核", t(&os["kernel"])), ("架构", t(&os["arch"])), ("桌面环境", join(&[t(&os["desktop"]), t(&os["session"])], " · ")), ("计算机名", t(&os["host"]))])]));

    let lc = Value::Object(kv(str_of(d, "lscpu")));
    let ci = Value::Object(kv(rx!(r"\n\s*\n").split(str_of(d, "cpuinfo")).next().unwrap_or("")));
    let or1 = |a: f64, b: f64| if a > 0.0 { a } else { b };
    let sockets = or1(n(&lc["Socket(s)"]), 1.0);
    let cores = or1(n(&lc["Core(s) per socket"]), n(&lc["Core(s) per cluster"])) * sockets;
    let threads = or1(n(&lc["CPU(s)"]), std::thread::available_parallelism().map(|x| x.get()).unwrap_or(1) as f64);
    let name = clean(&or(&[t(&lc["Model name"]), t(&ci["model name"]), t(&ci["Model"]), t(&ci["Hardware"])]));
    let ghz = |k: &str| if n(&lc[k]) > 0.0 { format!("{} GHz", fixed(n(&lc[k]) / 1000.0, 2)) } else { String::new() };
    let pre = |a: &str, k: &str| if truthy(&lc[k]) { format!("{a} {}", t(&lc[k])) } else { String::new() };
    cats.push(cat("cpu", "处理器", vec![item(name.clone(), if cores > 0.0 { format!("{cores} 核 {threads} 线程") } else { format!("{threads} 线程") }, vec![("型号", name), ("厂商", t(&lc["Vendor ID"])), ("架构", t(&lc["Architecture"])),
        ("物理核心", if cores > 0.0 { cores.to_string() } else { String::new() }), ("逻辑处理器", threads.to_string()), ("插槽数", if sockets > 1.0 { sockets.to_string() } else { String::new() }), ("最高频率", ghz("CPU max MHz")), ("最低频率", ghz("CPU min MHz")),
        ("一级缓存", join(&[pre("数据", "L1d cache"), pre("指令", "L1i cache")], "，")), ("二级缓存", t(&lc["L2 cache"])), ("三级缓存", t(&lc["L3 cache"])), ("虚拟化", t(&lc["Virtualization"])), ("步进", t(&lc["Stepping"]))])]));

    // 内存：总量来自 /proc/meminfo；每根内存条的信息来自 udev（systemd 249 起提供 MEMORY_DEVICE_*）
    let total = rx!(r"(?m)^MemTotal:\s+(\d+)").captures(str_of(d, "meminfo")).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(0.0) * 1024.0;
    let um = Value::Object(kv(&str_of(d, "udevmem").replace('=', ":")));
    let mut mods = vec![];
    for i in 0..64 {
        let g = |k: &str| t(&um[format!("MEMORY_DEVICE_{i}_{k}")]);
        let size: f64 = g("SIZE").parse().unwrap_or(0.0);
        if size > 0.0 { mods.push((size, g("TYPE"), or(&[g("CONFIGURED_SPEED_MTS"), g("SPEED_MTS")]), g("MANUFACTURER"), g("PART_NUMBER"), or(&[g("LOCATOR"), g("BANK_LOCATOR")]), g("FORM_FACTOR"), g("SERIAL_NUMBER"))); }
    }
    let mt = if mods.is_empty() { total } else { mods.iter().map(|m| m.0).sum() };
    let m0 = mods.first().map(|m| (m.1.clone(), suf(m.2.clone(), " MT/s"))).unwrap_or_default();
    let mut items = vec![item(format!("{}{}", mem_size(mt), if m0.0.is_empty() { String::new() } else { format!(" {}", m0.0) }), if mods.is_empty() { String::new() } else { format!("{} 根内存条", mods.len()) }, vec![("总容量", mem_size(mt)), ("系统可用", mem_size(total)), ("类型", m0.0), ("频率", m0.1),
        ("内存条数量", if mods.is_empty() { String::new() } else { mods.len().to_string() })])];
    let known = |x: &str| Some(clean(x)).filter(|v| !v.eq_ignore_ascii_case("unknown")).unwrap_or_default();
    for m in &mods {
        items.push(item(or(&[join(&[known(&m.3), known(&m.4)], " "), "内存条".into()]), m.5.clone(), vec![("容量", mem_size(m.0)), ("类型", m.1.clone()), ("频率", suf(m.2.clone(), " MT/s")), ("制造商", m.3.clone()), ("型号", m.4.clone()), ("插槽", m.5.clone()), ("规格", m.6.clone()), ("序列号", m.7.clone())]));
    }
    cats.push(cat("memory", "内存", items));

    // 显卡
    let pci = parse_lspci(str_of(d, "lspci"));
    let nv: Vec<Vec<String>> = str_of(d, "nvidia").lines().filter(|l| l.contains(',')).map(|l| l.split(',').map(|x| x.trim().to_string()).collect()).collect();
    let cards = arr(&d["drm"]["cards"]);
    cats.push(cat("gpu", "显卡", pci.iter().filter(|x| rx!("(?i)VGA|3D controller|Display controller").is_match(str_of(x, "Class"))).map(|g| {
        let slot = str_of(g, "Slot").to_lowercase();
        let nr = nv.iter().find(|r| r[0].to_lowercase().ends_with(slot.trim_start_matches("0000:")));
        let card = cards.iter().find(|c| str_of(c, "slot").to_lowercase() == slot);
        let at = |i: usize| nr.and_then(|r| r.get(i)).cloned().unwrap_or_default();
        let vram = if nr.is_some() { at(2).parse::<f64>().unwrap_or(0.0) * 1048576.0 } else { card.map(|c| n(&c["vram"])).unwrap_or(0.0) };
        let name = or(&[at(1), ct(&g["Device"])]);
        item(name.clone(), short_vendor(&g["Vendor"]), vec![("型号", name), ("厂商", t(&g["Vendor"])), ("显存", mem_size(vram)), ("驱动", or(&[t(&g["Driver"]), card.map(|c| t(&c["driver"])).unwrap_or_default()])), ("驱动版本", at(3)),
            ("子系统", join(&[short_vendor(&g["SVendor"]), ct(&g["SDevice"])], " ")), ("PCI 位置", t(&g["Slot"])), ("修订版本", t(&g["Rev"]))])
    }).collect()));

    // 显示器：EDID 来自 /sys/class/drm/*/edid，分辨率等来自窗口系统
    let mons = arr(&d["drm"]["mons"]);
    let mut items: Vec<Value> = mons.iter().map(|m| {
        let e = edid(str_of(m, "edid")).unwrap_or_default();
        let conn = str_of(m, "conn");
        let ty = rx!(r"-\d+$").replace(conn, "").into_owned();
        let inner = ["eDP", "LVDS", "DSI"].contains(&ty.as_str());
        let scr = displays.iter().find(|x| truthy(&x["internal"]) == inner).or_else(|| if mons.len() == 1 { displays.first() } else { None });
        let mut p = vec![("厂商", e.vendor.clone()), ("型号", e.name.clone()), ("产品代码", if e.code.is_empty() { String::new() } else { format!("{}{}", e.code, e.product) }), ("屏幕尺寸", inch(e.inches)), ("物理尺寸", e.phys()), ("接口", or(&[table("LINUX_CONN", &ty), ty.clone()]))];
        if let Some(x) = scr { p.extend(screen_props(x)); }
        p.push(("生产日期", made(&e.year.to_string(), &e.week.to_string())));
        p.push(("序列号", e.serial.clone()));
        item(or(&[e.name.clone(), format!("{} {}", e.vendor, e.product).trim().into(), conn.into()]), e.vendor.clone(), p)
    }).collect();
    if items.is_empty() { items = displays.iter().enumerate().map(|(i, x)| screen_item(i, x)).collect(); }
    cats.push(cat("display", "显示器", items));

    // 硬盘
    let blk: Value = serde_json::from_str(str_of(d, "lsblk")).unwrap_or_default();
    fn walk(v: &Value, out: &mut Vec<Value>) { for c in arr(&v["children"]) { if truthy(&c["mountpoint"]) { out.push(c.clone()); } walk(&c, out); } }
    cats.push(cat("disk", "硬盘", arr(&blk["blockdevices"]).iter().filter(|x| x["type"] == "disk" && !rx!("^(loop|ram|zram|sr|fd)").is_match(str_of(x, "name")) && n(&x["size"]) > 0.0).map(|x| {
        let (dev, model, vendor) = (str_of(x, "name"), ct(&x["model"]), ct(&x["vendor"]));
        let name = or(&[join(&[if model.to_lowercase().starts_with(&vendor.to_lowercase()) { String::new() } else { vendor }, model], " "), dev.into()]);
        let tran = str_of(x, "tran").to_lowercase();
        let ty = if dev.starts_with("nvme") { "固态硬盘（NVMe）" } else if dev.starts_with("mmcblk") { "eMMC / 存储卡" } else if n(&x["rota"]) == 1.0 { "机械硬盘（HDD）" } else { "固态硬盘（SSD）" };
        let iface = match tran.as_str() { "nvme" => "NVMe".into(), "sata" => "SATA".into(), "usb" => "USB".into(), "ata" => "ATA".into(), "sas" => "SAS".into(), "mmc" => "MMC".into(), "virtio" => "VirtIO".into(), _ if dev.starts_with("nvme") => "NVMe".to_string(), x => x.to_uppercase() };
        let mut ps = vec![];
        walk(x, &mut ps);
        let vols = ps.iter().map(|p| format!("{}{}：{}{}（{}）", t(&p["mountpoint"]), if truthy(&p["label"]) { format!(" {}", t(&p["label"])) } else { String::new() }, if p["fsavail"].is_null() { String::new() } else { format!("可用 {} / ", disk_size(n(&p["fsavail"]))) },
            disk_size(if truthy(&p["fssize"]) { n(&p["fssize"]) } else { n(&p["size"]) }), or(&[t(&p["fstype"]), "?".into()]))).collect::<Vec<_>>().join("；");
        let size = disk_size(n(&x["size"]));
        item(name, size.clone(), vec![("容量", size), ("类型", ty.into()), ("接口", iface), ("设备", format!("/dev/{dev}")), ("固件版本", t(&x["rev"])), ("序列号", t(&x["serial"])), ("分区", vols)])
    }).collect()));

    // 网卡
    let find = |v: &Value| if v["bus"] == "pci" { pci.iter().find(|p| str_of(p, "Slot").eq_ignore_ascii_case(str_of(v, "slot"))) } else { None };
    let mut nets: Vec<Value> = arr(&d["net"]["nics"]).iter().map(|x| {
        let dev = find(x);
        let model = dev.map(|p| ct(&p["Device"])).unwrap_or_else(|| or(&[t(&x["usbProduct"]), t(&x["name"])]));
        let maker = dev.map(|p| short_vendor(&p["Vendor"])).unwrap_or_else(|| t(&x["usbMaker"]));
        let sp = n(&x["speed"]);
        item(join(&[maker.clone(), model], " "), t(&x["name"]), vec![("类型", if truthy(&x["wireless"]) { "无线网卡" } else { "有线网卡" }.into()), ("接口名称", t(&x["name"])), ("厂商", maker), ("总线", t(&x["bus"]).to_uppercase()),
            ("状态", match str_of(x, "state") { "up" => "已连接".into(), "down" => "未连接".into(), y => y.to_string() }), ("当前速率", if sp >= 1000.0 { format!("{} Gbps", sp / 1000.0) } else if sp > 0.0 { format!("{sp} Mbps") } else { String::new() }),
            ("MAC 地址", t(&x["mac"])), ("IP 地址", t(&d["ips"][str_of(x, "name")])), ("驱动", t(&x["driver"]))])
    }).collect();
    nets.extend(arr(&d["net"]["bt"]).iter().map(|b| {
        let dev = find(b);
        item(or(&[dev.map(|p| ct(&p["Device"])).unwrap_or_else(|| join(&[t(&b["maker"]), t(&b["product"])], " ")), "蓝牙适配器".into()]), "蓝牙".into(), vec![("类型", "蓝牙".into()), ("厂商", dev.map(|p| short_vendor(&p["Vendor"])).unwrap_or_else(|| t(&b["maker"]))), ("设备", t(&b["name"]))])
    }));
    cats.push(cat("network", "网卡", nets));

    // 电池：energy_* 单位 µWh，charge_* 单位 µAh（乘以设计电压换算）
    if let Some(b) = arr(&d["battery"]).first() {
        let volt = n(&b["voltage_min_design"]) / 1e6;
        let mwh = |e: &str, c: &str| (if n(&b[e]) > 0.0 { n(&b[e]) / 1000.0 } else { n(&b[c]) / 1000.0 * volt }).round();
        let (design, full) = (mwh("energy_full_design", "charge_full_design"), mwh("energy_full", "charge_full"));
        let show = |x: f64| if x > 0.0 { format!("{x} mWh") } else { String::new() };
        let cap = suf(t(&b["capacity"]), "%");
        cats.push(cat("battery", "电池", vec![item(or(&[join(&[ct(&b["manufacturer"]), ct(&b["model_name"])], " "), t(&b["name"])]), cap.clone(), vec![("当前电量", cap),
            ("状态", match str_of(b, "status") { "Charging" => "正在充电".into(), "Discharging" => "使用电池".into(), "Full" => "已充满".into(), "Not charging" => "未充电".into(), x => x.to_string() }), ("设计容量", show(design)), ("满充容量", show(full)), ("健康度", pct(full, design)),
            ("循环次数", if n(&b["cycle_count"]) > 0.0 { t(&b["cycle_count"]) } else { String::new() }), ("电池类型", t(&b["technology"])), ("制造商", t(&b["manufacturer"])), ("型号", t(&b["model_name"])), ("序列号", t(&b["serial_number"]))])]));
    }
    // 声卡：/proc/asound/cards 形如「 0 [PCH            ]: HDA-Intel - HDA Intel PCH」
    cats.push(cat("audio", "声音", str_of(d, "asound").lines().filter_map(|l| rx!(r"^\s*\d+\s+\[([^\]]+)\]:\s*(\S+)\s*-\s*(.+)$").captures(l)).map(|m| item(clean(&m[3]), clean(&m[2]), vec![("名称", clean(&m[3])), ("驱动", m[2].into()), ("标识", clean(&m[1]))])).collect()));
    cats
}
