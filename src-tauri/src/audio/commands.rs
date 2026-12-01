//! অডিও engine চালু/বন্ধ আর UI-এর command।

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use super::capture::{self, SourceKind};
use super::devices::{self, AudioDevices};
use super::mixer::{self, AudioEvent, EventSink, Shared};
use crate::error::{AppError, AppResult};
use crate::recorder::RecorderState;

pub const EVENT_DEVICE_ERROR: &str = "audio://device-error";

/// মাইক/সিস্টেম সাউন্ড চালু করার চেষ্টা (প্রথমটা + আবার চেষ্টা)
const OPEN_ATTEMPTS: u32 = 3;
const OPEN_RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(400);

/// অডিও thread-এ COM "multithreaded" (MTA) হিসেবে চালু রাখা।
///
/// cpal নিজে STA চায়, কিন্তু আগে থেকে MTA থাকলে সেটাই মেনে নেয়। এই thread কোনো Windows message
/// চালায় না (শুধু channel-এ অপেক্ষা করে), তাই STA এর জন্য ভুল: Bluetooth headset বা FxSound-এর
/// মতো virtual ডিভাইস চালু হতে গিয়ে তখন "Cannot change thread mode" (RPC_E_CHANGED_MODE) দিত,
/// আর রেকর্ডিং নীরবে অডিও ছাড়া হতো। Microsoft-এর WASAPI উদাহরণগুলোও MTA ব্যবহার করে।
struct MtaCom(bool);

