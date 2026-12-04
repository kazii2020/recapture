//! UI থেকে ডাকা Tauri command: মেশিন টেস্ট, রেকর্ড শুরু/থামা/আবার চালু/বন্ধ, অবস্থা।
//!
//! একটা রেকর্ডিং = একটা সেশন ফোল্ডার, তার ভেতরে এক বা একাধিক FFmpeg "run"।
//! Pause চাপলে চলমান run বন্ধ হয় (তার শেষ সেগমেন্টও বন্ধ হয়), Resume চাপলে নতুন run
//! পরের নম্বর থেকে সেগমেন্ট লেখে। Stop চাপলে সব সেগমেন্ট জোড়া লেগে একটা MP4 হয়।

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use super::encoder_probe::{self, MachineProfile};
use super::export;
use super::ffmpeg;
use super::camera_track::{self, CameraRecording, CameraSpec};
use super::compositor::{self, Compositor};
use super::presets::{self, CaptureMethod, Encoder, Quality, ScreenArea, Target};
use super::session::{self, SessionInfo, SessionStatus};
use crate::audio::mixer::Shared as AudioShared;
use crate::audio::AudioState;
use crate::error::{AppError, AppResult};

pub const EVENT_PROGRESS: &str = "recorder://progress";
pub const EVENT_UNEXPECTED_STOP: &str = "recorder://unexpected-stop";
pub const EVENT_EXPORT_PROGRESS: &str = "recorder://export-progress";
/// কম্পিউটারে চাপ পড়ায় রেকর্ডিং না থামিয়ে fps কমানো হয়েছে
pub const EVENT_FPS_LOWERED: &str = "recorder://fps-lowered";

/// Stop বা Pause চাপার পর FFmpeg এর মধ্যে বন্ধ না হলে জোর করে বন্ধ করা হবে
const STOP_TIMEOUT: Duration = Duration::from_secs(5);
/// FFmpeg এতক্ষণ কোনো অগ্রগতি না জানালে ধরে নেওয়া হয় আটকে গেছে, তখন যতটুকু হয়েছে সেভ করা
const STALL_TIMEOUT: Duration = Duration::from_secs(15);
/// ডিস্কে এর চেয়ে কম জায়গা থাকলে রেকর্ডিং নিরাপদে বন্ধ করা (ফাইল জোড়া লাগানোর জায়গা রেখে)
const MIN_FREE_BYTES: u64 = 500 * 1024 * 1024;
const DISK_CHECK_EVERY: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct RecorderState {
    active: Arc<Mutex<Option<ActiveRecording>>>,
    starting: AtomicBool,
    /// শেষ রেকর্ডিং: শুধু এই ফাইলের speed বদলানো বা মোছা যায়, অন্য কোনো ফাইলের নয়
    last: Mutex<Option<LastRecording>>,
    exporting: AtomicBool,
    export_cancel: Arc<AtomicBool>,
}

#[derive(Debug, Clone)]
struct LastRecording {
    path: PathBuf,
    duration_ms: u64,
    /// উইন্ডো রেকর্ডিংয়ের ক্যামেরার আলাদা ফাইল (ভিডিওর পাশে): বাদ দিলে এটাও মোছে
    camera_file: Option<PathBuf>,
}

impl RecorderState {
    /// রেকর্ডিং চলছে, থেমে আছে (pause) বা শুরু হচ্ছে। তখন অডিও ডিভাইস বা সেটিং বদলানো যাবে না।
    pub fn is_busy(&self) -> bool {
        self.starting.load(Ordering::SeqCst) || self.active.lock().unwrap().is_some()
    }

    /// চলমান রেকর্ডিংয়ের সেশন ফোল্ডার (recovery যেন এটাকে "হারানো" না ভাবে)
    pub fn active_session_dir(&self) -> Option<PathBuf> {
        self.active.lock().unwrap().as_ref().map(|a| a.session_dir.clone())
    }

    pub(crate) fn set_last(&self, path: PathBuf, duration_ms: u64) {
        *self.last.lock().unwrap() = Some(LastRecording { path, duration_ms, camera_file: None });
    }
}

/// চলমান রেকর্ডিংয়ের জায়গা (fps পাহারাও এটা দেখে)
pub(super) type Slot = Arc<Mutex<Option<ActiveRecording>>>;

pub(super) struct ActiveRecording {
    /// None = pause করা আছে
    run: Option<FfmpegRun>,
    session_dir: PathBuf,
    info: SessionInfo,
    options: StartOptions,
    area: ScreenArea,
    /// আগের (বন্ধ হওয়া) run-গুলোতে কতটা ভিডিও রেকর্ড হয়েছে
    recorded_ms: u64,
    /// UI-তে দেখানোর সময় (pause-এর সময় বাদে)
    clock: Clock,
    audio: Option<Arc<AudioShared>>,
    watch: Arc<Watch>,
    /// উইন্ডো রেকর্ডিংয়ে আলাদা করে রেকর্ড হওয়া ক্যামেরা
    camera: Option<CameraRecording>,
    /// সেই ক্যামেরা পেছনে প্রতিটা সেগমেন্টে বসানো
    compositor: Option<Compositor>,
    /// এখনকার fps (কম্পিউটারে চাপ পড়লে কোয়ালিটির fps থেকে কমে আসে, fps_guard.rs)
    fps: u32,
    /// fps কমানোর চেষ্টা ব্যর্থ হলে এর আগে আবার চেষ্টা নয়
    fps_retry_after: Option<Instant>,
}

/// pause বাদ দিয়ে কতক্ষণ রেকর্ড হচ্ছে
struct Clock {
    before_ms: u64,
    running_since: Option<Instant>,
}

impl Clock {
    fn elapsed_ms(&self) -> u64 {
        self.before_ms + self.running_since.map(|t| t.elapsed().as_millis() as u64).unwrap_or(0)
    }
    fn pause(&mut self) {
        self.before_ms = self.elapsed_ms();
        self.running_since = None;
    }
    fn resume(&mut self, at: Instant) {
        self.running_since = Some(at);
    }
}

/// একটা FFmpeg process (শুরু থেকে pause পর্যন্ত, বা resume থেকে stop পর্যন্ত)
struct FfmpegRun {
    /// FFmpeg কখন চালু হয়েছে (ঘড়ি এখান থেকে গোনে, যাতে টাইমার আর ভিডিওর দৈর্ঘ্য মেলে)
    spawned_at: Instant,
    /// ভিডিওর ০ সেকেন্ড কখন (Unix ms): অডিও থাকলে FFmpeg অডিওতে যুক্ত হওয়ার মুহূর্ত
    /// (অডিও-ভিডিও মেলানো থাকে, তাই এটাই সবচেয়ে ঠিক), না থাকলে চালুর মুহূর্ত
    zero_ms: u64,
    /// এই run-এর প্রথম সেগমেন্টের নম্বর
    first_segment: u32,
    fps: u32,
    /// mixer-এ এই run-এর অডিও সংযোগ (থামালে শুধু এটাই বন্ধ হয়)
    sink: Option<u64>,
    child: Child,
    stdin: Option<ChildStdin>,
    progress: Arc<Mutex<Progress>>,
    stopping: Arc<AtomicBool>,
}

/// watchdog thread আর progress reader-এর মধ্যে ভাগ করা অবস্থা
struct Watch {
    /// FFmpeg শেষ কবে অগ্রগতি জানিয়েছে
    last_progress: Mutex<Instant>,
    /// উইন্ডো রেকর্ড হলে সেটা: বন্ধ হয়ে গেলে কারণ "window_closed"
    window: Option<u64>,
    paused: AtomicBool,
    /// রেকর্ডিং শেষ: watchdog বন্ধ হবে
    done: AtomicBool,
    /// একবার জানানোই যথেষ্ট
    reported: AtomicBool,
}

