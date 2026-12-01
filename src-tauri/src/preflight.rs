//! রেকর্ডের আগের চেক আর ৫ সেকেন্ডের টেস্ট (রোডম্যাপ ধাপ ৪)।
//!
//! Start চাপলে ১-২ সেকেন্ডে দেখা হয়: সেভ ফোল্ডারে লেখা যায় কিনা, ডিস্কে কত মিনিটের জায়গা,
//! ফোল্ডারটা পেনড্রাইভ/নেটওয়ার্ক/ক্লাউড-সিঙ্ক কিনা, আর মাইক Windows-এ mute বা ভলিউম শূন্য কিনা।
//! সমস্যা পেলে UI "ঠিক করুন" বাটনসহ দেখায়।
//!
//! টেস্ট রেকর্ডিং অস্থায়ী ফোল্ডারে হয়; FFmpeg দিয়ে দেখা হয় স্ক্রিন কালো কিনা আর অডিও আছে কিনা।

use std::fs;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::recorder::ffmpeg;
use crate::recorder::presets::Quality;
use crate::recorder::session;

/// এর কম জায়গা থাকলে রেকর্ডিং শুরুই হবে না (প্ল্যান: ৫০০ MB-এর কম হলে নিরাপদে বন্ধ)
const MIN_FREE_BYTES: u64 = 500 * 1024 * 1024;
/// এর কম মিনিটের জায়গা থাকলে সতর্কবার্তা
const WARN_MINUTES: u64 = 20;
const MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// জেনেশুনে চালিয়ে যাওয়া যায়
    Warning,
    /// ঠিক না করে রেকর্ড করা যাবে না
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub code: &'static str,
    pub level: Level,
    /// UI-র "ঠিক করুন" বাটন যা করবে: choose_folder, unmute_mic
    pub fix: Option<&'static str>,
    /// disk_low-এ কত মিনিট বাকি
    pub minutes: Option<u64>,
    pub detail: String,
}

impl Problem {
    fn new(code: &'static str, level: Level, fix: Option<&'static str>, detail: impl Into<String>) -> Self {
        Self {
            code,
            level,
            fix,
            minutes: None,
            detail: detail.into(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub problems: Vec<Problem>,
    /// এই কোয়ালিটিতে আনুমানিক কত মিনিট রেকর্ড করা যাবে
    pub minutes_left: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightOptions {
    pub output_dir: String,
    pub quality: Quality,
    pub mic_enabled: bool,
    pub mic_device_id: Option<String>,
}

/// প্রতি মিনিটে আনুমানিক কত MB (প্ল্যানের টেবিলের উপরের সীমা, যাতে হিসাব নিরাপদ থাকে)
fn mb_per_minute(q: Quality) -> u64 {
    match q {
        Quality::Low => 6,
        Quality::Medium => 15,
        Quality::High => 35,
    }
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub async fn preflight(app: AppHandle, options: PreflightOptions) -> AppResult<PreflightReport> {
    let sessions = session::sessions_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || run_checks(&options, &sessions))
        .await
        .map_err(AppError::internal)
}

/// মাইক unmute, আর ভলিউম খুব কম হলে ৭০%-এ তোলা
#[tauri::command]
pub async fn fix_mic(mic_device_id: Option<String>) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || mic::fix(mic_device_id.as_deref()))
        .await
        .map_err(AppError::internal)?
        .map_err(|e| AppError::new("mic_fix_failed", e))
}

/// টেস্ট রেকর্ডিংয়ের অস্থায়ী ফোল্ডার, আগের টেস্টের ফাইল মুছে খালি করা
#[tauri::command]
pub fn prepare_test_dir(app: AppHandle) -> AppResult<String> {
    let dir = test_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| AppError::new("session_dir_failed", e.to_string()))?;
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let _ = fs::remove_file(entry.path());
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// শুধু টেস্ট ফোল্ডারের ভেতরের ফাইল মোছা যায় (অন্য কোনো ফাইলে হাত পড়বে না)
#[tauri::command]
pub fn delete_test_recording(app: AppHandle, path: String) -> AppResult<()> {
    let dir = test_dir(&app)?.canonicalize().map_err(AppError::internal)?;
    let Ok(file) = PathBuf::from(&path).canonicalize() else {
        return Ok(()); // আগেই মুছে গেছে
    };
    if !file.starts_with(&dir) {
        return Err(AppError::new("file_not_found", path));
    }
    fs::remove_file(file).map_err(AppError::internal)
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingAnalysis {
    pub has_audio_stream: bool,
    /// রেকর্ড হওয়া অডিওর সবচেয়ে জোরালো অংশ (dB); -91 মানে পুরো নীরব
    pub max_volume_db: Option<f64>,
    /// কতটা সময় স্ক্রিন প্রায় কালো ছিল
    pub black_secs: f64,
    pub duration_secs: f64,
}

/// FFmpeg দিয়ে রেকর্ডিং পরীক্ষা: কালো স্ক্রিন (blackdetect) আর অডিওর জোর (volumedetect)
#[tauri::command]
pub async fn analyze_recording(path: String) -> AppResult<RecordingAnalysis> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(AppError::new("file_not_found", path));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let args: Vec<String> = [
            "-nostats", "-i", &path, "-vf", "blackdetect=d=0.3:pix_th=0.10", "-af", "volumedetect",
            "-f", "null", "-",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let out = ffmpeg::run(&args, Duration::from_secs(60))?;
        if !out.success {
            return Err(AppError::new("analyze_failed", ffmpeg::tail(&out.stderr, 6)));
        }
        Ok(parse_analysis(&out.stderr))
    })
    .await
    .map_err(AppError::internal)?
}

fn test_dir(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(AppError::internal)?
        .join("test"))
}

