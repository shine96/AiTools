//! Windows：更新后让任务栏、桌面和开始菜单显示新图标
//!
//! Windows 按「文件路径 + 序号」缓存图标。更新时程序的路径不变，所以快捷方式和任务栏会一直显示旧图标，需要主动通知它刷新。
use crate::util::*;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use windows_sys::Win32::UI::{Shell::*, WindowsAndMessaging::*};

fn wide(p: &str) -> Vec<u16> { p.encode_utf16().chain([0]).collect() }

/// 任务栏用的是窗口的大图标；Tauri 只设置小图标，没有大图标时任务栏会使用系统缓存里的（可能是旧的）
pub fn set_taskbar_icon(hwnd: *mut core::ffi::c_void) {
    unsafe {
        let exe = windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(std::ptr::null());
        // 32512：tauri-build 写入程序图标时使用的编号
        let icon = LoadImageW(exe, 32512 as *const u16, IMAGE_ICON, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), 0);
        if !icon.is_null() { SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize); }
    }
}

/// 程序本身和指向它的快捷方式
fn paths() -> Vec<PathBuf> {
    let env = |k: &str, rest: &str| std::env::var_os(k).map(|v| PathBuf::from(v).join(rest));
    let dirs = [
        dirs::desktop_dir(),
        env("PUBLIC", "Desktop"),
        env("APPDATA", r"Microsoft\Windows\Start Menu\Programs"),
        env("ProgramData", r"Microsoft\Windows\Start Menu\Programs"),
        env("APPDATA", r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
        env("APPDATA", r"Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu"),
    ];
    let mut v: Vec<PathBuf> = std::env::current_exe().ok().into_iter().chain(crate::updater::portable()).collect();
    for p in dirs.iter().flatten().flat_map(|d| children(d)) {
        let n = p.file_name().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if n.starts_with("aitools") && n.ends_with(".lnk") { v.push(p); }
    }
    v
}

/// 图标和上次运行时不同，就通知系统刷新一次（在后台进行，不影响打开速度）
pub fn refresh_if_changed() {
    std::thread::spawn(|| {
        let id: String = Sha256::digest(include_bytes!("../icons/icon.ico")).iter().take(8).map(|b| format!("{b:02x}")).collect();
        let mark = crate::api::user_data().join("icon-id.txt");
        if std::fs::read_to_string(&mark).is_ok_and(|x| x.trim() == id) { return; }
        unsafe {
            if let Ok(exe) = std::env::current_exe() {
                let w = wide(&s(&exe));
                let i = Shell_GetCachedImageIndexW(w.as_ptr(), 0, 0);
                if i >= 0 { SHUpdateImageW(w.as_ptr(), 0, 0, i); }
            }
            for p in paths() { SHChangeNotify(SHCNE_UPDATEITEM as i32, SHCNF_PATHW | SHCNF_FLUSH, wide(&s(&p)).as_ptr().cast(), std::ptr::null()); }
        }
        // 系统自带的工具，用来重建图标缓存；32 位程序要通过 Sysnative 才能找到 64 位的 System32
        {
            use std::os::windows::process::CommandExt;
            let root = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()));
            let tool = [r"Sysnative\ie4uinit.exe", r"System32\ie4uinit.exe"].iter().map(|x| root.join(x)).find(|p| p.is_file());
            if let Some(t) = tool { let _ = std::process::Command::new(t).arg("-show").creation_flags(0x0800_0000).status(); }
        }
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST | SHCNF_FLUSH, std::ptr::null(), std::ptr::null()); }
        let _ = std::fs::create_dir_all(crate::api::user_data());
        let _ = std::fs::write(&mark, id);
    });
}