impl Watch {
    fn new(target: &Target) -> Self {
        Self {
            last_progress: Mutex::new(Instant::now()),
            window: match target {
                Target::Window { hwnd } => Some(*hwnd),
                _ => None,
            },
            paused: AtomicBool::new(false),
            done: AtomicBool::new(false),
            reported: AtomicBool::new(false),
        }
    }
    fn touch(&self) {
        *self.last_progress.lock().unwrap() = Instant::now();
    }
    /// রেকর্ডিং নিজে থেকে থামাতে হবে: UI-কে কারণসহ জানানো (UI তখন Stop করে সেভ করে)
    fn report(&self, app: &AppHandle, reason: &'static str) {
        if !self.reported.swap(true, Ordering::SeqCst) {
            let _ = app.emit(EVENT_UNEXPECTED_STOP, UnexpectedStop { reason });
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnexpectedStop {
    /// ffmpeg_exited · stalled · disk_full · window_closed
    pub reason: &'static str,
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub frame: u64,
    pub fps: f64,
    pub drop_frames: u64,
    pub dup_frames: u64,
    pub out_time_ms: u64,
    pub speed: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOptions {
    pub quality: Quality,
    pub encoder: Encoder,
    pub capture: CaptureMethod,
    pub output_dir: String,
    /// অডিও engine চালু থাকলে তার মেশানো অডিও রেকর্ড করা
    #[serde(default)]
    pub with_audio: bool,
    /// পুরো স্ক্রিন, একটা অংশ, না একটা উইন্ডো
    #[serde(default)]
    pub target: Target,
    /// উইন্ডো রেকর্ডিংয়ে ক্যামেরা বাবল চালু থাকলে: সেভের সময় ভিডিওতে বসানো হবে
    #[serde(default)]
    pub camera: Option<CameraSpec>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    pub output_path: String,
    pub encoder_label: String,
    pub fps: u32,
    pub has_audio: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveStatus {
    pub output_path: String,
    /// pause-এর সময় বাদে
    pub elapsed_ms: u64,
    pub paused: bool,
    pub has_audio: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub path: String,
    pub size_bytes: u64,
    pub duration_ms: u64,
    pub segments: usize,
    /// রেকর্ডিং কি ব্যবহারকারী Stop চাপার আগেই নিজে থেকে থেমে গিয়েছিল
    pub unexpected_stop: bool,
}

#[tauri::command]
pub async fn probe_machine() -> AppResult<MachineProfile> {
    tauri::async_runtime::spawn_blocking(encoder_probe::probe_machine)
        .await
        .map_err(AppError::internal)?
}

#[tauri::command]
pub fn probe_version() -> u32 {
    encoder_probe::PROBE_VERSION
}

#[tauri::command]
pub fn default_output_dir(app: AppHandle) -> AppResult<String> {
    default_output_path(&app).map(|p| p.to_string_lossy().into_owned())
}

pub(crate) fn default_output_path(app: &AppHandle) -> AppResult<PathBuf> {
    let base = app
        .path()
        .video_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(AppError::internal)?;
    Ok(base.join("Recapture"))
}

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    audio_state: State<'_, AudioState>,
    options: StartOptions,
) -> AppResult<StartInfo> {
    if state.active.lock().unwrap().is_some() || state.starting.swap(true, Ordering::SeqCst) {
        return Err(AppError::new("already_recording", ""));
    }
    let audio = options
        .with_audio
        .then(|| audio_state.active_shared())
        .flatten();
    let app2 = app.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || begin_recording(&app2, options, audio))
            .await
            .map_err(AppError::internal)
            .and_then(|r| r);

    let outcome = result.map(|active| {
        let info = StartInfo {
            output_path: active.info.output_path.to_string_lossy().into_owned(),
            encoder_label: active.info.encoder.label().to_string(),
            fps: active.info.quality.fps(),
            has_audio: active.audio.is_some(),
        };
        let id = active.info.id.clone();
        // starting বন্ধ করার আগেই active বসানো, যাতে মাঝখানে is_busy() মিথ্যা না হয়
        *state.active.lock().unwrap() = Some(active);
        super::fps_guard::spawn(app.clone(), state.active.clone(), id);
        info
    });
    state.starting.store(false, Ordering::SeqCst);
    outcome
}

/// Pause: চলমান FFmpeg বন্ধ, তার সেগমেন্টগুলো ডিস্কে থেকে যায়। সময়ের ঘড়ি থেমে থাকে।
#[tauri::command]
pub async fn pause_recording(state: State<'_, RecorderState>) -> AppResult<u64> {
    let slot = state.active.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = slot.lock().unwrap();
        let active = guard.as_mut().ok_or_else(|| AppError::new("not_recording", ""))?;
        let mut run = active.run.take().ok_or_else(|| AppError::new("already_paused", ""))?;
        active.watch.paused.store(true, Ordering::SeqCst);
        active.clock.pause();
        stop_run(&mut run, active.audio.as_deref(), STOP_TIMEOUT);
        active.recorded_ms += run.progress.lock().unwrap().out_time_ms;
        if let Some(c) = &active.compositor {
            c.run_stopped();
        }
        Ok(active.clock.elapsed_ms())
    })
    .await
    .map_err(AppError::internal)?
}

/// Resume: নতুন FFmpeg run, সেগমেন্ট নম্বর আগেরগুলোর পর থেকে
#[tauri::command]
pub async fn resume_recording(app: AppHandle, state: State<'_, RecorderState>) -> AppResult<u64> {
    let slot = state.active.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = slot.lock().unwrap();
        let active = guard.as_mut().ok_or_else(|| AppError::new("not_recording", ""))?;
        if active.run.is_some() {
            return Ok(active.clock.elapsed_ms());
        }
        let start_number = session::next_segment_number(&active.session_dir);
        let run = spawn_run(
            &app,
            &active.options,
            active.fps,
            &active.area,
            &active.session_dir,
            active.audio.clone(),
            start_number,
            active.watch.clone(),
        )?;
        active.clock.resume(run.spawned_at);
        if let Some(c) = &active.compositor {
            c.run_started(start_number, run.zero_ms);
        }
        active.run = Some(run);
        active.watch.touch();
        active.watch.paused.store(false, Ordering::SeqCst);
        Ok(active.clock.elapsed_ms())
    })
    .await
    .map_err(AppError::internal)?
}

#[tauri::command]
pub async fn stop_recording(state: State<'_, RecorderState>) -> AppResult<RecordingResult> {
    let active = state
        .active
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| AppError::new("not_recording", ""))?;
    let (result, camera_file) = tauri::async_runtime::spawn_blocking(move || finish_recording(active))
        .await
        .map_err(AppError::internal)??;
    *state.last.lock().unwrap() = Some(LastRecording {
        path: PathBuf::from(&result.path),
        duration_ms: result.duration_ms,
        camera_file,
    });
    Ok(result)
}

