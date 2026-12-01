//! লাইব্রেরি (রোডম্যাপ ধাপ ১০): আগের রেকর্ডিংগুলোর তালিকা, থাম্বনেইল, প্রিভিউ,
//! নাম বদলানো আর মুছে ফেলা।
//!
//! পারফরম্যান্সের নিয়ম: তালিকা দেখাতে কোনো ভিডিও পড়া হয় না (শুধু ফাইলের নাম, সাইজ, তারিখ),
//! তাই ফোল্ডারে ৫০০টা ভিডিও থাকলেও তালিকা সাথে সাথেই আসে। দৈর্ঘ্য আর থাম্বনেইল পরে,
//! একটা একটা করে আনা হয় আর ডিস্কে জমা থাকে, তাই দ্বিতীয়বার আর FFmpeg চালাতে হয় না।

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::recorder::ffmpeg;

/// লাইব্রেরিতে যে ধরনের ফাইল দেখানো হয় (অ্যাপ এগুলোই বানায়)
const VIDEO_EXTS: [&str; 3] = ["mp4", "mkv", "mov"];
/// একবারে সর্বোচ্চ কতগুলো (খুব বড় ফোল্ডারেও UI হালকা থাকে)
const MAX_FILES: usize = 500;
/// থাম্বনেইলের প্রস্থ (px); উচ্চতা অনুপাত মেনে
const THUMB_WIDTH: u32 = 320;
/// থাম্বনেইল তৈরির সময়সীমা
const THUMB_TIMEOUT: Duration = Duration::from_secs(20);
/// ফাইলের নামে এই অক্ষরগুলো Windows-এ চলে না
const BAD_NAME_CHARS: [char; 9] = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFile {
    pub path: String,
    /// extension ছাড়া নাম (নাম বদলানোর ঘরে এটাই বসে)
    pub name: String,
    pub ext: String,
    pub size_bytes: u64,
    /// কখন তৈরি/শেষ লেখা হয়েছে (Unix ms); না জানা গেলে 0
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    pub duration_ms: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// ছোট ছবি, সরাসরি `<img src>`-এ বসানোর মতো (data URL); না পেলে null
    pub thumb: Option<String>,
}

// ---------------------------------------------------------------- commands

/// ফোল্ডারের ভিডিওগুলো, নতুনটা আগে। ফোল্ডার না থাকলে খালি তালিকা (সমস্যা নয়)।
#[tauri::command]
pub async fn list_recordings(dir: String) -> AppResult<Vec<RecordingFile>> {
    tauri::async_runtime::spawn_blocking(move || scan_dir(Path::new(&dir)))
        .await
        .map_err(AppError::internal)
}

/// একটা ভিডিওর দৈর্ঘ্য, মাপ আর থাম্বনেইল। দ্বিতীয়বার চাইলে ডিস্কের cache থেকেই আসে।
#[tauri::command]
pub async fn recording_info(app: AppHandle, path: String) -> AppResult<RecordingInfo> {
    let dir = thumb_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || info_cached(&dir, Path::new(&path)))
        .await
        .map_err(AppError::internal)?
}

/// নাম বদলানো (একই ফোল্ডারে, extension একই থাকে)। নতুন পথ ফেরত দেয়।
#[tauri::command]
pub async fn rename_recording(app: AppHandle, path: String, name: String) -> AppResult<String> {
    let dir = thumb_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let src = PathBuf::from(&path);
        let parent = src
            .parent()
            .ok_or_else(|| AppError::new("rename_failed", "no parent folder"))?;
        let clean = clean_name(&name).ok_or_else(|| AppError::new("bad_name", name.clone()))?;
        let ext = src.extension().map(|e| e.to_string_lossy().into_owned());
        let mut dest = parent.join(&clean);
        if let Some(ext) = &ext {
            dest.set_extension(ext);
        }
        if dest == src {
            return Ok(path);
        }
        if dest.exists() {
            return Err(AppError::new("name_taken", clean));
        }
        fs::rename(&src, &dest).map_err(|e| AppError::new("rename_failed", e.to_string()))?;
        // থাম্বনেইল পথ+সাইজ+তারিখ দিয়ে জমানো, তাই পুরনো নামেরটা আর কোনোদিন মিলবে না।
        // ভুল ছবি দেখানোর ভয় নেই; শুধু জমে থাকা পুরনোগুলো সরিয়ে জায়গা ছাড়া হয়।
        trim_cache(&dir);
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(AppError::internal)?
}

