//! ক্যামেরা বাবল: স্ক্রিনের কোণে একটা ছোট, সবসময় উপরে থাকা, স্বচ্ছ উইন্ডো, যেখানে ওয়েবক্যাম দেখায়।
//!
//! মূল উইন্ডোর মতো এটা `contentProtected` নয়, তাই স্ক্রিন রেকর্ডিংয়ে বাবলটা নিজে থেকেই চলে আসে।
//! ক্যামেরা চালায় উইন্ডোর ভেতরের webview (getUserMedia)। ক্যামেরার অনুমতি শুধু এই উইন্ডোকেই
//! দেওয়া হয়, অন্য কোনো অনুমতি নয়।

use serde::{Deserialize, Serialize};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};

use crate::error::{AppError, AppResult};

pub const LABEL: &str = "camera";
/// বাবল সরানো হলে মূল উইন্ডোকে জানানো (জায়গাটা সেভ হয়, পরের বার সেখানেই খোলে)
pub const EVENT_MOVED: &str = "camera://moved";

/// স্ক্রিনের কিনারা থেকে প্রথমবারের দূরত্ব (logical px)
const MARGIN: f64 = 40.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct BubblePosition {
    /// physical pixel (মনিটরের DPI যা-ই হোক, ঠিক জায়গায় ফেরে)
    pub x: i32,
    pub y: i32,
}

/// বাবল দেখানো (না থাকলে তৈরি)। `position` না থাকলে প্রধান মনিটরের নিচে-বাঁয়ে।
/// async হতেই হবে: Windows-এ sync command থেকে উইন্ডো বানালে অ্যাপ আটকে যায় (Tauri-র জানা সমস্যা)।
#[tauri::command]
pub async fn camera_show(app: AppHandle, size: f64, position: Option<BubblePosition>) -> AppResult<()> {
    let size = size.clamp(80.0, 600.0);
    if let Some(win) = app.get_webview_window(LABEL) {
        resize_keep_bottom_left(&win, size)?;
        win.show().map_err(AppError::internal)?;
        return Ok(());
    }

    let pos = match position.filter(|p| on_some_monitor(&app, *p)) {
        Some(p) => PhysicalPosition::new(p.x, p.y),
        None => default_position(&app, size),
    };

    let win = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("camera.html".into()))
        .title("Recapture camera")
        .inner_size(size, size)
        .position(0.0, 0.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focused(false)
        // ইচ্ছা করে false: বাবলটা যেন রেকর্ডিংয়ে আসে
        .content_protected(false)
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Camera => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .build()
        .map_err(|e| AppError::new("camera_window_failed", e.to_string()))?;
    win.set_position(Position::Physical(pos))
        .map_err(AppError::internal)?;

    let app2 = app.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::Moved(p) = event {
            let _ = app2.emit_to("main", EVENT_MOVED, BubblePosition { x: p.x, y: p.y });
        }
    });
    Ok(())
}

/// বাবল বন্ধ: উইন্ডো পুরো বন্ধ হয়, তাই ক্যামেরার আলোও নিভে যায়
#[tauri::command]
pub async fn camera_hide(app: AppHandle) -> AppResult<()> {
    if let Some(win) = app.get_webview_window(LABEL) {
        win.close().map_err(AppError::internal)?;
    }
    Ok(())
}

/// রেকর্ডিং চলার সময় বাবল লুকানো/দেখানো (হটকি বা টুলবার)। উইন্ডো বন্ধ হয় না, তাই ক্যামেরা
/// চলতেই থাকে আর আবার দেখালে সাথে সাথে আসে (বন্ধ করলে ক্যামেরা চালু হতে ১-২ সেকেন্ড লাগত)।
#[tauri::command]
pub async fn camera_set_visible(app: AppHandle, visible: bool) -> AppResult<()> {
    if let Some(win) = app.get_webview_window(LABEL) {
        if !visible {
            win.hide().map_err(AppError::internal)?;
            return Ok(());
        }
        // focus কেড়ে না নিয়ে দেখানো: ব্যবহারকারী যে অ্যাপে কাজ করছেন সেখানেই থাকেন
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
            let hwnd = win.hwnd().map_err(AppError::internal)?;
            unsafe { ShowWindow(hwnd.0 as _, SW_SHOWNOACTIVATE) };
        }
        #[cfg(not(windows))]
        win.show().map_err(AppError::internal)?;
    }
    Ok(())
}

/// সাইজ বদলালে নিচে-বাঁ কোণ একই জায়গায় থাকে, যাতে বাবল স্ক্রিনের বাইরে চলে না যায়
fn resize_keep_bottom_left(win: &tauri::WebviewWindow, size: f64) -> AppResult<()> {
    let scale = win.scale_factor().map_err(AppError::internal)?;
    let old_pos = win.outer_position().map_err(AppError::internal)?;
    let old_size = win.outer_size().map_err(AppError::internal)?;
    let new_px = (size * scale).round() as i32;
    if new_px == old_size.height as i32 {
        return Ok(());
    }
    win.set_size(Size::Logical(LogicalSize::new(size, size)))
        .map_err(AppError::internal)?;
    let y = old_pos.y + old_size.height as i32 - new_px;
    win.set_position(Position::Physical(PhysicalPosition::new(old_pos.x, y)))
        .map_err(AppError::internal)
}

fn default_position(app: &AppHandle, size: f64) -> PhysicalPosition<i32> {
    let Some(m) = app.primary_monitor().ok().flatten() else {
        return PhysicalPosition::new(40, 600);
    };
    let scale = m.scale_factor();
    let area = m.work_area();
    let margin = (MARGIN * scale) as i32;
    let px = (size * scale) as i32;
    PhysicalPosition::new(
        area.position.x + margin,
        area.position.y + area.size.height as i32 - px - margin,
    )
}

/// আগের জায়গাটা এখনো কোনো মনিটরে আছে কিনা (মনিটর খুলে ফেললে বাবল যেন অদৃশ্য জায়গায় না খোলে)
fn on_some_monitor(app: &AppHandle, p: BubblePosition) -> bool {
    app.available_monitors()
        .map(|ms| {
            ms.iter().any(|m| {
                let (pos, size) = (m.position(), m.size());
                p.x >= pos.x
                    && p.y >= pos.y
                    && p.x < pos.x + size.width as i32 - 40
                    && p.y < pos.y + size.height as i32 - 40
            })
        })
        .unwrap_or(false)
}