fn last_recording(state: &RecorderState, path: &str) -> AppResult<LastRecording> {
    state
        .last
        .lock()
        .unwrap()
        .clone()
        .filter(|l| l.path == Path::new(path) && l.path.is_file())
        .ok_or_else(|| AppError::new("file_not_found", path.to_string()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    /// ০ থেকে ১
    pub fraction: f64,
}

/// সেভ করার আগে playback speed বদলানো (আবার encode ছাড়া, তাই কয়েক সেকেন্ডে)।
/// সফল হলে নতুন ফাইল থাকে (`... (1.5x).mp4`), আর আসল (1x) ফাইল মুছে যায়।
/// ব্যর্থ বা বাতিল হলে আসল ফাইল যেমন ছিল তেমনই থাকে।
#[tauri::command]
pub async fn change_speed(
    app: AppHandle,
    state: State<'_, RecorderState>,
    path: String,
    speed: f64,
    aspect: Option<export::Aspect>,
    fit: Option<export::FitMode>,
    encoder: Option<presets::Encoder>,
    quality: Option<presets::Quality>,
) -> AppResult<RecordingResult> {
    export::check_speed(speed)?;
    let last = last_recording(&state, &path)?;
    let aspect = aspect.unwrap_or_default();

    // আকৃতি বদলাতে হলে ভিডিও আবার encode হয় (আলাদা ফাইল, আসলটা থেকে যায়)
    if aspect != export::Aspect::Original {
        return change_aspect_job(app, state, last, speed, aspect, fit.unwrap_or_default(), encoder, quality).await;
    }
    // speed একই: ফাইল যেমন আছে তেমনই থাকে
    if export::is_normal_speed(speed) {
        return Ok(result_for(&last.path, last.duration_ms));
    }
    if state.exporting.swap(true, Ordering::SeqCst) {
        return Err(AppError::new("export_busy", ""));
    }
    state.export_cancel.store(false, Ordering::SeqCst);
    let cancel = state.export_cancel.clone();
    let job = last.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let mut sent = -1.0;
        export::change_speed(
            &job.path,
            speed,
            job.duration_ms,
            &cancel,
            |fraction| {
                // প্রতি ১% বদলালে একবার পাঠানোই যথেষ্ট
                if fraction - sent >= 0.01 || fraction >= 1.0 {
                    sent = fraction;
                    let _ = app.emit(EVENT_EXPORT_PROGRESS, ExportProgress { fraction });
                }
            },
        )
    })
    .await
    .map_err(AppError::internal)
    .and_then(|r| r);
    state.exporting.store(false, Ordering::SeqCst);

    let output = outcome?;
    // নতুন ফাইল পুরোপুরি তৈরি হয়ে গেছে, তাই এখন আসল (1x) ফাইল মোছা নিরাপদ
    let _ = fs::remove_file(&last.path);
    let duration_ms = (last.duration_ms as f64 / speed).round() as u64;
    *state.last.lock().unwrap() =
        Some(LastRecording { path: output.clone(), duration_ms, camera_file: last.camera_file });
    Ok(result_for(&output, duration_ms))
}

/// ৯:১৬ (Reels) ইত্যাদি আকৃতিতে নতুন ফাইল বানানো।
///
/// speed বদলানোর থেকে আলাদা দুটো দিক: (১) ভিডিও আবার encode হয়, তাই দৈর্ঘ্যের সাথে সময়
/// বাড়ে — UI তাই progress আর "বাতিল" দেখায়; (২) **আসল ফাইলটা মুছে ফেলা হয় না**, কারণ
/// খাড়া আকৃতিতে স্ক্রিনের অনেকটা কাটা বা ছোট হয়ে যায়।
#[allow(clippy::too_many_arguments)]
async fn change_aspect_job(
    app: AppHandle,
    state: State<'_, RecorderState>,
    last: LastRecording,
    speed: f64,
    aspect: export::Aspect,
    fit: export::FitMode,
    encoder: Option<presets::Encoder>,
    quality: Option<presets::Quality>,
) -> AppResult<RecordingResult> {
    if state.exporting.swap(true, Ordering::SeqCst) {
        return Err(AppError::new("export_busy", ""));
    }
    state.export_cancel.store(false, Ordering::SeqCst);
    let cancel = state.export_cancel.clone();
    let encoder = encoder.unwrap_or(presets::Encoder::X264);
    let quality = quality.unwrap_or(presets::Quality::Medium);
    let job = last.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let mut sent = -1.0;
        export::change_aspect(
            &job.path,
            speed,
            aspect,
            fit,
            job.duration_ms,
            encoder,
            quality,
            &cancel,
            |fraction| {
                if fraction - sent >= 0.01 || fraction >= 1.0 {
                    sent = fraction;
                    let _ = app.emit(EVENT_EXPORT_PROGRESS, ExportProgress { fraction });
                }
            },
        )
    })
    .await
    .map_err(AppError::internal)
    .and_then(|r| r);
    state.exporting.store(false, Ordering::SeqCst);

    let output = outcome?;
    let duration_ms = (last.duration_ms as f64 / speed).round() as u64;
    // আসল ফাইল ইচ্ছে করেই রাখা হলো; "শেষ রেকর্ডিং" এখন নতুনটা
    *state.last.lock().unwrap() =
        Some(LastRecording { path: output.clone(), duration_ms, camera_file: last.camera_file });
    Ok(result_for(&output, duration_ms))
}

#[tauri::command]
pub fn cancel_export(state: State<'_, RecorderState>) {
    state.export_cancel.store(true, Ordering::SeqCst);
}

/// ক্যামেরার আলাদা ফাইলটা ভিডিওর পাশে রাখা: "Recording … (camera).webm"
fn keep_camera_file(camera: &Path, video: &Path) -> Option<PathBuf> {
    let dir = video.parent().unwrap_or(Path::new("."));
    let stem = video.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let target = dir.join(format!("{stem} (camera).webm"));
    if fs::rename(camera, &target).is_err() {
        // অন্য ড্রাইভে হলে rename চলে না
        fs::copy(camera, &target).ok()?;
        let _ = fs::remove_file(camera);
    }
    Some(target)
}

/// সেভ না করে রেকর্ডিং বাদ দেওয়া। শুধু শেষ রেকর্ডিংটাই মোছা যায়।
#[tauri::command]
pub fn discard_recording(state: State<'_, RecorderState>, path: String) -> AppResult<()> {
    if state.exporting.load(Ordering::SeqCst) {
        return Err(AppError::new("export_busy", ""));
    }
    let last = last_recording(&state, &path)?;
    fs::remove_file(&last.path).map_err(|e| AppError::new("delete_failed", e.to_string()))?;
    if let Some(cam) = &last.camera_file {
        let _ = fs::remove_file(cam);
    }
    *state.last.lock().unwrap() = None;
    Ok(())
}

pub(crate) fn result_for(path: &Path, duration_ms: u64) -> RecordingResult {
    RecordingResult {
        path: path.to_string_lossy().into_owned(),
        size_bytes: fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        duration_ms,
        segments: 0,
        unexpected_stop: false,
    }
}

#[tauri::command]
pub fn recording_status(state: State<'_, RecorderState>) -> Option<ActiveStatus> {
    state.active.lock().unwrap().as_ref().map(|a| ActiveStatus {
        output_path: a.info.output_path.to_string_lossy().into_owned(),
        elapsed_ms: a.clock.elapsed_ms(),
        paused: a.run.is_none(),
        has_audio: a.audio.is_some(),
    })
}

/// শুধু আমাদের বানানো MP4 ফাইল খোলা যাবে (নিরাপত্তার জন্য)।
fn checked_recording_path(path: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(path);
    let is_mp4 = p
        .extension()
        .map(|e| e.eq_ignore_ascii_case("mp4"))
        .unwrap_or(false);
    if !is_mp4 || !p.is_file() {
        return Err(AppError::new("file_not_found", path.to_string()));
    }
    Ok(p)
}

