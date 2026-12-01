//! উইন্ডো রেকর্ডিং + ক্যামেরা: রেকর্ডিং চলার সময়েই পেছনে ক্যামেরা বাবল বসানো।
//!
//! আগে পুরো ভিডিওতে বাবল বসানো হতো সেভ করার সময়: ৩০ মিনিটের রেকর্ডিংয়ে কয়েক মিনিট অপেক্ষা।
//! এখন প্রতিটা সেগমেন্ট (১০ সেকেন্ড) শেষ হলেই পেছনের একটা thread সেটাতে বাবল বসিয়ে
//! `cseg_XXXXX.ts` লেখে। Stop চাপলে শুধু শেষ সেগমেন্টটা বাকি থাকে, তাই রেকর্ডিং যত লম্বাই হোক
//! সেভ হতে কয়েক সেকেন্ড লাগে।
//!
//! রেকর্ডিং যেন কখনো না আটকায়:
//! - পেছনের FFmpeg "below normal" priority-তে চলে, রেকর্ডিং আর অন্য অ্যাপ আগে CPU পায়।
//! - একসাথে একটাই সেগমেন্ট তৈরি হয়।
//! - কোনো সেগমেন্টে বাবল বসানো ব্যর্থ হলে সেখানে আসল সেগমেন্টই থাকে (ভিডিও কখনো হারায় না)।

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::camera_track::{self, CameraTrack};
use super::export::{self, ExportError};
use super::ffmpeg;
use super::presets::{self, Encoder, Quality};
use super::session;

/// ক্যামেরাসহ উইন্ডো রেকর্ডিংয়ে সেগমেন্টের দৈর্ঘ্য: Stop-এর পর বড়জোর এটুকু বাকি থাকে।
/// keyframe প্রতি ৫ সেকেন্ডে (presets::KEYFRAME_SECONDS), তাই ৫ = সবচেয়ে ছোট পরিষ্কার সেগমেন্ট;
/// ছোট হলে পেছনের কম-priority compositing সহজে তাল রাখে আর Stop-এর tail ছোট থাকে।
pub const SEGMENT_SECONDS: u32 = 5;
/// ক্যামেরার টুকরো প্রতি সেকেন্ডে আসে: সেগমেন্টের শেষের পর এতটা পর্যন্ত ক্যামেরা এসে গেলে শুরু
const CAMERA_MARGIN_MS: u64 = 1500;
/// ক্যামেরা আর না এলে (যেমন ক্যামেরা খুলে ফেলা হয়েছে) এতক্ষণ পরে যা আছে তা দিয়েই
const CAMERA_WAIT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(500);
const LOG_FILE: &str = "composite.log";

pub struct Compositor {
    shared: Arc<Shared>,
    worker: Option<JoinHandle<()>>,
}

struct Shared {
    dir: PathBuf,
    encoder: Encoder,
    quality: Quality,
    state: Mutex<State>,
    wake: Condvar,
}

#[derive(Default)]
struct State {
    track: Option<CameraTrack>,
    /// প্রতিটা FFmpeg run: প্রথম সেগমেন্টের নম্বর আর ভিডিওর ০ সেকেন্ড কখন (Unix ms)
    runs: Vec<(u32, u64)>,
    /// একটা run এখন সেগমেন্ট লিখছে (তার শেষ সেগমেন্ট এখনো অসম্পূর্ণ)
    live: bool,
    /// ক্যামেরার শেষ টুকরো কখন এসেছে (Unix ms)
    camera_until_ms: u64,
    finishing: bool,
    cancelled: bool,
    /// সেগমেন্ট নম্বর → বাবলসহ সেগমেন্ট
    done: BTreeMap<u32, PathBuf>,
}

impl Compositor {
    pub fn start(dir: PathBuf, encoder: Encoder, quality: Quality) -> Self {
        let shared = Arc::new(Shared { dir, encoder, quality, state: Mutex::default(), wake: Condvar::new() });
        let s = shared.clone();
        let worker = std::thread::Builder::new()
            .name("camera-composite".into())
            .spawn(move || work(&s))
            .ok();
        Self { shared, worker }
    }

