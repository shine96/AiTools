// ---------------- Windows（由 hardware.rs 包含） ----------------
fn collect_win(on: Progress, displays: &[Value]) -> Vec<Value> {
    let w: Map<String, Value> = serde_json::from_str(include_str!("../assets/hw_win.json")).unwrap();
    let tasks = w.into_iter().map(|(k, v)| -> Task { (k, Box::new(move || serde_json::from_str(crate::winps::ps(v.as_str().unwrap_or(""), 120_000).stdout.trim()).unwrap_or(Value::Null))) }).collect();
    build_win(&gather(tasks, on), displays)
}
fn screen_props(s: &Value) -> Vec<(&'static str, String)> {
    let f = s["scaleFactor"].as_f64().unwrap_or(1.0);
    let (hz, bits) = (n(&s["displayFrequency"]), t(&s["colorDepth"]));
    vec![("当前分辨率", format!("{} × {}", (n(&s["size"]["width"]) * f).round(), (n(&s["size"]["height"]) * f).round())), ("刷新率", if hz > 0.0 { format!("{} Hz", hz.round()) } else { String::new() }),
        ("缩放", format!("{}%", (f * 100.0).round())), ("色深", if bits == "0" { String::new() } else { suf(bits, " 位") }), ("内置屏", if truthy(&s["internal"]) { "是".into() } else { String::new() })]
}
fn screen_item(i: usize, s: &Value) -> Value { item(format!("屏幕 {}{}", i + 1, if truthy(&s["internal"]) { "（内置）" } else { "" }), t(&s["label"]), screen_props(s)) }
fn onoff(v: &Value) -> String { match v { Value::Bool(true) => "已开启".into(), Value::Bool(false) => "未开启".into(), _ => String::new() } }