#[tauri::command]
pub fn open_recording(app: AppHandle, path: String) -> AppResult<()> {
    let p = checked_recording_path(&path)?;
    app.opener()
        .open_path(p.to_string_lossy(), None::<&str>)
        .map_err(AppError::internal)
}

#[tauri::command]
pub fn reveal_recording(app: AppHandle, path: String) -> AppResult<()> {
    let p = checked_recording_path(&path)?;
    app.opener()
        .reveal_item_in_dir(p)
        .map_err(AppError::internal)
}

fn primary_area(app: &AppHandle) -> ScreenArea {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| ScreenArea {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .unwrap_or(ScreenArea {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        })
}

/// নতুন সেশন ফোল্ডার, প্রথম FFmpeg run, আর watchdog চালু করা
fn begin_recording(
    app: &AppHandle,
    options: StartOptions,
    audio: Option<Arc<AudioShared>>,
) -> AppResult<ActiveRecording> {
    match options.target {
        Target::Window { hwnd } => {
            if !crate::targets::window_exists(hwnd) {
                return Err(AppError::new("window_gone", hwnd.to_string()));
            }
            // minimize অবস্থায় Windows উইন্ডোর নতুন ছবি দেয় না
            crate::targets::restore_window(hwnd);
        }
        Target::Area { width, height, .. }
            if width < crate::targets::MIN_SIDE || height < crate::targets::MIN_SIDE =>
        {
            return Err(AppError::new("area_too_small", format!("{width}x{height}")));
        }
        _ => {}
    }
    let out_dir = PathBuf::from(&options.output_dir);
    session::ensure_writable(&out_dir)?;
    let base = format!(
        "Recording {}",
        chrono::Local::now().format("%Y-%m-%d %H-%M-%S")
    );
    let output_path = session::unique_output_path(&out_dir, &base);
    let (id, session_dir) = session::create_session_dir(app)?;
    let area = primary_area(app);
    let watch = Arc::new(Watch::new(&options.target));

    let fps = options.quality.fps();
    let run = match spawn_run(app, &options, fps, &area, &session_dir, audio.clone(), 0, watch.clone()) {
        Ok(run) => run,
        Err(e) => {
            // প্রথম run-ই চালু হয়নি, তাই রাখার মতো কিছু নেই
            let _ = fs::remove_dir_all(&session_dir);
            return Err(e);
        }
    };

    let info = SessionInfo {
        id,
        started_at: chrono::Local::now().to_rfc3339(),
        status: SessionStatus::Recording,
        output_path,
        encoder: options.encoder,
        capture: options.capture,
        quality: options.quality,
    };
    session::write_info(&session_dir, &info);
    spawn_watchdog(app.clone(), watch.clone(), session_dir.clone(), out_dir);
    let camera = camera_recording(app, &options, &info.id);
    let compositor = camera.as_ref().map(|_| {
        let c = Compositor::start(session_dir.clone(), options.encoder, options.quality);
        c.run_started(0, run.zero_ms);
        c
    });

    Ok(ActiveRecording {
        session_dir,
        info,
        options,
        area,
        recorded_ms: 0,
        clock: Clock {
            before_ms: 0,
            running_since: Some(run.spawned_at),
        },
        run: Some(run),
        audio,
        watch,
        camera,
        compositor,
        fps,
        fps_retry_after: None,
    })
}

/// উইন্ডো রেকর্ডিং + ক্যামেরা চালু: বাবল এখন উইন্ডোর কোথায়, আর ক্যামেরার ফাইল কোথায় লেখা হবে
fn camera_recording(app: &AppHandle, options: &StartOptions, id: &str) -> Option<CameraRecording> {
    let spec = options.camera?;
    let Target::Window { hwnd } = options.target else {
        return None;
    };
    let bubble = app.get_webview_window(crate::camera::LABEL)?;
    let pos = bubble.outer_position().ok()?;
    let size = bubble.outer_size().ok()?;
    let scale = bubble.scale_factor().ok()?;
    let window = crate::targets::window_rect(hwnd)?;
    let bubble_rect = crate::targets::Rect { x: pos.x, y: pos.y, width: size.width, height: size.height };
    let placement = camera_track::placement(bubble_rect, scale, window);

    let dir = camera_dir(app).ok()?;
    // আগের (সেভ না করা) রেকর্ডিংয়ের ক্যামেরা ফাইল আর লাগবে না
    if let Ok(old) = fs::read_dir(&dir) {
        old.flatten().for_each(|e| {
            let _ = fs::remove_file(e.path());
        });
    }
    Some(CameraRecording::new(dir.join(format!("{id}.webm")), spec, placement))
}

fn camera_dir(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(AppError::internal)?.join("camera"))
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// বাবল উইন্ডো থেকে ক্যামেরা রেকর্ডিংয়ের একটা টুকরো (raw bytes)।
/// header "x-camera-start": ক্যামেরা রেকর্ডিং কখন শুরু হয়েছিল (Unix ms)।
#[tauri::command]
pub fn camera_chunk(state: State<'_, RecorderState>, request: tauri::ipc::Request<'_>) -> AppResult<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new("camera_record_failed", "expected raw bytes"));
    };
    let started = request
        .headers()
        .get("x-camera-start")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let mut guard = state.active.lock().unwrap();
    // রেকর্ডিং শেষ হয়ে গেলে দেরিতে আসা টুকরো বাদ
    let Some(active) = guard.as_mut() else {
        return Ok(());
    };
    let Some(cam) = active.camera.as_mut() else {
        return Ok(());
    };
    cam.append(bytes, started)?;
    if let Some(c) = &active.compositor {
        c.camera_arrived(cam.track(), now_unix_ms());
    }
    Ok(())
}

/// একটা FFmpeg process চালু করা, যা `start_number` থেকে সেগমেন্ট লেখে।
/// ব্যর্থ হলে সেশন ফোল্ডার মোছে না (resume-এর সময় আগের সেগমেন্টগুলো থাকতে হবে)।
#[allow(clippy::too_many_arguments)]
fn spawn_run(
    app: &AppHandle,
    options: &StartOptions,
    fps: u32,
    area: &ScreenArea,
    session_dir: &Path,
    audio: Option<Arc<AudioShared>>,
    start_number: u32,
    watch: Arc<Watch>,
) -> AppResult<FfmpegRun> {
    // অডিও: শুধু localhost-এ একটা র‍্যান্ডম পোর্ট খোলা, FFmpeg সেখানে যুক্ত হবে
    let listener = match &audio {
        Some(_) => Some(
            TcpListener::bind("127.0.0.1:0")
                .map_err(|e| AppError::new("audio_connect_failed", e.to_string()))?,
        ),
        None => None,
    };
    let port = listener
        .as_ref()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port());

    let args = build_args(options, fps, area, session_dir, port, start_number);

    // সমস্যা খোঁজার জন্য কমান্ড আর FFmpeg-এর error লগ সেশন ফোল্ডারে রাখা হয় (প্রতিটা run আলাদা)
    let _ = fs::write(session_dir.join(format!("command_{start_number:05}.txt")), args.join("\n"));
    let log_path = session_dir.join(if start_number == 0 {
        session::LOG_FILE.to_string()
    } else {
        format!("ffmpeg_{start_number:05}.log")
    });
    let log = File::create(&log_path).map_err(AppError::internal)?;

    let mut child = ffmpeg::command()?
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(log))
        .spawn()
        .map_err(|e| AppError::new("ffmpeg_spawn_failed", e.to_string()))?;
    let spawned_at = Instant::now();
    ffmpeg::bind_to_app_lifetime(&child);

    let fail = |child: &mut Child, sink: Option<u64>, code: &'static str, extra: String| {
        let _ = child.kill();
        let _ = child.wait();
        if let (Some(a), Some(id)) = (&audio, sink) {
            a.detach_sink(id);
        }
        let log = fs::read_to_string(&log_path).unwrap_or_default();
        AppError::new(code, format!("{}\n{extra}", ffmpeg::tail(&log, 8)))
    };

    let mut zero_ms = now_unix_ms();
    let mut sink = None;
    // FFmpeg অডিও পোর্টে যুক্ত হলে সাথে সাথে mixer-এর আউটপুট সেখানে পাঠানো শুরু
    if let (Some(listener), Some(shared)) = (&listener, &audio) {
        match accept_audio(listener, &mut child) {
            Ok(stream) => {
                zero_ms = now_unix_ms();
                sink = Some(shared.attach_sink(stream));
            }
            Err(detail) => return Err(fail(&mut child, None, "audio_connect_failed", detail)),
        }
    }

    // শুরুতেই FFmpeg বন্ধ হয়ে গেলে (ভুল encoder, স্ক্রিন ধরা যাচ্ছে না) সাথে সাথে জানানো
    std::thread::sleep(Duration::from_millis(800));
    if let Ok(Some(status)) = child.try_wait() {
        return Err(fail(&mut child, sink, "ffmpeg_start_failed", format!("({status})")));
    }

    let progress = Arc::new(Mutex::new(Progress::default()));
    let stopping = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take().expect("stdout piped");
    spawn_progress_reader(app.clone(), stdout, progress.clone(), stopping.clone(), watch);

    Ok(FfmpegRun {
        spawned_at,
        zero_ms,
        first_segment: start_number,
        fps,
        sink,
        stdin: child.stdin.take(),
        child,
        progress,
        stopping,
    })
}

