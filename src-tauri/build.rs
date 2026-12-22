fn main() {
    // 版本号只在 package.json 里维护
    println!("cargo:rerun-if-changed=../package.json");
    let p: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("../package.json").expect("package.json")).expect("package.json");
    println!("cargo:rustc-env=AITOOLS_VERSION={}", p["version"].as_str().expect("version"));
    tauri_build::build()
}