// ---------------------------------------------------------------- checks

fn run_checks(o: &PreflightOptions, sessions: &Path) -> PreflightReport {
    let mut problems = Vec::new();
    let out = PathBuf::from(&o.output_dir);

    // ১. ফোল্ডারে আসলেই লেখা যায় কিনা
    let writable = match session::ensure_writable(&out) {
        Ok(()) => true,
        Err(e) => {
            problems.push(Problem::new("output_not_writable", Level::Error, Some("choose_folder"), e.detail));
            false
        }
    };

    // ২. ফোল্ডারের ধরন: খুলে ফেলা যায় বা সিঙ্ক হয় এমন জায়গায় রেকর্ডিং নষ্ট হতে পারে
    if writable {
        match drive_type(&out) {
            DriveType::Removable => problems.push(Problem::new(
                "folder_removable",
                Level::Warning,
                Some("choose_folder"),
                out.display().to_string(),
            )),
            DriveType::Network => problems.push(Problem::new(
                "folder_network",
                Level::Warning,
                Some("choose_folder"),
                out.display().to_string(),
            )),
            DriveType::Other => {}
        }
        if is_cloud_synced(&out) {
            problems.push(Problem::new(
                "folder_cloud",
                Level::Warning,
                Some("choose_folder"),
                out.display().to_string(),
            ));
        }
    }

    // ৩. জায়গা: রেকর্ডিংয়ের অংশগুলো sessions-এ জমে, শেষে MP4 সেভ ফোল্ডারে যায়।
    //    দুটো একই ড্রাইভে হলে দ্বিগুণ জায়গা লাগে।
    let rate = mb_per_minute(o.quality) * MB;
    let out_free = free_bytes(&out);
    let ses_free = free_bytes(sessions);
    let minutes_left = match (out_free, ses_free) {
        (Some(a), Some(b)) if same_volume(&out, sessions) => Some(a.min(b) / (2 * rate)),
        (Some(a), Some(b)) => Some((a / rate).min(b / rate)),
        (Some(a), None) => Some(a / rate),
        (None, Some(b)) => Some(b / rate),
        (None, None) => None,
    };
    let low = |free: Option<u64>| free.is_some_and(|f| f < MIN_FREE_BYTES);
    if low(out_free) {
        problems.push(Problem::new("disk_full", Level::Error, Some("choose_folder"), format!("{out_free:?} bytes free")));
    } else if low(ses_free) {
        // অস্থায়ী ফোল্ডারের ড্রাইভ (সাধারণত C:) ভরা, সেভ ফোল্ডার বদলে লাভ নেই
        problems.push(Problem::new("disk_full_system", Level::Error, None, format!("{ses_free:?} bytes free")));
    } else if let Some(m) = minutes_left.filter(|m| *m < WARN_MINUTES) {
        let mut p = Problem::new("disk_low", Level::Warning, Some("choose_folder"), format!("{m} min"));
        p.minutes = Some(m);
        problems.push(p);
    }

    // ৪. মাইক Windows-এ mute বা ভলিউম শূন্য: "অডিও আসছে না"-র সবচেয়ে সাধারণ কারণ
    if o.mic_enabled {
        if let Ok(state) = mic::state(o.mic_device_id.as_deref()) {
            if state.muted {
                problems.push(Problem::new("mic_muted", Level::Warning, Some("unmute_mic"), ""));
            } else if state.volume < 0.10 {
                problems.push(Problem::new(
                    "mic_volume_low",
                    Level::Warning,
                    Some("unmute_mic"),
                    format!("{:.0}%", state.volume * 100.0),
                ));
            }
        }
    }

    // গুরুতরগুলো আগে
    problems.sort_by_key(|p| if p.level == Level::Error { 0 } else { 1 });
    PreflightReport { problems, minutes_left }
}