/// FFmpeg অডিও পোর্টে যুক্ত হওয়া পর্যন্ত অপেক্ষা (সর্বোচ্চ ৫ সেকেন্ড)
fn accept_audio(listener: &TcpListener, child: &mut Child) -> Result<TcpStream, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).map_err(|e| e.to_string())?;
                return Ok(stream);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!("ffmpeg exited before audio connected ({status})"));
                }
                if Instant::now() > deadline {
                    return Err("ffmpeg did not connect to audio port".into());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// রেকর্ডিংয়ের পুরো FFmpeg কমান্ড: capture (+অডিও) → scale/রং → encoder → সেগমেন্ট।
/// ভিডিও input আগে রাখা হয়েছে: GPU capture চালু হওয়ার পরেই অডিও যুক্ত হয়, তাই শুরুতে অডিও আগে চলে যায় না।
fn build_args(
    options: &StartOptions,
    fps: u32,
    area: &ScreenArea,
    session_dir: &Path,
    audio_port: Option<u16>,
    start_number: u32,
) -> Vec<String> {
    let mut args: Vec<String> = ["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let input = presets::video_input(
        options.capture,
        fps,
        area,
        &options.target,
        crate::targets::supports_window_capture(),
    );
    args.extend(input.args);
    if let Some(port) = audio_port {
        args.extend(presets::audio_input_args(port));
        args.extend(["-map", "0:v:0", "-map", "1:a:0"].iter().map(|s| s.to_string()));
    }
    args.push("-vf".into());
    args.push(presets::video_filter(input.gpu, options.quality.max_height()));
    args.extend(options.encoder.args(options.quality));
    args.extend(presets::common_video_args(fps));
    if audio_port.is_some() {
        args.extend(presets::audio_output_args());
    }
    args.extend(
        [
            "-f",
            "segment",
            "-segment_time",
            &segment_seconds(options).to_string(),
            "-segment_format",
            "mpegts",
            "-segment_start_number",
            &start_number.to_string(),
            "-reset_timestamps",
            "1",
        ]
        .iter()
        .map(|s| s.to_string()),
    );
    args.push(
        session_dir
            .join(session::SEGMENT_PATTERN)
            .to_string_lossy()
            .into_owned(),
    );

    args
}

/// সেগমেন্ট কত সেকেন্ডের: ক্যামেরাসহ উইন্ডো রেকর্ডিংয়ে ছোট, যাতে Stop-এর পর
/// বাবল বসানোর বাকি কাজ কয়েক সেকেন্ডেই শেষ হয় (compositor.rs)
fn segment_seconds(options: &StartOptions) -> u32 {
    match (&options.target, options.camera) {
        (Target::Window { .. }, Some(_)) => compositor::SEGMENT_SECONDS,
        _ => session::SEGMENT_SECONDS,
    }
}

/// FFmpeg `-progress` আউটপুট পড়ে UI-তে fps, ফ্রেম ড্রপ আর সময় পাঠানো।
fn spawn_progress_reader(
    app: AppHandle,
    stdout: std::process::ChildStdout,
    shared: Arc<Mutex<Progress>>,
    stopping: Arc<AtomicBool>,
    watch: Arc<Watch>,
) {
    std::thread::spawn(move || {
        let mut cur = Progress::default();
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let value = value.trim();
            match key.trim() {
                "frame" => cur.frame = value.parse().unwrap_or(cur.frame),
                "fps" => cur.fps = value.parse().unwrap_or(cur.fps),
                "drop_frames" => cur.drop_frames = value.parse().unwrap_or(cur.drop_frames),
                "dup_frames" => cur.dup_frames = value.parse().unwrap_or(cur.dup_frames),
                "out_time_us" => {
                    if let Ok(us) = value.parse::<i64>() {
                        cur.out_time_ms = (us.max(0) / 1000) as u64;
                    }
                }
                "speed" => {
                    cur.speed = value.trim_end_matches('x').parse().unwrap_or(cur.speed)
                }
                "progress" => {
                    *shared.lock().unwrap() = cur.clone();
                    watch.touch();
                    let _ = app.emit(EVENT_PROGRESS, &cur);
                }
                _ => {}
            }
        }
        // stdout বন্ধ হওয়া মানে FFmpeg বন্ধ। আমরা Stop/Pause না চাপলে এটা অপ্রত্যাশিত।
        if !stopping.load(Ordering::SeqCst) {
            // রেকর্ড করা উইন্ডো বন্ধ হলে FFmpeg নিজেই থামে; সেটা ভুল নয়, তাই আলাদা কারণ
            let closed = watch.window.is_some_and(|h| !crate::targets::window_exists(h));
            watch.report(&app, if closed { "window_closed" } else { "ffmpeg_exited" });
        }
    });
}

/// রেকর্ডিং চলার পুরো সময় পাহারা:
/// - FFmpeg আটকে গেলে (অগ্রগতি নেই) বা ডিস্ক প্রায় ভরে গেলে UI-কে জানানো, UI তখন সেভ করে।
/// - কম্পিউটার যেন ঘুমিয়ে (sleep) না পড়ে, স্ক্রিনও যেন বন্ধ না হয়।
fn spawn_watchdog(app: AppHandle, watch: Arc<Watch>, session_dir: PathBuf, output_dir: PathBuf) {
    std::thread::spawn(move || {
        let _awake = KeepAwake::new();
        let mut last_disk_check = Instant::now() - DISK_CHECK_EVERY;
        while !watch.done.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(500));
            if watch.paused.load(Ordering::SeqCst) || watch.reported.load(Ordering::SeqCst) {
                continue;
            }
            if watch.last_progress.lock().unwrap().elapsed() > STALL_TIMEOUT {
                watch.report(&app, "stalled");
            }
            if last_disk_check.elapsed() >= DISK_CHECK_EVERY {
                last_disk_check = Instant::now();
                let low = [&session_dir, &output_dir].iter().any(|d| {
                    crate::preflight::free_bytes(d).is_some_and(|free| free < MIN_FREE_BYTES)
                });
                if low {
                    watch.report(&app, "disk_full");
                }
            }
        }
    });
}