    fn update(&self, f: impl FnOnce(&mut State)) {
        f(&mut self.shared.state.lock().unwrap());
        self.shared.wake.notify_all();
    }

    /// নতুন FFmpeg run শুরু হয়েছে (রেকর্ডিং শুরু বা resume)
    pub fn run_started(&self, first_segment: u32, video_zero_ms: u64) {
        self.update(|s| {
            s.runs.push((first_segment, video_zero_ms));
            s.live = true;
        });
    }

    /// run বন্ধ (pause): তার শেষ সেগমেন্টও এখন সম্পূর্ণ
    pub fn run_stopped(&self) {
        self.update(|s| s.live = false);
    }

    /// ক্যামেরার একটা টুকরো ফাইলে লেখা হয়েছে
    pub fn camera_arrived(&self, track: Option<CameraTrack>, now_ms: u64) {
        self.update(|s| {
            if s.track.is_none() {
                s.track = track;
            }
            s.camera_until_ms = now_ms;
        });
    }

    /// রেকর্ডিং শেষ: বাকি সেগমেন্টগুলো এখনই (পুরো গতিতে) তৈরি করে, সব শেষ হলে ফেরে।
    /// ফল: সেগমেন্ট নম্বর → বাবলসহ সেগমেন্ট। ক্যামেরা কিছুই রেকর্ড না হলে খালি।
    pub fn finish(mut self, track: Option<CameraTrack>) -> BTreeMap<u32, PathBuf> {
        self.update(|s| {
            s.live = false;
            s.finishing = true;
            match track {
                Some(t) => s.track = Some(t),
                None => s.cancelled = true,
            }
        });
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
        let done = std::mem::take(&mut self.shared.state.lock().unwrap().done);
        if self.shared.state.lock().unwrap().cancelled {
            done.values().for_each(|p| {
                let _ = fs::remove_file(p);
            });
            return BTreeMap::new();
        }
        done
    }
}

impl Drop for Compositor {
    fn drop(&mut self) {
        // finish ছাড়া বাদ পড়লে (অ্যাপ বন্ধ): পেছনের কাজ থামানো
        self.shared.state.lock().unwrap().cancelled = true;
        self.shared.wake.notify_all();
    }
}

/// একটা সেগমেন্ট সম্পর্কে যা জানা দরকার
#[derive(Clone)]
struct SegInfo {
    duration_ms: u64,
    size: (u32, u32),
    audio: bool,
}

fn probe(path: &Path) -> Option<SegInfo> {
    let out = ffmpeg::run(&["-i".into(), path.to_string_lossy().into_owned()], Duration::from_secs(15)).ok()?;
    Some(SegInfo {
        duration_ms: ffmpeg::parse_duration_ms(&out.stderr)?,
        size: ffmpeg::parse_video_size(&out.stderr)?,
        audio: out.stderr.lines().any(|l| l.contains("Stream #") && l.contains("Audio:")),
    })
}

