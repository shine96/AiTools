//! 应用 / 进程图标，返回 data: URL
use crate::util::*;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::Value;
use tauri::AppHandle;

fn data_url(mime: &str, b: &[u8]) -> String { format!("data:{mime};base64,{}", B64.encode(b)) }

pub fn app_icon(app: &AppHandle, a: &Value) -> Option<String> {
    if cfg!(target_os = "linux") {
        // Linux：图标是扫描时从图标主题中找到的 png / svg 文件
        let p = str_of(a, "icon");
        let b = std::fs::read(p).ok().filter(|b| b.len() < 2 * 1024 * 1024)?;
        return Some(data_url(if p.to_lowercase().ends_with(".svg") { "image/svg+xml" } else { "image/png" }, &b));
    }
    file_icon(app, str_of(a, if cfg!(windows) { "icon" } else { "location" }))
}

/// macOS：用系统的 NSWorkspace 取图标（只能在主线程调用），缩放为 64×64 的 PNG
#[cfg(target_os = "macos")]
pub fn file_icon(app: &AppHandle, path: &str) -> Option<String> {
    if path.is_empty() || !std::path::Path::new(path).exists() { return None; }
    let (tx, rx) = std::sync::mpsc::channel();
    let p = path.to_string();
    app.run_on_main_thread(move || { let _ = tx.send(mac_png(&p)); }).ok()?;
    rx.recv_timeout(std::time::Duration::from_secs(10)).ok()?.map(|b| data_url("image/png", &b))
}
#[cfg(target_os = "macos")]
fn mac_png(path: &str) -> Option<Vec<u8>> {
    use objc2::{rc::Retained, runtime::AnyObject, class, msg_send};
    use objc2_foundation::{NSData, NSDictionary, NSPoint, NSRect, NSSize, NSString};
    unsafe {
        let ws: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
        let img: Option<Retained<AnyObject>> = msg_send![&*ws, iconForFile: &*NSString::from_str(path)];
        let img = img?;
        // 建一张 64×64 的位图，把图标画进去
        let rep: Option<Retained<AnyObject>> = {
            let a: objc2::rc::Allocated<AnyObject> = msg_send![class!(NSBitmapImageRep), alloc];
            msg_send![a, initWithBitmapDataPlanes: std::ptr::null_mut::<*mut u8>(), pixelsWide: 64isize, pixelsHigh: 64isize, bitsPerSample: 8isize, samplesPerPixel: 4isize,
                hasAlpha: true, isPlanar: false, colorSpaceName: &*NSString::from_str("NSDeviceRGBColorSpace"), bytesPerRow: 0isize, bitsPerPixel: 0isize]
        };
        let rep = rep?;
        let ctx: Option<Retained<AnyObject>> = msg_send![class!(NSGraphicsContext), graphicsContextWithBitmapImageRep: &*rep];
        let ctx = ctx?;
        let _: () = msg_send![class!(NSGraphicsContext), saveGraphicsState];
        let _: () = msg_send![class!(NSGraphicsContext), setCurrentContext: &*ctx];
        let _: () = msg_send![&*img, drawInRect: NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(64.0, 64.0))];
        let _: () = msg_send![class!(NSGraphicsContext), restoreGraphicsState];
        let props: Retained<NSDictionary> = NSDictionary::new();
        let d: Option<Retained<NSData>> = msg_send![&*rep, representationUsingType: 4usize, properties: &*props];
        d.map(|d| d.to_vec())
    }
}
/// Windows：资源管理器显示的图标（SHGetFileInfo），转成 PNG
#[cfg(windows)]
pub fn file_icon(_app: &AppHandle, path: &str) -> Option<String> {
    if path.is_empty() || !std::path::Path::new(path).exists() { return None; }
    win_png(path).map(|b| data_url("image/png", &b))
}
#[cfg(windows)]
fn win_png(path: &str) -> Option<Vec<u8>> {
    use windows_sys::Win32::{Graphics::Gdi::*, System::Com::*, UI::{Shell::*, WindowsAndMessaging::*}};
    let w: Vec<u16> = path.encode_utf16().chain([0]).collect();
    unsafe {
        let com = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) >= 0;
        let mut fi: SHFILEINFOW = std::mem::zeroed();
        SHGetFileInfoW(w.as_ptr(), 0, &mut fi, std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON);
        if com { CoUninitialize(); }
        if fi.hIcon.is_null() { return None; }
        let mut ii: ICONINFO = std::mem::zeroed();
        let ok = GetIconInfo(fi.hIcon, &mut ii) != 0;
        DestroyIcon(fi.hIcon);
        if !ok { return None; }
        let dc = GetDC(std::ptr::null_mut());
        let bits = |bmp: HBITMAP| -> Option<(u32, u32, Vec<u8>)> {
            let mut bm: BITMAP = std::mem::zeroed();
            if bmp.is_null() || GetObjectW(bmp as _, std::mem::size_of::<BITMAP>() as i32, &mut bm as *mut _ as _) == 0 { return None; }
            let mut bi: BITMAPINFO = std::mem::zeroed();
            bi.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: bm.bmWidth, biHeight: -bm.bmHeight, biPlanes: 1, biBitCount: 32, ..std::mem::zeroed() };
            let mut b = vec![0u8; (bm.bmWidth * bm.bmHeight * 4) as usize];
            (GetDIBits(dc, bmp, 0, bm.bmHeight as u32, b.as_mut_ptr() as _, &mut bi, DIB_RGB_COLORS) != 0).then_some((bm.bmWidth as u32, bm.bmHeight as u32, b))
        };
        let (color, mask) = (bits(ii.hbmColor), bits(ii.hbmMask));
        ReleaseDC(std::ptr::null_mut(), dc);
        DeleteObject(ii.hbmColor as _);
        DeleteObject(ii.hbmMask as _);
        let (w, h, mut px) = color?;
        // 老式图标没有透明通道：用掩码（白色 = 透明）
        let opaque = px.chunks(4).all(|p| p[3] == 0);
        for (i, p) in px.chunks_mut(4).enumerate() {
            p.swap(0, 2);
            if opaque { p[3] = if mask.as_ref().is_some_and(|m| m.2.get(i * 4).is_some_and(|x| *x != 0)) { 0 } else { 255 }; }
        }
        let mut out = vec![];
        let mut e = png::Encoder::new(&mut out, w, h);
        e.set_color(png::ColorType::Rgba);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().ok()?.write_image_data(&px).ok()?;
        Some(out)
    }
}
#[cfg(target_os = "linux")]
pub fn file_icon(_app: &AppHandle, _path: &str) -> Option<String> { None }