pub fn build_win(d: &Value, displays: &[Value]) -> Vec<Value> {
    let mut cats = vec![];
    let s = &d["system"];
    let f = |k: &str| t(&s[k]);
    cats.push(cat("system", "设备", vec![item(or(&[join(&[f("maker"), f("model")], " "), "电脑".into()]), f("family"), vec![("制造商", f("maker")), ("型号", f("model")), ("系列", f("family")), ("产品版本", f("prodVer")), ("SKU", f("sku")), ("序列号", f("serial")),
        ("主板", join(&[f("bbMaker"), f("bbProduct"), f("bbVersion")], " ")), ("BIOS", join(&[f("biosMaker"), f("biosVer")], " ")), ("BIOS 日期", f("biosDate")), ("系统", join(&[f("os"), f("osArch")], " ")),
        ("系统版本", if f("osVer").is_empty() { String::new() } else { format!("{}（内部版本 {}）", f("osVer"), f("build")) }), ("安全启动", match f("secureBoot").as_str() { "True" => "已开启", "False" => "未开启", _ => "" }.into()),
        ("TPM", if f("tpm").is_empty() { String::new() } else { format!("TPM {}", f("tpm").split(',').next().unwrap()) })])]));

    let ghz = |v: &Value| if n(v) > 0.0 { format!("{} GHz", fixed(n(v) / 1000.0, 2)) } else { String::new() };
    let cache = |v: &Value| { let x = n(v); if x == 0.0 { String::new() } else if x >= 1024.0 { format!("{} MB", x / 1024.0) } else { format!("{x} KB") } };
    cats.push(cat("cpu", "处理器", arr(&d["cpu"]).iter().map(|c| {
        let mk = match str_of(c, "maker") { "GenuineIntel" => "Intel".into(), "AuthenticAMD" => "AMD".into(), "Qualcomm Technologies Inc" => "Qualcomm".into(), x => x.to_string() };
        item(ct(&c["name"]), mk.clone(), vec![("制造商", mk), ("架构", table("CPU_ARCH", &t(&c["arch"]))), ("物理核心", t(&c["cores"])), ("逻辑处理器（线程）", t(&c["threads"])), ("基础频率", ghz(&c["maxMhz"])), ("当前频率", ghz(&c["curMhz"])),
            ("二级缓存", cache(&c["l2"])), ("三级缓存", cache(&c["l3"])), ("插槽", t(&c["socket"])), ("虚拟化", onoff(&c["virt"])), ("标识", t(&c["family"]))])
    }).collect()));

    let m = &d["memory"];
    let dimms = arr(&m["dimms"]);
    let ty0 = dimms.first().map(|x| table("MEM_TYPES", &t(&x["type"]))).unwrap_or_default();
    let mut items = vec![item(format!("{}{}", mem_size(n(&m["total"])), if ty0.is_empty() { ty0 } else { format!(" {ty0}") }), "总内存".into(), vec![("总容量", mem_size(n(&m["total"]))),
        ("已用插槽", if truthy(&m["slots"]) { format!("{} / {}", dimms.len(), t(&m["slots"])) } else { dimms.len().to_string() }), ("最大支持", mem_size(n(&m["maxKb"]) * 1024.0))])];
    let mts = |v: &Value| if truthy(v) { t(v) + " MT/s" } else { String::new() };
    for x in &dimms {
        items.push(item(or(&[join(&[t(&x["loc"]), t(&x["bank"])], " · "), "内存条".into()]), join(&[ct(&x["maker"]), ct(&x["part"])], " "), vec![("容量", mem_size(n(&x["cap"]))), ("类型", table("MEM_TYPES", &t(&x["type"]))), ("规格", table("FORM", &t(&x["form"]))),
            ("标称频率", mts(&x["speed"])), ("当前频率", mts(&x["conf"])), ("制造商", t(&x["maker"])), ("型号", t(&x["part"])), ("电压", if n(&x["volt"]) > 0.0 { format!("{} V", n(&x["volt"]) / 1000.0) } else { String::new() }), ("序列号", t(&x["serial"]))]));
    }
    cats.push(cat("memory", "内存", items));

    cats.push(cat("gpu", "显卡", arr(&d["gpu"]).iter().map(|x| {
        let (vr, ram) = (n(&x["vram"]), n(&x["ram"]));
        let vram = if vr > 0.0 { vr } else { ram.max(0.0) };
        let num = |k: &str, u: &str| if truthy(&x[k]) { t(&x[k]) + u } else { String::new() };
        item(t(&x["name"]), t(&x["maker"]), vec![("厂商", t(&x["maker"])), ("显存", if vram > 0.0 { mem_size(vram) + if vr == 0.0 && ram >= 4294967295.0 { "+" } else { "" } } else { String::new() }), ("GPU", t(&x["proc"])),
            ("当前分辨率", if truthy(&x["w"]) { format!("{} × {}", t(&x["w"]), t(&x["h"])) } else { String::new() }), ("刷新率", num("hz", " Hz")), ("色深", num("bits", " 位")), ("驱动版本", t(&x["driver"])), ("驱动日期", t(&x["driverDate"])),
            ("设备 ID", rx!("(?i)VEN_[0-9A-F]+&DEV_[0-9A-F]+").find(str_of(x, "pnp")).map(|m| m.as_str().to_string()).unwrap_or_default()), ("状态", ok_status(&x["status"], "OK"))])
    }).collect()));

    // 显示器：型号、尺寸来自 EDID（WMI），分辨率 / 刷新率 / 缩放来自系统
    let mons = arr(&d["display"]);
    let mut items: Vec<Value> = mons.iter().enumerate().map(|(i, x)| {
        let vendor = or(&[table("PNP_VENDORS", str_of(x, "maker")), t(&x["maker"])]);
        let (w, h) = (n(&x["w"]), n(&x["h"]));
        let inches = if w > 0.0 && h > 0.0 { (w * w + h * h).sqrt() / 2.54 } else { 0.0 };
        let mut p = vec![("厂商", vendor.clone()), ("型号", t(&x["name"])), ("产品代码", t(&x["code"])), ("屏幕尺寸", inch(inches)), ("物理尺寸", if w > 0.0 { format!("{w} × {h} 厘米") } else { String::new() }), ("连接方式", table("VOT", &t(&x["conn"])))];
        if mons.len() == displays.len() { p.extend(screen_props(&displays[i])); }
        p.push(("生产日期", made(&t(&x["year"]), &t(&x["week"]))));
        p.push(("序列号", t(&x["serial"])));
        item(or(&[t(&x["name"]), format!("{vendor} {}", t(&x["code"]))]), join(&[vendor, inch(inches)], " · "), p)
    }).collect();
    if items.is_empty() || mons.len() != displays.len() { items.extend(displays.iter().enumerate().map(|(i, s)| screen_item(i, s))); }
    cats.push(cat("display", "显示器", items));

    let dk = &d["disk"];
    let (pd, dd, vols) = (arr(&dk["pd"]), arr(&dk["dd"]), arr(&dk["vols"]));
    let use_pd = !pd.is_empty();
    cats.push(cat("disk", "硬盘", (if use_pd { &pd } else { &dd }).iter().map(|x| {
        let idx = n(&x[if use_pd { "id" } else { "idx" }]);
        let none = json!({});
        let w = dd.iter().find(|y| n(&y["idx"]) == idx).unwrap_or(&none);
        let vt = vols.iter().filter(|v| !v["disk"].is_null() && n(&v["disk"]) == idx).map(|v| format!("{}{}：可用 {} / {}（{}）", t(&v["id"]), if truthy(&v["label"]) { format!(" {}", t(&v["label"])) } else { String::new() }, disk_size(n(&v["free"])), disk_size(n(&v["size"])), t(&v["fs"]))).collect::<Vec<_>>().join("；");
        let size = disk_size(if truthy(&x["size"]) { n(&x["size"]) } else { n(&w["size"]) });
        let rpm = n(&x["rpm"]);
        item(clean(&or(&[t(&x["name"]), t(&x["model"]), t(&w["model"])])), size.clone(), vec![("容量", size), ("类型", or(&[table("MEDIA", &t(&x["media"])), if rpm > 0.0 { "机械硬盘（HDD）".into() } else { String::new() }])),
            ("接口", or(&[table("BUS", &t(&x["bus"])), t(&w["iface"])])), ("转速", if rpm > 0.0 && rpm < 4294967295.0 { format!("{rpm} RPM") } else { String::new() }), ("健康状态", table("HEALTH", &t(&x["health"]))),
            ("固件版本", or(&[t(&x["fw"]), t(&w["fw"])])), ("序列号", or(&[t(&x["serial"]), t(&w["serial"])])), ("分区", vt)])
    }).collect()));

    let nw = &d["network"];
    let mut nets: Vec<Value> = arr(&nw["nics"]).iter().map(|x| {
        let desc = t(&x["desc"]);
        let wifi = rx!(r"(?i)wireless|wi-?fi|802\.11|wlan|无线").is_match(&format!("{} {desc} {}", t(&x["name"]), t(&x["media"]))) || n(&x["ndis"]) == 9.0;
        let st = t(&x["status"]);
        item(or(&[desc.clone(), t(&x["name"])]), t(&x["name"]), vec![("类型", if wifi { "无线网卡" } else if desc.to_lowercase().contains("bluetooth") { "蓝牙网卡" } else { "有线网卡" }.into()), ("连接名称", t(&x["name"])), ("厂商", or(&[t(&x["provider"]), t(&x["maker"])])),
            ("状态", match st.to_lowercase().as_str() { "up" => "已连接".into(), "disconnected" | "down" => "未连接".into(), _ => st }),
            ("当前速率", if x["speed"].is_number() { let v = n(&x["speed"]); if v >= 1e9 { format!("{} Gbps", v / 1e9) } else { format!("{} Mbps", v / 1e6) } } else { t(&x["speed"]) }),
            ("MAC 地址", t(&x["mac"])), ("IP 地址", t(&x["ip"])), ("驱动版本", t(&x["driver"])), ("驱动日期", t(&x["driverDate"]).chars().take(10).collect())])
    }).collect();
    nets.extend(arr(&nw["bt"]).iter().map(|b| item(t(&b["name"]), "蓝牙".into(), vec![("类型", "蓝牙".into()), ("厂商", t(&b["maker"])), ("状态", ok_status(&b["status"], "OK"))])));
    cats.push(cat("network", "网卡", nets));

    let b = &d["battery"];
    if truthy(&b["name"]) || truthy(&b["design"]) {
        let ch = suf(t(&b["charge"]), "%");
        let mwh = |k: &str| if truthy(&b[k]) { t(&b[k]) + " mWh" } else { String::new() };
        let dev = or(&[t(&b["device"]), t(&b["name"])]);
        cats.push(cat("battery", "电池", vec![item(or(&[join(&[t(&b["maker"]), dev.clone()], " "), "电池".into()]), ch.clone(), vec![("当前电量", ch), ("设计容量", mwh("design")), ("满充容量", mwh("full")),
            ("健康度", pct(n(&b["full"]), n(&b["design"]))), ("循环次数", t(&b["cycles"])), ("制造商", t(&b["maker"])), ("型号", dev), ("序列号", t(&b["serial"]))])]));
    }
    cats.push(cat("audio", "声音", arr(&d["audio"]).iter().map(|a| item(t(&a["name"]), t(&a["maker"]), vec![("制造商", t(&a["maker"])), ("状态", ok_status(&a["status"], "OK"))])).collect()));
    cats
}
fn made(year: &str, week: &str) -> String { if year.is_empty() || year == "0" { String::new() } else { format!("{year} 年{}", if week.is_empty() || week == "0" { String::new() } else { format!("第 {week} 周") }) } }