impl MtaCom {
    fn init() -> Self {
        #[cfg(windows)]
        {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
            MtaCom(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
        #[cfg(not(windows))]
        MtaCom(false)
    }
}

impl Drop for MtaCom {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.0 {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioConfig {
    pub mic_enabled: bool,
    pub mic_device_id: Option<String>,
    pub system_enabled: bool,
    pub noise_suppression: bool,
    pub mic_volume: f32,
    pub system_volume: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceReport {
    pub running: bool,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    /// সেভ করা মাইক পাওয়া যায়নি, ডিফল্ট মাইক ব্যবহার হচ্ছে
    pub fell_back: bool,
    pub error: Option<AppError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStartReport {
    pub mic: SourceReport,
    pub system: SourceReport,
}

pub(crate) struct Engine {
    shared: Arc<Shared>,
    stop_capture: mpsc::Sender<()>,
    capture_thread: Option<JoinHandle<()>>,
    mixer_thread: Option<JoinHandle<()>>,
    has_source: bool,
}

impl Engine {
    #[cfg(test)]
    pub(crate) fn shared(&self) -> Arc<Shared> {
        self.shared.clone()
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shared.request_stop();
        let _ = self.stop_capture.send(());
        if let Some(t) = self.capture_thread.take() {
            let _ = t.join();
        }
        if let Some(t) = self.mixer_thread.take() {
            let _ = t.join();
        }
    }
}

#[derive(Default)]
pub struct AudioState {
    engine: Mutex<Option<Engine>>,
}

impl AudioState {
    /// রেকর্ডিংয়ের জন্য: অন্তত একটা উৎস চললে mixer-এর shared অবস্থা
    pub fn active_shared(&self) -> Option<Arc<Shared>> {
        self.engine
            .lock()
            .unwrap()
            .as_ref()
            .filter(|e| e.has_source)
            .map(|e| e.shared.clone())
    }
}

#[tauri::command]
pub async fn audio_devices() -> AudioDevices {
    let r = tauri::async_runtime::spawn_blocking(devices::list)
        .await
        .unwrap_or(AudioDevices {
            inputs: Vec::new(),
            output: None,
        });
    r
}

#[tauri::command]
pub async fn audio_start(
    app: AppHandle,
    state: State<'_, AudioState>,
    recorder: State<'_, RecorderState>,
    config: AudioConfig,
) -> AppResult<AudioStartReport> {
    // রেকর্ডিং চলার সময় ডিভাইস বদলানো যাবে না (সেটিং লক)
    if recorder.is_busy() {
        return Err(AppError::new("recording_active", ""));
    }
    // পুরোনো engine আগে বন্ধ (ডিভাইস ছেড়ে দিতে)
    let old = state.engine.lock().unwrap().take();
    drop(old);

    let events = app_events(app);
    let (engine, report) =
        tauri::async_runtime::spawn_blocking(move || start_engine(events, config))
            .await
            .map_err(AppError::internal)?;
    *state.engine.lock().unwrap() = Some(engine);
    Ok(report)
}

#[tauri::command]
pub fn audio_stop(state: State<'_, AudioState>, recorder: State<'_, RecorderState>) {
    if recorder.is_busy() {
        return;
    }
    let old = state.engine.lock().unwrap().take();
    drop(old);
}

/// ভলিউম আর নয়েজ কমানো: রেকর্ডিং চলার সময়ও বদলানো যায়
#[tauri::command]
pub fn audio_set_mix(
    state: State<'_, AudioState>,
    mic_volume: f32,
    system_volume: f32,
    noise_suppression: bool,
) {
    if let Some(e) = state.engine.lock().unwrap().as_ref() {
        e.shared.set_gains(mic_volume, system_volume);
        e.shared
            .noise_suppression
            .store(noise_suppression, std::sync::atomic::Ordering::Relaxed);
    }
}

/// অডিও ঘটনাগুলো UI-তে event হিসেবে পাঠানো
fn app_events(app: AppHandle) -> EventSink {
    Arc::new(move |event| {
        let _ = match event {
            AudioEvent::Levels(levels) => app.emit(mixer::EVENT_LEVELS, levels),
            AudioEvent::SinkLost => app.emit(mixer::EVENT_SINK_LOST, ()),
            AudioEvent::DeviceError { source, detail } => app.emit(
                EVENT_DEVICE_ERROR,
                serde_json::json!({ "source": source, "detail": detail }),
            ),
        };
    })
}

pub(crate) fn start_engine(events: EventSink, config: AudioConfig) -> (Engine, AudioStartReport) {
    let shared = Arc::new(Shared::new(
        config.mic_volume,
        config.system_volume,
        config.noise_suppression,
    ));

    // cpal stream সব platform-এ Send নয়, তাই নিজস্ব thread-এ তৈরি করে সেখানেই রাখা হয়
    let (ready_tx, ready_rx) = mpsc::channel::<AudioStartReport>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let shared_c = shared.clone();
    let events_c = events.clone();
    let capture_thread = std::thread::Builder::new()
        .name("audio-capture".into())
        .spawn(move || {
            // cpal-এর আগেই এই thread-এ COM চালু (সবার শেষে বন্ধ হয়, তাই প্রথমে)
            let _com = MtaCom::init();
            let mut streams = Vec::new();
            let mut report = AudioStartReport {
                mic: empty_report(),
                system: empty_report(),
            };

            // হেডফোন লাগানো বা ডিফল্ট স্পিকার বদলের মুহূর্তে Windows কিছুক্ষণ ডিভাইস দেয় না:
            // ব্যর্থ হলে একটু থেমে নতুন করে খুঁজে আবার চেষ্টা
            if config.mic_enabled {
                for attempt in 0..OPEN_ATTEMPTS {
                    if attempt > 0 {
                        std::thread::sleep(OPEN_RETRY_DELAY);
                    }
                    let (device, fell_back) = devices::find_input(config.mic_device_id.as_deref());
                    report.mic = open_source(
                        SourceKind::Mic,
                        device,
                        fell_back,
                        &shared_c,
                        &events_c,
                        &mut streams,
                    );
                    if report.mic.running {
                        break;
                    }
                }
            }
            if config.system_enabled {
                for attempt in 0..OPEN_ATTEMPTS {
                    if attempt > 0 {
                        std::thread::sleep(OPEN_RETRY_DELAY);
                    }
                    report.system = open_source(
                        SourceKind::System,
                        devices::default_output(),
                        false,
                        &shared_c,
                        &events_c,
                        &mut streams,
                    );
                    if report.system.running {
                        break;
                    }
                }
            }

            let _ = ready_tx.send(report);
            let _ = stop_rx.recv(); // বন্ধ করতে বলা পর্যন্ত stream খোলা রাখা
            drop(streams);
        })
        .expect("spawn audio capture thread");

    let report = ready_rx.recv().unwrap_or(AudioStartReport {
        mic: empty_report(),
        system: empty_report(),
    });
    let has_source = report.mic.running || report.system.running;
    let mixer_thread = mixer::spawn_mixer(shared.clone(), events);

    (
        Engine {
            shared,
            stop_capture: stop_tx,
            capture_thread: Some(capture_thread),
            mixer_thread: Some(mixer_thread),
            has_source,
        },
        report,
    )
}

fn empty_report() -> SourceReport {
    SourceReport {
        running: false,
        device_id: None,
        device_name: None,
        fell_back: false,
        error: None,
    }
}

fn open_source(
    kind: SourceKind,
    device: Option<cpal::Device>,
    fell_back: bool,
    shared: &Arc<Shared>,
    events: &EventSink,
    streams: &mut Vec<cpal::Stream>,
) -> SourceReport {
    let mut report = empty_report();
    report.fell_back = fell_back;

    let Some(device) = device else {
        report.error = Some(AppError::new(
            match kind {
                SourceKind::Mic => "mic_not_found",
                SourceKind::System => "system_audio_failed",
            },
            "no device",
        ));
        return report;
    };
    if let Some(info) = devices::info(&device, None) {
        report.device_id = Some(info.id);
        report.device_name = Some(info.name);
    }

    // চলার মাঝে ডিভাইস খুলে ফেললে UI-কে জানানো; রেকর্ডিং থামে না, ওই উৎস নীরব হয়ে যায়।
    // শুধু সতর্কবার্তা (xrun ইত্যাদি) হলে কিছু করা হয় না, আর আসল error একবারই জানানো হয়।
    // আগে প্রতিটা xrun-এ UI engine আবার চালু করত, নতুন stream আবার xrun দিত: অসীম লুপ।
    let ev = events.clone();
    let reported = std::sync::atomic::AtomicBool::new(false);
    let on_error = move |e: cpal::Error| {
        if !is_fatal(&e) {
            return;
        }
        if reported.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        ev(AudioEvent::DeviceError {
            source: kind.as_str(),
            detail: e.to_string(),
        })
    };

    match capture::start(kind, &device, shared.clone(), on_error) {
        Ok(stream) => {
            streams.push(stream);
            report.running = true;
        }
        Err(e) => report.error = Some(e),
    }
    report
}

/// stream কি আর কাজ করছে না (ডিভাইস খুলে ফেলা ইত্যাদি)?
/// xrun (buffer-এ ছোট ফাঁক), নিজে থেকে নতুন ডিভাইসে চলে যাওয়া, বা real-time
/// অগ্রাধিকার না পাওয়া শুধু সতর্কবার্তা: stream চলতেই থাকে, নতুন করে চালু করার দরকার নেই।
fn is_fatal(e: &cpal::Error) -> bool {
    use cpal::ErrorKind as K;
    !matches!(e.kind(), K::Xrun | K::DeviceChanged | K::RealtimeDenied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn xrun_is_not_fatal_but_device_loss_is() {
        use cpal::ErrorKind as K;
        assert!(!is_fatal(&K::Xrun.into()));
        assert!(!is_fatal(&K::DeviceChanged.into()));
        assert!(!is_fatal(&K::RealtimeDenied.into()));
        assert!(is_fatal(&K::DeviceNotAvailable.into()));
        assert!(is_fatal(&K::StreamInvalidated.into()));
    }

    /// আসল মাইক + সিস্টেম সাউন্ড (RNNoise চালু) ৩ সেকেন্ড চালিয়ে লেভেল আসছে কিনা দেখা।
    /// `cargo test mic_and_system_engine -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn mic_and_system_engine() {
        let levels = Arc::new(Mutex::new(Vec::new()));
        let l2 = levels.clone();
        let events: EventSink = Arc::new(move |e| {
            if let AudioEvent::Levels(l) = e {
                l2.lock().unwrap().push(l);
            }
        });
        println!("devices: {:#?}", devices::list());
        let (engine, report) = start_engine(
            events,
            AudioConfig {
                mic_enabled: true,
                mic_device_id: None,
                system_enabled: true,
                noise_suppression: true,
                mic_volume: 1.0,
                system_volume: 1.0,
            },
        );
        println!("report: {report:#?}");
        std::thread::sleep(Duration::from_secs(3));
        drop(engine);
        let levels = levels.lock().unwrap();
        let max_mic = levels.iter().fold(0.0f32, |m, l| m.max(l.mic));
        println!("level events: {}, max mic peak: {max_mic:.4}", levels.len());
        assert!(report.mic.running || report.mic.error.is_some());
        assert!(levels.len() >= 30, "levels should arrive ~15/s");
    }
}
