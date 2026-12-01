//! কী রেকর্ড হবে: খোলা উইন্ডোর তালিকা, আর মাউস দিয়ে স্ক্রিনের অংশ বেছে নেওয়া।
//!
//! অংশ বেছে নেওয়া: যে মনিটরে মাউস আছে, তার উপরে একটা স্বচ্ছ পর্দা (`area.html`)। ব্যবহারকারী
//! টেনে আয়তক্ষেত্র আঁকে, পর্দা সেটা CSS px-এ পাঠায়, এখানে physical pixel-এ বদলে মূল উইন্ডোকে
//! জানানো হয়। রেকর্ডিংয়ের সময় ওই অংশের চারপাশে একটা পাতলা ফ্রেম থাকে (মাউস ভেদ করে যায়,
//! আর `contentProtected`, তাই ভিডিওতে আসে না)।

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl,
    WebviewWindowBuilder,
};

use crate::error::{AppError, AppResult};

const PICKER: &str = "area";
const FRAME: &str = "areaframe";
/// বেছে নেওয়া অংশ মূল উইন্ডোকে জানানো
const EVENT_SELECTED: &str = "area://selected";
/// ফ্রেমের পুরুত্ব (physical px), অংশের ঠিক বাইরে
const FRAME_PX: i32 = 3;

/// রেকর্ডের জন্য একটা খোলা উইন্ডো
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub hwnd: u64,
    pub title: String,
    /// প্রোগ্রামের নাম, যেমন "chrome"
    pub app: String,
    pub width: u32,
    pub height: u32,
    pub minimized: bool,
}

/// স্ক্রিনের অংশ, virtual desktop-এর physical pixel-এ
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// পর্দা থেকে আসা আয়তক্ষেত্র (CSS px, পর্দার উইন্ডোর ভেতরে)
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct CssRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// রেকর্ড করা যায় এমন উইন্ডোগুলো: দেখা যায়, নাম আছে, অ্যাপের নিজের নয়
#[tauri::command]
pub fn list_windows() -> Vec<WindowInfo> {
    win::list().into_iter().filter(|w| w.app != "recapture").collect()
}

/// উইন্ডোটা এখনো আছে কিনা (নেই = বন্ধ হয়ে গেছে)
#[tauri::command]
pub fn window_info(hwnd: u64) -> Option<WindowInfo> {
    win::info(hwnd)
}

/// minimize করা থাকলে আগের মাপে ফেরানো (minimize অবস্থায় Windows নতুন ছবি দেয় না)
#[tauri::command]
pub fn restore_window(hwnd: u64) {
    win::restore(hwnd);
}

/// যে মনিটরে মাউস আছে, তার উপরে অংশ বাছাইয়ের পর্দা খোলা
#[tauri::command]
pub async fn area_select_open(app: AppHandle) -> AppResult<()> {
    if let Some(w) = app.get_webview_window(PICKER) {
        let _ = w.set_focus();
        return Ok(());
    }
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or_else(|| AppError::new("area_failed", "no monitor"))?;

    let win = WebviewWindowBuilder::new(&app, PICKER, WebviewUrl::App("area.html".into()))
        .title("Recapture: select area")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(true)
        .visible(false)
        // বাছাইয়ের পর্দা নিজে কখনো রেকর্ডিংয়ে আসবে না
        .content_protected(true)
        .build()
        .map_err(|e| AppError::new("area_failed", e.to_string()))?;
    win.set_position(Position::Physical(*monitor.position()))
        .map_err(AppError::internal)?;
    win.set_size(Size::Physical(*monitor.size()))
        .map_err(AppError::internal)?;
    win.show().map_err(AppError::internal)?;
    let _ = win.set_focus();
    Ok(())
}