/// Recycle Bin-এ পাঠানো, একেবারে মুছে ফেলা নয় — ভুল করে চাপলেও ভিডিও ফিরিয়ে আনা যায়।
#[tauri::command]
pub async fn delete_recording(app: AppHandle, path: String) -> AppResult<()> {
    let dir = thumb_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = PathBuf::from(&path);
        if !file.is_file() {
            return Err(AppError::new("file_not_found", path));
        }
        recycle(&file)?;
        trim_cache(&dir);
        Ok(())
    })
    .await
    .map_err(AppError::internal)?
}

/// অ্যাপের ভেতরে ভিডিও চালানোর আগে এই ফাইলটাকে অনুমতি দেওয়া।
/// পুরো ডিস্ক নয়, শুধু যেটা ব্যবহারকারী নিজে প্রিভিউ করতে চেয়েছেন।
#[tauri::command]
pub fn allow_preview(app: AppHandle, path: String) -> AppResult<()> {
    let file = PathBuf::from(&path);
    if !file.is_file() {
        return Err(AppError::new("file_not_found", path));
    }
    app.asset_protocol_scope()
        .allow_file(&file)
        .map_err(|e| AppError::new("preview_failed", e.to_string()))
}

// ---------------------------------------------------------------- listing

fn scan_dir(dir: &Path) -> Vec<RecordingFile> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<RecordingFile> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let ext = path.extension()?.to_string_lossy().to_lowercase();
            if !VIDEO_EXTS.contains(&ext.as_str()) {
                return None;
            }
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some(RecordingFile {
                name: path.file_stem()?.to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
                ext,
                size_bytes: meta.len(),
                modified_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
            })
        })
        .collect();
    files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.name.cmp(&b.name)));
    files.truncate(MAX_FILES);
    files
}

/// নাম থেকে Windows-এ না চলা অক্ষর বাদ; খালি হয়ে গেলে None
pub fn clean_name(name: &str) -> Option<String> {
    let cleaned: String = name
        .chars()
        .filter(|c| !BAD_NAME_CHARS.contains(c) && !c.is_control())
        .collect();
    // শেষে স্পেস বা ডট থাকলে Windows ফাইলটা খুলতে পারে না
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    (!cleaned.is_empty() && cleaned.len() <= 120).then_some(cleaned)
}

// ---------------------------------------------------------------- thumbnails

fn thumb_dir(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(AppError::internal)?
        .join("thumbs");
    fs::create_dir_all(&dir).map_err(|e| AppError::new("session_dir_failed", e.to_string()))?;
    Ok(dir)
}

/// cache-এর নাম: পথ+সাইজ+তারিখের hash, আর তার সাথে দৈর্ঘ্য ও মাপ।
/// ফলে আলাদা কোনো তালিকা-ফাইল রাখতে হয় না; ফাইলের নামেই সব তথ্য আছে।
fn cache_key(path: &Path, size: u64, modified_ms: u64) -> String {
    let mut hash = Sha256::new();
    hash.update(path.to_string_lossy().to_lowercase().as_bytes());
    hash.update(size.to_le_bytes());
    hash.update(modified_ms.to_le_bytes());
    hex16(&hash.finalize())
}