/// এই guard যতক্ষণ আছে, Windows sleep বা স্ক্রিন বন্ধ করবে না
struct KeepAwake;

impl KeepAwake {
    fn new() -> Self {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Power::{
                SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
            };
            SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
        }
        KeepAwake
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
            SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}

/// FFmpeg-কে ভদ্রভাবে থামতে বলা ('q'), না থামলে জোর করে বন্ধ করা।
/// অডিও সংযোগ 'q'-এর ঠিক পরেই বন্ধ করা হয়:
/// - আগে বন্ধ করলে অডিও ভিডিওর চেয়ে আগে শেষ হতো (মেপে দেখা: প্রতি pause-এ ~০.২ সেকেন্ড)।
/// - FFmpeg বন্ধ হওয়া পর্যন্ত রেখে দিলে mixer লিখতে গিয়ে ভুল "অডিও সংযোগ হারিয়েছে" সতর্কবার্তা দিত।
fn stop_run(run: &mut FfmpegRun, audio: Option<&AudioShared>, timeout: Duration) {
    run.stopping.store(true, Ordering::SeqCst);
    if let Some(mut stdin) = run.stdin.take() {
        let _ = stdin.write_all(b"q");
        let _ = stdin.flush();
    }
    if let (Some(audio), Some(id)) = (audio, run.sink.take()) {
        audio.detach_sink(id);
    }
    let deadline = Instant::now() + timeout;
    loop {
        match run.child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = run.child.kill();
                let _ = run.child.wait();
                break;
            }
        }
    }
}

/// fps পাহারার জন্য চলমান run-এর অবস্থা
pub(super) struct RunSnapshot {
    /// run চেনার উপায় (নতুন run = নতুন হিসাব)
    pub run_id: Instant,
    pub progress: Progress,
    /// fps কমানো যায় কিনা (উইন্ডো রেকর্ডিং নয়, আরও কমানোর জায়গা আছে, আগের চেষ্টা ব্যর্থ হয়নি)
    pub may_lower: bool,
    /// ভিডিও আটকে গেলে নতুন run দিয়ে ঠিক করা যায় কিনা। উইন্ডো রেকর্ডিং নয়: সেখানে উইন্ডো না
    /// বদলালে ফ্রেম না আসাটা স্বাভাবিক, তাই সেটাকে "আটকে গেছে" ধরা যায় না।
    pub restartable: bool,
}

/// `None`: এই রেকর্ডিং আর চলছে না (পাহারা বন্ধ)। `Some(None)`: pause করা।
pub(super) fn run_snapshot(slot: &Slot, recording_id: &str) -> Option<Option<RunSnapshot>> {
    let guard = slot.lock().unwrap();
    let active = guard.as_ref().filter(|a| a.info.id == recording_id)?;
    let Some(run) = active.run.as_ref() else {
        return Some(None);
    };
    // একটা উইন্ডো রেকর্ড হলে উইন্ডো না বদলালে ফ্রেম আসে না: গতি কম দেখানোটা চাপ নয়
    let window = matches!(active.options.target, Target::Window { .. });
    let waiting = active.fps_retry_after.is_some_and(|t| Instant::now() < t);
    Some(Some(RunSnapshot {
        run_id: run.spawned_at,
        progress: run.progress.lock().unwrap().clone(),
        may_lower: !window && !waiting && super::fps_guard::next_fps(run.fps).is_some(),
        restartable: !window,
    }))
}

/// চলমান run-কে নতুন একটা FFmpeg run দিয়ে বদলানো (একই session)। নতুনটা আগে চালু হয়,
/// handover ফাইলে লেখা হয়, তারপর পুরনোটা থামে — তাই কিছু হারায় না (মাঝের দুবার রেকর্ড হওয়া
/// অংশ `session::concat_parts`-এ বাদ যায়)। handover পুরনোটা থামার আগেই লেখা, যাতে মাঝপথে
/// ক্র্যাশ হলেও recovery একই হিসাব করে। fps কমানো আর ক্যাপচার আবার চালু করা — দুটোই এটা ব্যবহার করে।
/// `new_fps` = নতুন run-এর fps।
fn swap_run(app: &AppHandle, active: &mut ActiveRecording, new_fps: u32) -> AppResult<()> {
    // পুরনো run চলতে থাকে, তাই আরও একটা-দুটো সেগমেন্ট লিখতে পারে: তাদের জায়গা রেখে নম্বর
    let new_first = session::next_segment_number(&active.session_dir) + 2;
    let new_run = spawn_run(
        app,
        &active.options,
        new_fps,
        &active.area,
        &active.session_dir,
        active.audio.clone(),
        new_first,
        active.watch.clone(),
    )?;
    let mut old = active.run.replace(new_run).expect("caller ensured a run is present");
    // নতুনটার ০ সেকেন্ড = পুরনোটার এই মুহূর্ত: পুরনোর এর পরের অংশ দুবার আছে।
    let keep_ms = active.run.as_ref().unwrap().zero_ms.saturating_sub(old.zero_ms);
    session::record_handover(
        &active.session_dir,
        session::Handover { old_first: old.first_segment, new_first, keep_ms },
    );
    stop_run(&mut old, active.audio.as_deref(), STOP_TIMEOUT);
    active.recorded_ms += keep_ms;
    active.fps = new_fps;
    Ok(())
}

/// রেকর্ডিং না থামিয়ে কম fps-এ চলে যাওয়া: নতুন FFmpeg আগে চালু (অডিওসহ), তারপর পুরনোটা থামে।
/// ফল: (আগের fps, নতুন fps)
pub(super) fn lower_fps(app: &AppHandle, slot: &Slot, recording_id: &str) -> Option<(u32, u32)> {
    let mut guard = slot.lock().unwrap();
    let active = guard.as_mut().filter(|a| a.info.id == recording_id)?;
    let from = active.run.as_ref()?.fps; // pause করা থাকলে কিছু নয়
    let to = super::fps_guard::next_fps(from)?;
    match swap_run(app, active, to) {
        Ok(()) => Some((from, to)),
        Err(e) => {
            // পুরনোটা যেমন চলছিল চলুক; কিছুক্ষণ পরে আবার চেষ্টা
            let _ = fs::write(active.session_dir.join("fps_switch_failed.txt"), format!("{}\n{}", e.code, e.detail));
            active.fps_retry_after = Some(Instant::now() + Duration::from_secs(60));
            None
        }
    }
}

/// ভিডিও ক্যাপচার আটকে গেলে একই fps-এ নতুন FFmpeg run দিয়ে আবার ফ্রেম আসা শুরু করানো।
///
/// কেন দরকার: পুরো-স্ক্রিন ক্যাপচার Windows-এর Desktop Duplication (ffmpeg `ddagrab`) দিয়ে হয়।
/// UAC-এর Secure Desktop এলে (যেমন installer "Run as administrator") Windows এই access কেড়ে
/// নেয় আর ddagrab নিজে থেকে আর ফিরে আসে না — বাকি রেকর্ডিংয়ে একটাও নতুন ভিডিও ফ্রেম আসে না,
/// অথচ অডিও চলতেই থাকে (তাই `fps_guard`-এর গতি/stall পাহারা টের পায় না)। ফ্রেম-গোনা থেমে
/// গেলে `fps_guard` এটা ডাকে, নতুন একটা ddagrab চালু হয়।
///
/// নতুন run চালু করা না গেলে (যেমন তখনো Secure Desktop) পুরনোটা চলতেই থাকে (অডিও ধরে রাখে);
/// `fps_guard` কিছুক্ষণ পর আবার চেষ্টা করবে, UAC সরে গেলে সফল হবে। ফল: সফল হলে true।
pub(super) fn restart_capture(app: &AppHandle, slot: &Slot, recording_id: &str) -> bool {
    let mut guard = slot.lock().unwrap();
    let Some(active) = guard.as_mut().filter(|a| a.info.id == recording_id) else {
        return false;
    };
    let Some(fps) = active.run.as_ref().map(|r| r.fps) else {
        return false; // pause করা
    };
    match swap_run(app, active, fps) {
        Ok(()) => true,
        Err(e) => {
            let _ = fs::write(active.session_dir.join("capture_restart_failed.txt"), format!("{}\n{}", e.code, e.detail));
            false
        }
    }
}