/// পর্দা থেকে: অংশ বেছে নেওয়া শেষ (CSS px) → physical px-এ বদলে মূল উইন্ডোকে জানানো
#[tauri::command]
pub async fn area_select_done(app: AppHandle, rect: CssRect) -> AppResult<Rect> {
    let win = app
        .get_webview_window(PICKER)
        .ok_or_else(|| AppError::new("area_failed", "picker closed"))?;
    let scale = win.scale_factor().map_err(AppError::internal)?;
    let origin = win.inner_position().map_err(AppError::internal)?;
    let area = even_rect(Rect {
        x: origin.x + (rect.x * scale).round() as i32,
        y: origin.y + (rect.y * scale).round() as i32,
        width: (rect.width * scale).round().max(0.0) as u32,
        height: (rect.height * scale).round().max(0.0) as u32,
    });
    let _ = win.close();
    if area.width < MIN_SIDE || area.height < MIN_SIDE {
        return Err(AppError::new("area_too_small", format!("{}x{}", area.width, area.height)));
    }
    let _ = app.emit_to("main", EVENT_SELECTED, area);
    Ok(area)
}

#[tauri::command]
pub async fn area_select_cancel(app: AppHandle) {
    if let Some(w) = app.get_webview_window(PICKER) {
        let _ = w.close();
    }
}

/// রেকর্ডিংয়ের সময় অংশের চারপাশে ফ্রেম (ভিডিওতে আসে না, মাউস ভেদ করে যায়)
#[tauri::command]
pub async fn area_frame_show(app: AppHandle, area: Rect) -> AppResult<()> {
    let pos = PhysicalPosition::new(area.x - FRAME_PX, area.y - FRAME_PX);
    let size = PhysicalSize::new(
        area.width + (FRAME_PX * 2) as u32,
        area.height + (FRAME_PX * 2) as u32,
    );
    let win = match app.get_webview_window(FRAME) {
        Some(w) => w,
        None => WebviewWindowBuilder::new(&app, FRAME, WebviewUrl::App("area.html?frame".into()))
            .title("Recapture area")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .visible(false)
            .content_protected(true)
            .build()
            .map_err(|e| AppError::new("area_failed", e.to_string()))?,
    };
    win.set_position(Position::Physical(pos)).map_err(AppError::internal)?;
    win.set_size(Size::Physical(size)).map_err(AppError::internal)?;
    win.set_ignore_cursor_events(true).map_err(AppError::internal)?;
    win.show().map_err(AppError::internal)?;
    Ok(())
}

#[tauri::command]
pub async fn area_frame_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(FRAME) {
        let _ = w.close();
    }
}

/// রেকর্ড করার সবচেয়ে ছোট অংশ
pub const MIN_SIDE: u32 = 64;

/// encoder জোড় মাপ চায়
pub fn even_rect(r: Rect) -> Rect {
    Rect {
        width: r.width & !1,
        height: r.height & !1,
        ..r
    }
}

pub fn window_exists(hwnd: u64) -> bool {
    win::exists(hwnd)
}

/// উইন্ডো স্ক্রিনের কোথায় (physical px, ছায়া ছাড়া): Windows Graphics Capture ঠিক এই অংশটাই দেয়
pub fn window_rect(hwnd: u64) -> Option<Rect> {
    win::rect(hwnd)
}

/// Windows Graphics Capture দিয়ে ফ্রেম ছাড়া (হলুদ বর্ডার ছাড়া) উইন্ডো রেকর্ড: Windows 11 থেকে
pub fn supports_window_capture() -> bool {
    win::build_number() >= 22000
}