fn work(shared: &Shared) {
    let mut next: u32 = 0;
    // ভিডিওর শুরু থেকে `next` সেগমেন্টের শুরু পর্যন্ত (ms)
    let mut timeline_ms: u64 = 0;
    // run-এর প্রথম সেগমেন্ট নম্বর → সেই run ভিডিওর কোথায় শুরু
    let mut run_starts: HashMap<u32, u64> = HashMap::new();
    let mut probed: Option<(u32, SegInfo)> = None;
    let mut ready_since: Option<(u32, Instant)> = None;
    let mut masks: Option<(u32, PathBuf, PathBuf)> = None;

    loop {
        // ১. পরের সেগমেন্ট আর সেটা এখন তৈরি করা যায় কিনা
        let segs: Vec<(u32, PathBuf)> = session::segment_files(&shared.dir)
            .into_iter()
            .filter_map(|p| Some((session::segment_index(&p)?, p)))
            .filter(|(i, _)| *i >= next)
            .collect();
        let (job, finishing) = {
            let st = shared.state.lock().unwrap();
            if st.cancelled {
                return;
            }
            let finishing = st.finishing;
            let job = segs.first().cloned().filter(|_| finishing || segs.len() > 1 || !st.live);
            if job.is_none() && finishing {
                return;
            }
            let run = job
                .as_ref()
                .and_then(|(i, _)| st.runs.iter().rev().find(|(first, _)| first <= i).copied());
            (job.zip(run).zip(st.track.clone()).map(|((j, r), t)| (j, r, t, st.camera_until_ms)), finishing)
        };
        let Some(((idx, path), (run_first, run_zero_ms), track, camera_until_ms)) = job else {
            wait(shared);
            continue;
        };

        // ২. সেগমেন্টের দৈর্ঘ্য আর মাপ (একবারই মাপা)
        let info = match &probed {
            Some((i, info)) if *i == idx => info.clone(),
            _ => match probe(&path) {
                Some(info) => {
                    probed = Some((idx, info.clone()));
                    info
                }
                None => {
                    // পড়া গেল না: আসলটাই থাকবে, পরেরটায় যাওয়া (দৈর্ঘ্য না জানায় সময়ের হিসাবও থামে)
                    log(shared, &format!("seg {idx}: could not read"));
                    next = idx + 1;
                    continue;
                }
            },
        };
        let run_start = *run_starts.entry(run_first).or_insert(timeline_ms);
        let into_run_ms = timeline_ms - run_start;
        let seek_ms = camera_track::camera_seek_ms(run_zero_ms, into_run_ms, track.started_ms);

        // ৩. রেকর্ডিং চলছে: এই সেগমেন্টের পুরো সময়ের ক্যামেরা এসে গেছে কিনা
        if !finishing {
            let seg_end_wall = run_zero_ms + into_run_ms + info.duration_ms;
            let since = match ready_since {
                Some((i, t)) if i == idx => t,
                _ => {
                    ready_since = Some((idx, Instant::now()));
                    Instant::now()
                }
            };
            if camera_until_ms < seg_end_wall + CAMERA_MARGIN_MS && since.elapsed() < CAMERA_WAIT {
                wait(shared);
                continue;
            }
        }

        // ৪. বাবল বসানো
        let (size, x, y) = camera_track::bubble_pixels(track.placement, info.size.0, info.size.1);
        if masks.as_ref().map(|m| m.0) != Some(size) {
            match camera_track::write_masks(&shared.dir, size, track.spec.shape) {
                Ok((m, r)) => masks = Some((size, m, r)),
                Err(e) => {
                    log(shared, &format!("masks: {}", e.detail));
                    return;
                }
            }
        }
        let (_, mask, ring) = masks.as_ref().unwrap();
        let out = shared.dir.join(format!("cseg_{idx:05}.ts"));
        let layer = Layer { track: &track, seek_ms, size, x, y, mask, ring };
        match composite(shared, &path, &out, &info, &layer, !finishing) {
            Ok(()) => {
                shared.state.lock().unwrap().done.insert(idx, out);
            }
            Err(detail) => log(shared, &format!("seg {idx}: {detail}")),
        }
        timeline_ms += info.duration_ms;
        next = idx + 1;
    }
}

fn wait(shared: &Shared) {
    let st = shared.state.lock().unwrap();
    let _ = shared.wake.wait_timeout(st, POLL);
}

fn log(shared: &Shared, line: &str) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(shared.dir.join(LOG_FILE)) {
        let _ = writeln!(f, "{line}");
    }
}

struct Layer<'a> {
    track: &'a CameraTrack,
    seek_ms: i64,
    size: u32,
    x: i64,
    y: i64,
    mask: &'a Path,
    ring: &'a Path,
}