/// শুধু পরীক্ষার জন্য (debug build): চাপ ছাড়াই এখনই fps বদল ঘটানো, যাতে ফাঁকহীন বদল
/// শান্ত অবস্থায় মাপা যায়। release build-এ কাজ করে না।
#[tauri::command]
pub async fn debug_lower_fps(app: AppHandle, state: State<'_, RecorderState>) -> AppResult<Option<(u32, u32)>> {
    if !cfg!(debug_assertions) {
        return Err(AppError::new("not_available", ""));
    }
    let slot = state.active.clone();
    let id = slot.lock().unwrap().as_ref().map(|a| a.info.id.clone());
    let Some(id) = id else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        let r = lower_fps(&app, &slot, &id);
        if let Some((from, to)) = r {
            let _ = app.emit(EVENT_FPS_LOWERED, serde_json::json!({ "from": from, "to": to }));
        }
        Ok(r)
    })
    .await
    .map_err(AppError::internal)?
}

fn finish_recording(mut active: ActiveRecording) -> AppResult<(RecordingResult, Option<PathBuf>)> {
    active.watch.done.store(true, Ordering::SeqCst);
    let camera = active.camera.take().and_then(CameraRecording::finish);
    let unexpected_stop = active.watch.reported.load(Ordering::SeqCst);
    if let Some(mut run) = active.run.take() {
        stop_run(&mut run, active.audio.as_deref(), STOP_TIMEOUT);
        active.recorded_ms += run.progress.lock().unwrap().out_time_ms;
    }
    // ক্যামেরা: বেশিরভাগ সেগমেন্টে বাবল আগেই বসানো, এখন শুধু বাকিগুলো (শেষ কয়েক সেকেন্ড)
    let composited = match active.compositor.take() {
        Some(c) => c.finish(camera.clone()),
        None => Default::default(),
    };

    active.info.status = SessionStatus::Finalizing;
    session::write_info(&active.session_dir, &active.info);

    let segments = session::segment_files(&active.session_dir);
    if segments.is_empty() {
        let log = fs::read_to_string(active.session_dir.join(session::LOG_FILE)).unwrap_or_default();
        let _ = fs::remove_dir_all(&active.session_dir);
        return Err(AppError::new("no_segments", ffmpeg::tail(&log, 8)));
    }

    // বাবল বসানো সেগমেন্ট থাকলে সেটা, না থাকলে (ব্যর্থ হলে) আসলটা;
    // fps বদলের সময় দুবার রেকর্ড হওয়া অংশ বাদ
    let parts = session::concat_parts(&active.session_dir, &segments, |i, p| {
        composited.get(&i).cloned().unwrap_or_else(|| p.to_path_buf())
    });
    // জোড়া লাগানো ব্যর্থ হলে সেশন ফোল্ডার মুছব না, পরে recovery দিয়ে ফিরিয়ে আনা যাবে
    session::concat_to_mp4(&active.session_dir, &parts, &active.info.output_path)?;
    let camera_file = camera.and_then(|c| keep_camera_file(&c.path, &active.info.output_path));

    let size_bytes = fs::metadata(&active.info.output_path)
        .map(|m| m.len())
        .unwrap_or(0);
    let _ = fs::remove_dir_all(&active.session_dir);
    // FFmpeg-এর progress আধা সেকেন্ড পরপর আসে, তাই প্রতিটা run-এর শেষটুকু বাদ পড়ত।
    // আসল দৈর্ঘ্য তৈরি হওয়া ফাইল থেকেই মাপা।
    let duration_ms =
        ffmpeg::probe_duration_ms(&active.info.output_path).unwrap_or(active.recorded_ms);

    Ok((
        RecordingResult {
            path: active.info.output_path.to_string_lossy().into_owned(),
            size_bytes,
            duration_ms,
            segments: segments.len(),
            unexpected_stop,
        },
        camera_file,
    ))
}