#[cfg(windows)]
mod win {
    use super::WindowInfo;
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, ShowWindow, GWL_EXSTYLE,
        GW_OWNER, SW_RESTORE, WS_EX_TOOLWINDOW,
    };

    fn hwnd(h: u64) -> HWND {
        h as usize as HWND
    }

    pub fn exists(h: u64) -> bool {
        unsafe { IsWindow(hwnd(h)) != 0 }
    }

    pub fn restore(h: u64) {
        unsafe {
            if IsIconic(hwnd(h)) != 0 {
                ShowWindow(hwnd(h), SW_RESTORE);
            }
        }
    }

    pub fn list() -> Vec<WindowInfo> {
        let mut found: Vec<u64> = Vec::new();
        unsafe extern "system" fn each(h: HWND, data: LPARAM) -> BOOL {
            // SAFETY: data = নিচের `found`-এর ঠিকানা, EnumWindows চলা পর্যন্ত সেটা বেঁচে থাকে
            let list = unsafe { &mut *(data as *mut Vec<u64>) };
            list.push(h as usize as u64);
            1
        }
        unsafe {
            EnumWindows(Some(each), &mut found as *mut Vec<u64> as LPARAM);
        }
        found.into_iter().filter_map(info_if_recordable).collect()
    }

    pub fn info(h: u64) -> Option<WindowInfo> {
        if !exists(h) {
            return None;
        }
        Some(describe(h))
    }

    /// Alt+Tab-এ যেগুলো দেখা যায় সেগুলোই: দৃশ্যমান, নাম আছে, tool window নয়, লুকানো (cloaked) নয়
    fn info_if_recordable(h: u64) -> Option<WindowInfo> {
        unsafe {
            let w = hwnd(h);
            if IsWindowVisible(w) == 0 || GetWindowTextLengthW(w) == 0 {
                return None;
            }
            if !GetWindow(w, GW_OWNER).is_null() {
                return None;
            }
            if (GetWindowLongW(w, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW != 0 {
                return None;
            }
            let mut cloaked: u32 = 0;
            DwmGetWindowAttribute(
                w,
                DWMWA_CLOAKED as u32,
                &mut cloaked as *mut u32 as *mut c_void,
                4,
            );
            if cloaked != 0 {
                return None;
            }
        }
        let info = describe(h);
        // ছোট বা মাপহীন উইন্ডো (minimize করা হলে মাপ দেখা যায় না, তবু তালিকায় থাকে)
        if !info.minimized && (info.width < 80 || info.height < 60) {
            return None;
        }
        Some(info)
    }

    pub fn rect(h: u64) -> Option<super::Rect> {
        if !exists(h) {
            return None;
        }
        unsafe {
            let mut r: RECT = std::mem::zeroed();
            let hr = DwmGetWindowAttribute(
                hwnd(h),
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                &mut r as *mut RECT as *mut c_void,
                std::mem::size_of::<RECT>() as u32,
            );
            (hr == 0 && r.right > r.left && r.bottom > r.top).then(|| super::Rect {
                x: r.left,
                y: r.top,
                width: (r.right - r.left) as u32,
                height: (r.bottom - r.top) as u32,
            })
        }
    }

    fn describe(h: u64) -> WindowInfo {
        unsafe {
            let w = hwnd(h);
            let mut buf = [0u16; 512];
            let n = GetWindowTextW(w, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
            let title = String::from_utf16_lossy(&buf[..n]);
            let mut rect: RECT = std::mem::zeroed();
            DwmGetWindowAttribute(
                w,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                &mut rect as *mut RECT as *mut c_void,
                std::mem::size_of::<RECT>() as u32,
            );
            WindowInfo {
                hwnd: h,
                title,
                app: process_name(w),
                width: (rect.right - rect.left).max(0) as u32,
                height: (rect.bottom - rect.top).max(0) as u32,
                minimized: IsIconic(w) != 0,
            }
        }
    }

    /// প্রোগ্রামের ফাইলের নাম, ".exe" ছাড়া, ছোট হাতে
    fn process_name(w: HWND) -> String {
        unsafe {
            let mut pid = 0u32;
            GetWindowThreadProcessId(w, &mut pid);
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
            CloseHandle(process);
            if ok == 0 {
                return String::new();
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            let file = path.rsplit(['\\', '/']).next().unwrap_or("");
            file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(file).to_lowercase()
        }
    }

    pub fn build_number() -> u32 {
        use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
        use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
        unsafe {
            let mut v: OSVERSIONINFOW = std::mem::zeroed();
            v.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
            if RtlGetVersion(&mut v) == 0 {
                v.dwBuildNumber
            } else {
                0
            }
        }
    }
}

#[cfg(not(windows))]
mod win {
    use super::WindowInfo;
    pub fn exists(_: u64) -> bool {
        false
    }
    pub fn restore(_: u64) {}
    pub fn list() -> Vec<WindowInfo> {
        Vec::new()
    }
    pub fn info(_: u64) -> Option<WindowInfo> {
        None
    }
    pub fn rect(_: u64) -> Option<super::Rect> {
        None
    }
    pub fn build_number() -> u32 {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn even_rect_rounds_down() {
        let r = even_rect(Rect { x: 5, y: 7, width: 641, height: 361 });
        assert_eq!((r.x, r.y, r.width, r.height), (5, 7, 640, 360));
    }
}
