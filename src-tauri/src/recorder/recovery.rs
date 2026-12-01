//! ক্র্যাশের পর রেকর্ডিং ফিরিয়ে আনা।
//!
//! অ্যাপ হঠাৎ বন্ধ হলে (ক্র্যাশ, বিদ্যুৎ চলে যাওয়া, Task Manager থেকে বন্ধ) FFmpeg-ও বন্ধ হয়,
//! কিন্তু সেশন ফোল্ডারে MPEG-TS সেগমেন্টগুলো থেকে যায়। পরের বার অ্যাপ খুললে
//! এগুলো খুঁজে বের করে জোড়া লাগিয়ে MP4 বানানোর প্রস্তাব দেওয়া হয়।

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, State};

use super::commands::{default_output_path, RecorderState, RecordingResult};
use super::{ffmpeg, session};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recoverable {
    pub id: String,
    /// রেকর্ডিং কখন শুরু হয়েছিল (RFC 3339); session.json না থাকলে None
    pub started_at: Option<String>,
    pub segments: usize,
    pub size_bytes: u64,
}

/// রেকর্ডিং শুরু হচ্ছে বা চলছে এমন ফোল্ডার কখনো "হারানো" ধরা হয় না
fn is_in_use(state: &RecorderState, dir: &Path) -> bool {
    state.active_session_dir().is_some_and(|a| a == dir)
}

/// সেশন ID শুধু অঙ্ক আর '-' (যেমন `20261123-162520-123`), তাই `..` দিয়ে অন্য ফোল্ডারে যাওয়া যায় না
fn session_dir(app: &AppHandle, state: &RecorderState, id: &str) -> AppResult<PathBuf> {
    let valid = !id.is_empty() && id.chars().all(|c| c.is_ascii_digit() || c == '-');
    let dir = session::sessions_root(app)?.join(id);
    if !valid || !dir.is_dir() || is_in_use(state, &dir) {
        return Err(AppError::new("session_not_found", id.to_string()));
    }
    Ok(dir)
}

#[tauri::command]
pub fn list_recoverable(app: AppHandle, state: State<'_, RecorderState>) -> AppResult<Vec<Recoverable>> {
    // রেকর্ডিং শুরু হওয়ার মাঝপথে নতুন ফোল্ডারটা সেশন হিসেবে দেখা যেত
    if state.is_busy() {
        return Ok(Vec::new());
    }
    let root = session::sessions_root(&app)?;
    let mut dirs: Vec<PathBuf> = fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();

    let mut found = Vec::new();
    for dir in dirs {
        if is_in_use(&state, &dir) {
            continue;
        }
        let segments = session::segment_files(&dir);
        if segments.is_empty() {
            // কিছুই রেকর্ড হয়নি (যেমন শুরুতেই ব্যর্থ), রাখার কিছু নেই
            let _ = fs::remove_dir_all(&dir);
            continue;
        }
        let Some(id) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        found.push(Recoverable {
            id,
            started_at: session::read_info(&dir).map(|i| i.started_at),
            size_bytes: segments
                .iter()
                .filter_map(|p| fs::metadata(p).ok())
                .map(|m| m.len())
                .sum(),
            segments: segments.len(),
        });
    }
    Ok(found)
}

/// সেগমেন্টগুলো জোড়া লাগিয়ে MP4। আগের সেভ ফোল্ডারে লেখা না গেলে ডিফল্ট ফোল্ডারে।
/// সফল হলে সেশন ফোল্ডার মুছে যায়, আর ফাইলটা "শেষ রেকর্ডিং" হয় (তাই speed বদলানো যায়)।
#[tauri::command]
pub async fn recover_session(
    app: AppHandle,
    state: State<'_, RecorderState>,
    id: String,
) -> AppResult<RecordingResult> {
    let dir = session_dir(&app, &state, &id)?;
    let info = session::read_info(&dir);
    let fallback_dir = default_output_path(&app)?;

    let (output, segments) = tauri::async_runtime::spawn_blocking({
        let dir = dir.clone();
        let info = info.clone();
        move || recover(&dir, info.as_ref(), &fallback_dir, &id)
    })
    .await
    .map_err(AppError::internal)??;

    let duration_ms = ffmpeg::probe_duration_ms(&output).unwrap_or(0);
    let _ = fs::remove_dir_all(&dir);
    state.set_last(output.clone(), duration_ms);

    let mut result = super::commands::result_for(&output, duration_ms);
    result.segments = segments;
    result.unexpected_stop = true;
    Ok(result)
}

fn recover(
    dir: &Path,
    info: Option<&session::SessionInfo>,
    fallback_dir: &Path,
    id: &str,
) -> AppResult<(PathBuf, usize)> {
    let segments = session::segment_files(dir);
    if segments.is_empty() {
        return Err(AppError::new("no_segments", ""));
    }

    let wanted_dir = info.and_then(|i| i.output_path.parent().map(Path::to_path_buf));
    let out_dir = match wanted_dir {
        Some(d) if session::ensure_writable(&d).is_ok() => d,
        _ => {
            session::ensure_writable(fallback_dir)?;
            fallback_dir.to_path_buf()
        }
    };
    let base = info
        .and_then(|i| i.output_path.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .unwrap_or_else(|| format!("Recording {id}"));
    let output = session::unique_output_path(&out_dir, &base);

    // fps বদলের সময় দুবার রেকর্ড হওয়া অংশ বাদ (session.rs)
    let parts = |segs: &[PathBuf]| session::concat_parts(dir, segs, |_, p| p.to_path_buf());
    match session::concat_to_mp4(dir, &parts(&segments), &output) {
        Ok(()) => Ok((output, segments.len())),
        // বিদ্যুৎ চলে গেলে শেষ সেগমেন্ট নষ্ট হতে পারে: সেটা বাদ দিয়ে বাকিগুলো বাঁচানো
        Err(_) if segments.len() > 1 => {
            let good = &segments[..segments.len() - 1];
            session::concat_to_mp4(dir, &parts(good), &output)?;
            Ok((output, good.len()))
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub fn discard_session(app: AppHandle, state: State<'_, RecorderState>, id: String) -> AppResult<()> {
    let dir = session_dir(&app, &state, &id)?;
    fs::remove_dir_all(&dir).map_err(|e| AppError::new("delete_failed", e.to_string()))
}