/// একটা সেগমেন্টে বাবল বসানো। hardware encoder ব্যর্থ হলে একবার CPU (x264) দিয়ে।
fn composite(
    shared: &Shared,
    input: &Path,
    output: &Path,
    info: &SegInfo,
    layer: &Layer,
    background: bool,
) -> Result<(), String> {
    let part = output.with_extension("part.ts");
    let mut encoders = vec![shared.encoder];
    if shared.encoder != Encoder::X264 {
        encoders.push(Encoder::X264);
    }
    let mut last_err = String::new();
    for enc in encoders {
        let args = segment_args(input, &part, info, layer, enc, shared.quality);
        let cmd = if background { ffmpeg::background_command() } else { ffmpeg::command() }
            .map_err(|e| e.detail)?;
        match export::run_command(cmd, &args, 0, &AtomicBool::new(false), |_| {}) {
            Ok(()) => return fs::rename(&part, output).map_err(|e| e.to_string()),
            Err(ExportError::Failed(d)) => {
                let _ = fs::remove_file(&part);
                last_err = format!("{}: {d}", enc.ffmpeg_name());
            }
            Err(ExportError::Cancelled) => return Err("cancelled".into()),
        }
    }
    Err(last_err)
}

/// FFmpeg argument: সেগমেন্ট (0) + ক্যামেরা (1) + মাস্ক (2) + রিং (3) → বাবলসহ সেগমেন্ট
fn segment_args(
    input: &Path,
    output: &Path,
    info: &SegInfo,
    layer: &Layer,
    encoder: Encoder,
    quality: Quality,
) -> Vec<String> {
    let fps = quality.fps();
    let dur = info.duration_ms as f64 / 1000.0;
    let mut args: Vec<String> = ["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y", "-i"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    args.push(input.to_string_lossy().into_owned());
    args.extend(camera_track::segment_camera_args(&layer.track.path, layer.seek_ms, info.duration_ms));
    for img in [layer.mask, layer.ring] {
        args.extend(["-loop".into(), "1".into(), "-i".into(), img.to_string_lossy().into_owned()]);
    }
    // উইন্ডো বদলালেই শুধু ফ্রেম আসে: স্থির fps না হলে ক্যামেরা শুধু তখনই নড়ত।
    // শেষ ফ্রেমের পরেও সেগমেন্ট শেষ পর্যন্ত (অডিও যতক্ষণ) ক্যামেরা চলবে, তাই শেষ ফ্রেম ধরে রাখা।
    let graph = format!(
        "[0:v]fps={fps},tpad=stop_mode=clone:stop_duration={pad:.3},trim=end={dur:.3}[base];{cam};\
         [base][cam]overlay=x={x}:y={y}:eof_action=pass:format=auto,format=nv12[v]",
        pad = dur + 1.0,
        cam = camera_track::camera_filter(layer.track.spec, layer.size),
        x = layer.x,
        y = layer.y,
    );
    args.extend(["-filter_complex".into(), graph, "-map".into(), "[v]".into()]);
    if info.audio {
        args.extend(["-map".into(), "0:a".into(), "-c:a".into(), "copy".into()]);
    }
    args.extend(encoder.composite_args(quality));
    args.extend(presets::common_video_args(fps));
    args.extend(["-f".into(), "mpegts".into()]);
    args.push(output.to_string_lossy().into_owned());
    args
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recorder::camera_track::{BubbleShape, CameraSpec, Placement};

    /// আসল FFmpeg দিয়ে: ৩টা "উইন্ডো" সেগমেন্ট (নীল) + ক্যামেরা ফাইল (লাল) → পেছনে বাবল বসানো,
    /// রেকর্ডিং চলার মতো করে (শেষটা Stop-এর পর)। তারপর জোড়া লাগিয়ে বাবলের ভেতরে লাল, বাইরে নীল,
    /// আর দৈর্ঘ্য ঠিক আছে কিনা দেখা।
    /// `RECAPTURE_FFMPEG=<ffmpeg.exe> cargo test --lib composites_segments_in_background -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn composites_segments_in_background() {
        let dir = std::env::temp_dir().join(format!("rc-comp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let run = |args: &[&str], out: &Path| {
            let r = ffmpeg::run(
                &args.iter().map(|s| s.to_string()).chain([out.to_string_lossy().into_owned()]).collect::<Vec<_>>(),
                Duration::from_secs(60),
            )
            .unwrap();
            assert!(r.success, "{}", r.stderr);
        };
        // ক্যামেরা: লাল, ১২ সেকেন্ড, cue ছাড়া (MediaRecorder-এর মতো)
        let camera = dir.join("camera.mkv");
        run(&["-y", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=30:d=12", "-c:v", "libx264", "-f", "matroska"], &camera);
        // উইন্ডো: নীল, ৩ সেকেন্ডের ৩টা সেগমেন্ট, অডিওসহ (রেকর্ডিংয়ের মতো segment muxer)
        run(
            &[
                "-y", "-f", "lavfi", "-i", "color=c=blue:s=640x360:r=30:d=9", "-f", "lavfi", "-i", "sine=d=9",
                "-c:v", "libx264", "-g", "30", "-c:a", "aac", "-shortest", "-f", "segment", "-segment_time", "3",
                "-segment_format", "mpegts", "-reset_timestamps", "1",
            ],
            &dir.join("seg_%05d.ts"),
        );
        assert_eq!(session::segment_files(&dir).len(), 3);

        let started = Instant::now();
        let comp = Compositor::start(dir.clone(), Encoder::X264, Quality::Medium);
        let track = CameraTrack {
            path: camera,
            started_ms: 1_000,
            spec: CameraSpec { shape: BubbleShape::Circle, mirror: true },
            placement: Placement { x: 0.05, y: 0.5, size: 0.25 },
        };
        // ভিডিও ১০০০-এই শুরু; ক্যামেরা অনেক আগে পর্যন্ত এসে গেছে
        comp.run_started(0, 1_000);
        comp.camera_arrived(Some(track.clone()), u64::MAX / 2);
        // চলমান অবস্থায় প্রথম দুটো সেগমেন্ট পেছনে তৈরি হওয়ার কথা (শেষটা "এখনো লেখা হচ্ছে")
        let deadline = Instant::now() + Duration::from_secs(60);
        while comp.shared.state.lock().unwrap().done.len() < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(comp.shared.state.lock().unwrap().done.len(), 2, "background segments");
        let t_stop = Instant::now();
        let done = comp.finish(Some(track.clone()));
        println!("background {:?}, after stop {:?}", t_stop - started, t_stop.elapsed());
        assert_eq!(done.len(), 3);

        let list: Vec<PathBuf> = session::segment_files(&dir)
            .into_iter()
            .map(|p| done.get(&session::segment_index(&p).unwrap()).cloned().unwrap_or(p))
            .collect();
        let out = dir.join("out.mp4");
        session::concat_to_mp4(&dir, &list, &out).expect("concat");
        let ms = ffmpeg::probe_duration_ms(&out).unwrap();
        assert!((8900..=9200).contains(&ms), "duration {ms}");

        let (size, x, y) = camera_track::bubble_pixels(track.placement, 640, 360);
        let pick = |t: &str, px: i64, py: i64| -> (u8, u8, u8) {
            let raw = dir.join("px.rgb");
            let r = ffmpeg::run(
                &["-y", "-ss", t, "-i"]
                    .iter()
                    .map(|s| s.to_string())
                    .chain([out.to_string_lossy().into_owned()])
                    .chain(
                        ["-frames:v", "1", "-vf", &format!("format=rgb24,crop=1:1:{px}:{py}"), "-f", "rawvideo"]
                            .iter()
                            .map(|s| s.to_string()),
                    )
                    .chain([raw.to_string_lossy().into_owned()])
                    .collect::<Vec<_>>(),
                Duration::from_secs(20),
            )
            .unwrap();
            assert!(r.success, "{}", r.stderr);
            let b = fs::read(&raw).unwrap();
            (b[0], b[1], b[2])
        };
        // প্রতিটা সেগমেন্টে (১, ৪, ৭.৫ সেকেন্ড) বাবল আছে
        for t in ["1", "4", "7.5"] {
            let center = pick(t, x + size as i64 / 2, y + size as i64 / 2);
            let outside = pick(t, 600, 20);
            println!("t={t}: center {center:?}, outside {outside:?}");
            assert!(center.0 > 180 && center.2 < 80, "t={t} center should be red: {center:?}");
            assert!(outside.2 > 180 && outside.0 < 80, "t={t} outside should be blue: {outside:?}");
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