/// সবচেয়ে কাছের যে ফোল্ডারটা আসলেই আছে (নতুন ফোল্ডার এখনো তৈরি না হলেও ড্রাইভ জানা যায়)
fn existing_ancestor(path: &Path) -> Option<&Path> {
    path.ancestors().find(|p| p.exists())
}

pub(crate) fn free_bytes(path: &Path) -> Option<u64> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let dir = existing_ancestor(path)?;
    let wide = windows::core::HSTRING::from(dir.as_os_str());
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&wide, Some(&mut free), None, None) }.ok()?;
    Some(free)
}

fn same_volume(a: &Path, b: &Path) -> bool {
    fn root(p: &Path) -> Option<String> {
        match p.components().next()? {
            Component::Prefix(pre) => Some(match pre.kind() {
                Prefix::Disk(d) | Prefix::VerbatimDisk(d) => (d as char).to_ascii_uppercase().to_string(),
                _ => pre.as_os_str().to_string_lossy().to_lowercase(),
            }),
            _ => None,
        }
    }
    root(a).is_some() && root(a) == root(b)
}

#[derive(Debug, PartialEq, Eq)]
enum DriveType {
    Removable,
    Network,
    Other,
}

fn drive_type(path: &Path) -> DriveType {
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};
    let Some(dir) = existing_ancestor(path) else {
        return DriveType::Other;
    };
    let wide = windows::core::HSTRING::from(dir.as_os_str());
    let mut root = [0u16; 512];
    if unsafe { GetVolumePathNameW(&wide, &mut root) }.is_err() {
        return DriveType::Other;
    }
    let len = root.iter().position(|&c| c == 0).unwrap_or(root.len());
    let root = windows::core::HSTRING::from_wide(&root[..len]);
    // https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-getdrivetypew
    match unsafe { GetDriveTypeW(&root) } {
        2 => DriveType::Removable, // DRIVE_REMOVABLE
        4 => DriveType::Network,   // DRIVE_REMOTE
        _ => DriveType::Other,
    }
}

/// OneDrive / Google Drive / Dropbox ইত্যাদির ভেতরে কিনা। এসব অ্যাপ রেকর্ডিং চলার সময় ফাইল
/// আপলোড করতে গিয়ে আটকে দিতে পারে, আর জায়গা খালি করতে ফাইল "শুধু অনলাইনে" করে দিতে পারে।
fn is_cloud_synced(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    let in_env_root = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .filter(|v| !v.is_empty())
        .any(|root| lower.starts_with(&root.to_lowercase()));
    in_env_root
        || path.components().any(|c| {
            let name = c.as_os_str().to_string_lossy().to_lowercase();
            name.starts_with("onedrive")
                || matches!(
                    name.as_str(),
                    "google drive" | "my drive" | "dropbox" | "icloud drive" | "iclouddrive" | "box"
                )
        })
}

