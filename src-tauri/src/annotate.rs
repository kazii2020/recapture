//! রেকর্ডিংয়ের সময় স্ক্রিনে আঁকা (অ্যানোটেশন)।
//!
//! দুটো উইন্ডো:
//! - `annotate`: রেকর্ড হওয়া মনিটরের উপরে পুরো স্বচ্ছ পর্দা, যেখানে আঁকা হয়। এটা ইচ্ছা করে
//!   `contentProtected` নয়, তাই আঁকাগুলো ভিডিওতে আসে। "মাউস" মোডে ক্লিক ভেদ করে নিচে চলে যায়,
//!   আঁকা থেকে যায়।
//! - `annotbar`: ছোট টুলবার (পেন, রঙ, undo…)। এটা `contentProtected`, তাই ভিডিওতে আসে না।
//!   পর্দার "owned" উইন্ডো, তাই পর্দায় ক্লিক করলেও সবসময় তার উপরে থাকে।

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, Position, Size, WebviewUrl,
    WebviewWindowBuilder,
};

use crate::error::{AppError, AppResult};
use crate::targets::Rect;

pub const CANVAS: &str = "annotate";
pub const BAR: &str = "annotbar";
const EVENT_DRAWING: &str = "annotate://drawing";
const EVENT_CLOSED: &str = "annotate://closed";

/// টুলবারের মাপ (logical px)
const BAR_W: f64 = 620.0;
const BAR_H: f64 = 54.0;

#[derive(Clone, Serialize)]
struct Drawing {
    on: bool,
}

/// আঁকার পর্দা আর টুলবার খোলা। `area` থাকলে সেই অংশের মনিটরে, নইলে প্রধান মনিটরে।
#[tauri::command]
pub async fn annotate_open(app: AppHandle, area: Option<Rect>) -> AppResult<()> {
    if app.get_webview_window(CANVAS).is_some() {
        return set_drawing(&app, true);
    }
    let monitor = pick_monitor(&app, area)?;

    let canvas = WebviewWindowBuilder::new(&app, CANVAS, WebviewUrl::App("annotate.html".into()))
        .title("Recapture drawing")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(true)
        .visible(false)
        // ইচ্ছা করে false: আঁকাগুলো যেন রেকর্ডিংয়ে আসে
        .content_protected(false)
        .build()
        .map_err(|e| AppError::new("annotate_failed", e.to_string()))?;
    canvas
        .set_position(Position::Physical(*monitor.position()))
        .map_err(AppError::internal)?;
    canvas
        .set_size(Size::Physical(*monitor.size()))
        .map_err(AppError::internal)?;
    canvas.show().map_err(AppError::internal)?;

    // টুলবার: মনিটরের উপরের মাঝখানে
    let scale = monitor.scale_factor();
    let mon_pos = monitor.position().to_logical::<f64>(scale);
    let mon_size = monitor.size().to_logical::<f64>(scale);
    let bar = WebviewWindowBuilder::new(&app, BAR, WebviewUrl::App("annotate.html?bar".into()))
        .title("Recapture drawing tools")
        .parent(&canvas)
        .map_err(|e| AppError::new("annotate_failed", e.to_string()))?
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        // টুলবার নিজে কখনো ভিডিওতে আসবে না
        .content_protected(true)
        .inner_size(BAR_W, BAR_H)
        .build()
        .map_err(|e| AppError::new("annotate_failed", e.to_string()))?;
    bar.set_size(Size::Logical(LogicalSize::new(BAR_W, BAR_H)))
        .map_err(AppError::internal)?;
    bar.set_position(Position::Logical(LogicalPosition::new(
        mon_pos.x + (mon_size.width - BAR_W) / 2.0,
        mon_pos.y + 16.0,
    )))
    .map_err(AppError::internal)?;
    bar.show().map_err(AppError::internal)?;
    let _ = canvas.set_focus();
    Ok(())
}

/// আঁকা চালু (পর্দা মাউস ধরে) বা বন্ধ (মাউস পর্দা ভেদ করে নিচের অ্যাপে যায়, আঁকা থেকে যায়)
#[tauri::command]
pub async fn annotate_set_drawing(app: AppHandle, on: bool) -> AppResult<()> {
    set_drawing(&app, on)
}

/// সব আঁকা মুছে পর্দা আর টুলবার বন্ধ
#[tauri::command]
pub async fn annotate_close(app: AppHandle) {
    close(&app);
}

pub fn close(app: &AppHandle) {
    let had = app.get_webview_window(CANVAS).is_some();
    for label in [BAR, CANVAS] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.close();
        }
    }
    if had {
        let _ = app.emit(EVENT_CLOSED, ());
    }
}

fn set_drawing(app: &AppHandle, on: bool) -> AppResult<()> {
    let canvas = app
        .get_webview_window(CANVAS)
        .ok_or_else(|| AppError::new("annotate_failed", "not open"))?;
    canvas
        .set_ignore_cursor_events(!on)
        .map_err(AppError::internal)?;
    if on {
        let _ = canvas.set_focus();
    }
    let _ = app.emit(EVENT_DRAWING, Drawing { on });
    Ok(())
}

/// অংশ রেকর্ড হলে তার মাঝখান যে মনিটরে, নইলে প্রধান মনিটর (পুরো স্ক্রিন রেকর্ড হয় সেটাই)
fn pick_monitor(app: &AppHandle, area: Option<Rect>) -> AppResult<Monitor> {
    let from_area = area.and_then(|r| {
        let cx = r.x as f64 + r.width as f64 / 2.0;
        let cy = r.y as f64 + r.height as f64 / 2.0;
        app.monitor_from_point(cx, cy).ok().flatten()
    });
    from_area
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or_else(|| AppError::new("annotate_failed", "no monitor"))
}
