fn main() {
    // 版本号只在 package.json 里维护
    println!("cargo:rerun-if-changed=../package.json");
    let p: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("../package.json").expect("package.json")).expect("package.json");
    // AITOOLS_BUILD_VERSION：只用于测试更新（同一份代码编译出两个版本）
    println!("cargo:rerun-if-env-changed=AITOOLS_BUILD_VERSION");
    let v = std::env::var("AITOOLS_BUILD_VERSION").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| p["version"].as_str().expect("version").into());
    println!("cargo:rustc-env=AITOOLS_VERSION={v}");
    println!("cargo:rustc-env=AITOOLS_QUICK_SHELL={}", p["quickShell"].as_u64().expect("quickShell"));
    tauri_build::build()
}