fn parse_analysis(stderr: &str) -> RecordingAnalysis {
    let mut a = RecordingAnalysis::default();
    let num_after = |line: &str, key: &str| -> Option<f64> {
        let rest = &line[line.find(key)? + key.len()..];
        rest.trim_start()
            .split(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
            .next()?
            .parse()
            .ok()
    };
    for line in stderr.lines() {
        if line.contains("Stream #") && line.contains("Audio:") {
            a.has_audio_stream = true;
        }
        if let Some(d) = line.trim_start().strip_prefix("Duration:") {
            // "00:00:05.12, start: ..."
            let t = d.trim().split(',').next().unwrap_or("");
            let parts: Vec<f64> = t.split(':').filter_map(|x| x.parse().ok()).collect();
            if parts.len() == 3 {
                a.duration_secs = parts[0] * 3600.0 + parts[1] * 60.0 + parts[2];
            }
        }
        if line.contains("black_duration") {
            a.black_secs += num_after(line, "black_duration:").unwrap_or(0.0);
        }
        if line.contains("max_volume:") {
            a.max_volume_db = num_after(line, "max_volume:");
        }
    }
    a
}

// ---------------------------------------------------------------- মাইকের mute/ভলিউম (Windows Core Audio)

mod mic {
    use windows::core::HSTRING;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eCapture, eConsole, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    pub struct MicState {
        pub muted: bool,
        /// 0.0 - 1.0
        pub volume: f32,
    }

    /// এই thread-এ COM চালু রাখা; শেষে নিজে চালু করে থাকলে বন্ধ করা
    struct Com(bool);
    impl Com {
        fn init() -> Self {
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// cpal-এর ID ("wasapi:{...}.{...}") থেকে Windows endpoint; না পেলে ডিফল্ট মাইক
    /// (অডিও engine-ও তখন ডিফল্ট মাইক ব্যবহার করে)
    fn endpoint(id: Option<&str>) -> windows::core::Result<IAudioEndpointVolume> {
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let saved: Option<IMMDevice> = id
                .and_then(|s| s.strip_prefix("wasapi:"))
                .and_then(|raw| devices.GetDevice(&HSTRING::from(raw)).ok());
            let device = match saved {
                Some(d) => d,
                None => devices.GetDefaultAudioEndpoint(eCapture, eConsole)?,
            };
            device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
        }
    }

    pub fn state(id: Option<&str>) -> Result<MicState, String> {
        let _com = Com::init();
        let ep = endpoint(id).map_err(|e| e.to_string())?;
        unsafe {
            Ok(MicState {
                muted: ep.GetMute().map_err(|e| e.to_string())?.as_bool(),
                volume: ep.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?,
            })
        }
    }

    pub fn fix(id: Option<&str>) -> Result<(), String> {
        let _com = Com::init();
        let ep = endpoint(id).map_err(|e| e.to_string())?;
        unsafe {
            ep.SetMute(false, std::ptr::null()).map_err(|e| e.to_string())?;
            if ep.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())? < 0.10 {
                ep.SetMasterVolumeLevelScalar(0.70, std::ptr::null()).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ffmpeg_analysis_output() {
        let stderr = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mp4':
  Duration: 00:00:05.12, start: 0.000000, bitrate: 1500 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 30 fps
  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 160 kb/s
[blackdetect @ 0x1] black_start:0 black_end:1.5 black_duration:1.5
[blackdetect @ 0x1] black_start:3 black_end:3.5 black_duration:0.5
[Parsed_volumedetect_0 @ 0x2] mean_volume: -32.4 dB
[Parsed_volumedetect_0 @ 0x2] max_volume: -6.1 dB";
        let a = parse_analysis(stderr);
        assert!(a.has_audio_stream);
        assert!((a.duration_secs - 5.12).abs() < 1e-9);
        assert!((a.black_secs - 2.0).abs() < 1e-9);
        assert_eq!(a.max_volume_db, Some(-6.1));
    }

    #[test]
    fn detects_cloud_folders_and_same_drive() {
        assert!(is_cloud_synced(Path::new(r"C:\Users\x\OneDrive\Videos")));
        assert!(is_cloud_synced(Path::new(r"G:\My Drive\Rec")));
        assert!(is_cloud_synced(Path::new(r"D:\Dropbox\clips")));
        assert!(!is_cloud_synced(Path::new(r"D:\Downloads")));
        assert!(same_volume(Path::new(r"c:\a"), Path::new(r"C:\b\c")));
        assert!(!same_volume(Path::new(r"D:\a"), Path::new(r"C:\b")));
    }

    /// আসল কম্পিউটারে: ফোল্ডার, জায়গা আর মাইকের অবস্থা পড়া যায় কিনা
    /// `cargo test --lib preflight_on_this_pc -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn preflight_on_this_pc() {
        let tmp = std::env::temp_dir().join("recapture-preflight-test");
        let r = run_checks(
            &PreflightOptions {
                output_dir: tmp.to_string_lossy().into_owned(),
                quality: Quality::Medium,
                mic_enabled: true,
                mic_device_id: None,
            },
            &std::env::temp_dir(),
        );
        println!("minutes left: {:?}", r.minutes_left);
        println!("problems: {:#?}", r.problems);
        println!("mic: {:?}", mic::state(None).map(|s| (s.muted, s.volume)));
        assert!(r.minutes_left.is_some());
        assert!(mic::state(None).is_ok(), "মাইকের অবস্থা পড়া যায়নি");
        let _ = std::fs::remove_dir_all(tmp);
    }
}