/// অ্যাপ বন্ধ হওয়ার সময় চলমান রেকর্ডিং নিরাপদে থামানো।
/// সেগমেন্টগুলো থেকে যায়, পরের বার অ্যাপ খুললে recovery ফিরিয়ে আনার প্রস্তাব দেয়।
pub fn shutdown(state: &RecorderState) {
    // speed বদলানো চললে থামানো, যাতে অর্ধেক লেখা `.part.mp4` ফাইল পড়ে না থাকে।
    // আসল (1x) ফাইলটা অক্ষত থাকে।
    if state.exporting.load(Ordering::SeqCst) {
        state.export_cancel.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_secs(2);
        while state.exporting.load(Ordering::SeqCst) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    if let Some(mut active) = state.active.lock().unwrap().take() {
        active.watch.done.store(true, Ordering::SeqCst);
        if let Some(mut run) = active.run.take() {
            stop_run(&mut run, active.audio.as_deref(), Duration::from_secs(3));
        }
        active.info.status = SessionStatus::Interrupted;
        session::write_info(&active.session_dir, &active.info);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// আসল স্ক্রিন ৪ সেকেন্ড রেকর্ড করে MP4 বানায় (মেশিন টেস্ট → রেকর্ড → 'q' দিয়ে থামানো → জোড়া লাগানো)।
    /// স্ক্রিন রেকর্ড করে বলে সাধারণ `cargo test`-এ চলে না। চালাতে:
    /// `RECAPTURE_FFMPEG=<ffmpeg.exe> cargo test -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn records_screen_to_mp4() {
        let profile = encoder_probe::probe_machine().expect("machine probe");
        println!(
            "capture={:?} encoder={:?}\ntests={:#?}",
            profile.capture, profile.encoder, profile.tests
        );

        let dir = std::env::temp_dir().join(format!("sr-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let options = StartOptions {
            quality: Quality::Medium,
            encoder: profile.encoder,
            capture: profile.capture,
            output_dir: dir.to_string_lossy().into_owned(),
            with_audio: false,
            target: Target::Screen,
            camera: None,
        };
        let area = ScreenArea { x: 0, y: 0, width: 1920, height: 1080 };
        let args = build_args(&options, options.quality.fps(), &area, &dir, None, 0);

        let mut child = ffmpeg::command()
            .unwrap()
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            BufReader::new(stdout)
                .lines()
                .map_while(Result::ok)
                .filter(|l| ["fps=", "drop_frames=", "speed=", "out_time="].iter().any(|k| l.starts_with(k)))
                .collect::<Vec<_>>()
        });

        std::thread::sleep(Duration::from_secs(4));
        child.stdin.take().unwrap().write_all(b"q").unwrap();
        let status = child.wait().unwrap();
        let lines = reader.join().unwrap();
        println!("last progress: {}", lines[lines.len().saturating_sub(4)..].join(" | "));
        assert!(status.success(), "ffmpeg exit: {status}");

        let segments = session::segment_files(&dir);
        assert!(!segments.is_empty(), "no segments");
        let out = dir.join("test.mp4");
        session::concat_to_mp4(&dir, &segments, &out).expect("concat");

        let size = fs::metadata(&out).unwrap().len();
        let info = ffmpeg::run(&["-i".into(), out.to_string_lossy().into_owned()], Duration::from_secs(10)).unwrap();
        println!(
            "size={size} bytes\n{}",
            info.stderr
                .lines()
                .filter(|l| l.contains("Duration") || l.contains("Stream"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        assert!(size > 10_000);
        fs::remove_dir_all(&dir).ok();
    }

    /// অডিও-ভিডিও sync মাপা: ffplay প্রতি সেকেন্ডে একসাথে সাদা ফ্ল্যাশ + বিপ দেখায়/বাজায়,
    /// আমরা স্ক্রিন + সিস্টেম সাউন্ড রেকর্ড করে দুটোর শুরুর সময়ের পার্থক্য মাপি।
    /// `RECAPTURE_FFMPEG=.. FFPLAY=.. cargo test measures_av_sync -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn measures_av_sync() {
        use crate::audio::commands::{start_engine, AudioConfig};

        let ffplay = std::env::var("FFPLAY").expect("FFPLAY env var");
        let seconds: u64 = std::env::var("SYNC_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(10);
        let profile = encoder_probe::probe_machine().expect("probe");

        let (engine, report) = start_engine(
            Arc::new(|_| {}),
            AudioConfig {
                mic_enabled: false,
                mic_device_id: None,
                system_enabled: true,
                noise_suppression: false,
                mic_volume: 1.0,
                system_volume: 1.0,
            },
        );
        assert!(report.system.running, "system audio: {:?}", report.system.error);
        let shared = engine.shared();

        // প্রতি সেকেন্ডের শুরুতে 100ms সাদা পর্দা + 1 kHz বিপ
        let graph = "color=c=black:s=640x480:r=60[b];color=c=white:s=640x480:r=60[w];\
                     [b][w]overlay=enable='lt(mod(t,1),0.1)'[out0];\
                     sine=f=1000:sample_rate=48000,volume=volume=0:enable='gte(mod(t,1),0.1)'[out1]";
        let mut player = std::process::Command::new(&ffplay)
            .args(["-hide_banner", "-loglevel", "error", "-alwaysontop", "-left", "200", "-top", "200", "-f", "lavfi", graph])
            .spawn()
            .expect("ffplay");
        std::thread::sleep(Duration::from_secs(2));

        let dir = std::env::temp_dir().join(format!("sr-sync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let options = StartOptions {
            quality: Quality::Medium,
            encoder: profile.encoder,
            capture: profile.capture,
            output_dir: dir.to_string_lossy().into_owned(),
            with_audio: true,
            target: Target::Screen,
            camera: None,
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let area = ScreenArea { x: 0, y: 0, width: 1920, height: 1080 };
        let args = build_args(&options, options.quality.fps(), &area, &dir, Some(port), 0);
        let mut child = ffmpeg::command()
            .unwrap()
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stream = accept_audio(&listener, &mut child).expect("audio connect");
        let sink = shared.attach_sink(stream);

        std::thread::sleep(Duration::from_secs(seconds));
        child.stdin.take().unwrap().write_all(b"q").unwrap();
        let status = child.wait().unwrap();
        shared.detach_sink(sink);
        let _ = player.kill();
        drop(engine);
        assert!(status.success(), "ffmpeg: {status}");

        let segments = session::segment_files(&dir);
        let out = dir.join("sync.mp4");
        session::concat_to_mp4(&dir, &segments, &out).expect("concat");
        let info = ffmpeg::run(&["-i".into(), out.to_string_lossy().into_owned()], Duration::from_secs(10)).unwrap();
        println!("{}", info.stderr.lines().filter(|l| l.contains("Duration") || l.contains("Stream")).collect::<Vec<_>>().join("\n"));

        // ভিডিও: প্রতি ফ্রেমের গড় উজ্জ্বলতা → ফ্ল্যাশ শুরুর সময়
        let yavg = dir.join("yavg.txt");
        let filter = format!(
            "crop=200:200:300:300,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file='{}'",
            yavg.to_string_lossy().replace('\\', "/").replace(':', "\\:")
        );
        let r = ffmpeg::run(&["-i".into(), out.to_string_lossy().into_owned(), "-an".into(), "-vf".into(), filter, "-f".into(), "null".into(), "-".into()], Duration::from_secs(120)).unwrap();
        assert!(r.success, "{}", ffmpeg::tail(&r.stderr, 5));
        let text = fs::read_to_string(&yavg).unwrap();
        let mut frames: Vec<(f64, f64)> = Vec::new();
        let mut t = 0.0;
        for line in text.lines() {
            if let Some(p) = line.split("pts_time:").nth(1) {
                t = p.trim().parse().unwrap_or(t);
            } else if let Some(v) = line.split('=').nth(1) {
                frames.push((t, v.trim().parse().unwrap_or(0.0)));
            }
        }
        let (lo, hi) = frames.iter().fold((f64::MAX, f64::MIN), |(a, b), &(_, y)| (a.min(y), b.max(y)));
        let mid = (lo + hi) / 2.0;
        let video_onsets: Vec<f64> = frames.windows(2).filter(|w| w[0].1 < mid && w[1].1 >= mid).map(|w| w[1].0).collect();

        // অডিও: 48 kHz mono-তে নামিয়ে বিপ শুরুর সময়
        let raw = dir.join("audio.raw");
        let r = ffmpeg::run(&["-i".into(), out.to_string_lossy().into_owned(), "-vn".into(), "-af".into(), "bandpass=f=1000:width_type=q:width=8".into(), "-ac".into(), "1".into(), "-ar".into(), "48000".into(), "-f".into(), "f32le".into(), raw.to_string_lossy().into_owned()], Duration::from_secs(60)).unwrap();
        assert!(r.success);
        let bytes = fs::read(&raw).unwrap();
        let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let peak = samples.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        let mut audio_onsets = Vec::new();
        let mut quiet_run = 48_000usize;
        for (i, s) in samples.iter().enumerate() {
            if s.abs() > peak * 0.3 {
                if quiet_run > 24_000 {
                    audio_onsets.push(i as f64 / 48_000.0);
                }
                quiet_run = 0;
            } else {
                quiet_run += 1;
            }
        }

        let diffs: Vec<f64> = audio_onsets
            .iter()
            .filter_map(|a| {
                video_onsets
                    .iter()
                    .map(|v| a - v)
                    .min_by(|x, y| x.abs().total_cmp(&y.abs()))
                    .filter(|d| d.abs() < 0.5)
            })
            .collect();
        println!("video onsets: {:?}", video_onsets.iter().map(|v| format!("{v:.3}")).collect::<Vec<_>>());
        println!("audio onsets: {:?}", audio_onsets.iter().map(|v| format!("{v:.3}")).collect::<Vec<_>>());
        println!("audio - video (ms): {:?}", diffs.iter().map(|d| (d * 1000.0).round()).collect::<Vec<_>>());
        if !diffs.is_empty() {
            let mean = diffs.iter().sum::<f64>() / diffs.len() as f64;
            println!("MEAN OFFSET: {:.0} ms (positive = audio late)", mean * 1000.0);
        }
        assert!(!diffs.is_empty(), "no matched onsets");
        fs::remove_dir_all(&dir).ok();
    }
}