fn hex16(bytes: &[u8]) -> String {
    bytes.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn info_cached(dir: &Path, path: &Path) -> AppResult<RecordingInfo> {
    let meta = fs::metadata(path).map_err(|e| AppError::new("file_not_found", e.to_string()))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let key = cache_key(path, meta.len(), modified_ms);

    if let Some(info) = read_cache(dir, &key) {
        return Ok(info);
    }
    let (probe, bytes) = make_thumb(dir, path, &key)?;
    Ok(RecordingInfo {
        duration_ms: probe.duration_ms,
        width: probe.width,
        height: probe.height,
        thumb: bytes.map(data_url),
    })
}

/// cache ফাইলের নাম: `<key>_<durationMs>_<w>x<h>.jpg`
fn read_cache(dir: &Path, key: &str) -> Option<RecordingInfo> {
    let entry = fs::read_dir(dir).ok()?.flatten().find(|e| {
        e.file_name()
            .to_string_lossy()
            .starts_with(&format!("{key}_"))
    })?;
    let file = entry.path();
    let name = file.file_stem()?.to_string_lossy().into_owned();
    let mut parts = name.split('_').skip(1);
    let duration_ms = parts.next()?.parse::<u64>().ok();
    let (w, h) = parts.next()?.split_once('x')?;
    let bytes = fs::read(&file).ok();
    Some(RecordingInfo {
        duration_ms,
        width: w.parse().ok(),
        height: h.parse().ok(),
        thumb: bytes.filter(|b| !b.is_empty()).map(data_url),
    })
}

fn data_url(bytes: Vec<u8>) -> String {
    format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

struct Probe {
    duration_ms: Option<u64>,
    width: Option<u32>,
    height: Option<u32>,
}

/// একবার FFmpeg চালিয়েই তিনটে কাজ: দৈর্ঘ্য, মাপ (stderr থেকে) আর থাম্বনেইল ছবি।
fn make_thumb(dir: &Path, path: &Path, key: &str) -> AppResult<(Probe, Option<Vec<u8>>)> {
    let out = dir.join(format!("{key}.tmp.jpg"));
    let mut probe = run_thumb(path, &out, 1.0)?;
    // ১ সেকেন্ডের চেয়ে ছোট ভিডিওতে ওই জায়গায় কোনো ফ্রেম নেই: একেবারে শুরু থেকে
    if !out.is_file() {
        probe = run_thumb(path, &out, 0.0)?;
    }
    let bytes = fs::read(&out).ok().filter(|b| !b.is_empty());
    let _ = fs::remove_file(&out);

    // পরের বার যেন FFmpeg চালাতে না হয়
    let final_name = format!(
        "{key}_{}_{}x{}.jpg",
        probe.duration_ms.unwrap_or(0),
        probe.width.unwrap_or(0),
        probe.height.unwrap_or(0)
    );
    if let Some(bytes) = &bytes {
        let _ = fs::write(dir.join(&final_name), bytes);
    } else {
        // ছবি না পেলেও দৈর্ঘ্যটুকু জমা থাকুক (খালি ফাইল)
        let _ = fs::write(dir.join(&final_name), []);
    }
    Ok((probe, bytes))
}

fn run_thumb(path: &Path, out: &Path, seek: f64) -> AppResult<Probe> {
    let args: Vec<String> = vec![
        "-y".into(),
        "-ss".into(),
        format!("{seek}"),
        "-i".into(),
        path.to_string_lossy().into_owned(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        format!("scale={THUMB_WIDTH}:-2"),
        "-q:v".into(),
        "6".into(),
        out.to_string_lossy().into_owned(),
    ];
    // থাম্বনেইল পেছনের কাজ: ব্যবহারকারীর রেকর্ডিং বা অন্য অ্যাপ যেন ধীর না হয়
    let output = ffmpeg::run_with(ffmpeg::background_command()?, &args, THUMB_TIMEOUT)?;
    let size = ffmpeg::parse_video_size(&output.stderr);
    Ok(Probe {
        duration_ms: ffmpeg::parse_duration_ms(&output.stderr),
        width: size.map(|s| s.0),
        height: size.map(|s| s.1),
    })
}

/// cache বেশি বড় হলে পুরনো থাম্বনেইলগুলো বাদ (সর্বোচ্চ MAX_FILES-টা)
fn trim_cache(dir: &Path) {
    let mut files: Vec<(u64, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let at = meta
                .modified()
                .unwrap_or(SystemTime::UNIX_EPOCH)
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            Some((at, e.path()))
        })
        .collect();
    if files.len() <= MAX_FILES {
        return;
    }
    files.sort_by_key(|(at, _)| *at);
    for (_, path) in files.iter().take(files.len() - MAX_FILES) {
        let _ = fs::remove_file(path);
    }
}

// ---------------------------------------------------------------- recycle bin

#[cfg(windows)]
fn recycle(path: &Path) -> AppResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    // SHFileOperation-এর নিয়ম: তালিকার শেষে দুটো শূন্য
    let mut from: Vec<u16> = path.as_os_str().encode_wide().collect();
    from.push(0);
    from.push(0);

    let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    op.wFunc = FO_DELETE as u32;
    op.pFrom = from.as_ptr();
    op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16;
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.fAnyOperationsAborted != 0 {
        return Err(AppError::new("delete_failed", format!("code {code}")));
    }
    Ok(())
}

#[cfg(not(windows))]
fn recycle(path: &Path) -> AppResult<()> {
    fs::remove_file(path).map_err(|e| AppError::new("delete_failed", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_file_names() {
        assert_eq!(clean_name("আমার ভিডিও"), Some("আমার ভিডিও".into()));
        assert_eq!(clean_name("a/b:c*d"), Some("abcd".into()));
        assert_eq!(clean_name("  trailing dots... "), Some("trailing dots".into()));
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name("///"), None);
        assert_eq!(clean_name(&"x".repeat(200)), None);
    }

    #[test]
    fn cache_key_changes_with_the_file() {
        let p = Path::new("C:/x/a.mp4");
        let base = cache_key(p, 10, 100);
        assert_eq!(base.len(), 16);
        assert_eq!(base, cache_key(Path::new("C:/X/A.mp4"), 10, 100)); // Windows-এ নামের ছোট-বড় একই
        assert_ne!(base, cache_key(p, 11, 100));
        assert_ne!(base, cache_key(p, 10, 101));
    }

    #[test]
    fn reads_cache_file_name() {
        let dir = std::env::temp_dir().join(format!("recapture-thumbs-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        fs::write(dir.join("abc123_45000_320x180.jpg"), b"jpeg-bytes").unwrap();
        let info = read_cache(&dir, "abc123").expect("cache hit");
        assert_eq!(info.duration_ms, Some(45_000));
        assert_eq!((info.width, info.height), (Some(320), Some(180)));
        assert!(info.thumb.unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(read_cache(&dir, "nope").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_cache_file_means_no_picture() {
        let dir = std::env::temp_dir().join(format!("recapture-thumbs2-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        fs::write(dir.join("k_0_0x0.jpg"), []).unwrap();
        let info = read_cache(&dir, "k").expect("cache hit");
        assert_eq!(info.duration_ms, Some(0));
        assert!(info.thumb.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_only_videos_newest_first() {
        let dir = std::env::temp_dir().join(format!("recapture-lib-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("old.mp4"), b"1").unwrap();
        std::thread::sleep(Duration::from_millis(30));
        fs::write(dir.join("new.mp4"), b"22").unwrap();
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        let files = scan_dir(&dir);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].name, "new");
        assert_eq!(files[0].ext, "mp4");
        assert_eq!(files[0].size_bytes, 2);
        assert_eq!(files[1].name, "old");
        assert!(scan_dir(&dir.join("missing")).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
