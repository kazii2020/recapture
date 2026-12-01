//! রেকর্ডিং সেশন: অস্থায়ী ফোল্ডার, সেগমেন্ট ফাইল, আর শেষে MP4 জোড়া লাগানো।
//!
//! রেকর্ডিং চলার সময় প্রতি ৬০ সেকেন্ডে নতুন MPEG-TS সেগমেন্ট লেখা হয়।
//! TS ফাইল মাঝপথে কেটে গেলেও চালানো যায়, তাই ক্র্যাশ বা বিদ্যুৎ চলে গেলেও
//! বড়জোর কয়েক সেকেন্ড হারায়।

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::ffmpeg;
use super::presets::{CaptureMethod, Encoder, Quality};
use crate::error::{AppError, AppResult};

pub const SEGMENT_SECONDS: u32 = 60;
pub const SEGMENT_PATTERN: &str = "seg_%05d.ts";
const INFO_FILE: &str = "session.json";
pub const LOG_FILE: &str = "ffmpeg.log";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Recording,
    Finalizing,
    /// অ্যাপ বন্ধ হওয়ায় থেমে গেছে: পরের ধাপে recovery এগুলো ফিরিয়ে আনবে
    Interrupted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub started_at: String,
    pub status: SessionStatus,
    pub output_path: PathBuf,
    pub encoder: Encoder,
    pub capture: CaptureMethod,
    pub quality: Quality,
}

pub fn sessions_root(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(AppError::internal)?
        .join("sessions"))
}

pub fn create_session_dir(app: &AppHandle) -> AppResult<(String, PathBuf)> {
    let id = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    let dir = sessions_root(app)?.join(&id);
    fs::create_dir_all(&dir).map_err(|e| AppError::new("session_dir_failed", e.to_string()))?;
    Ok((id, dir))
}

pub fn write_info(dir: &Path, info: &SessionInfo) {
    if let Ok(json) = serde_json::to_string_pretty(info) {
        let _ = fs::write(dir.join(INFO_FILE), json);
    }
}

/// খালি নয় এমন সেগমেন্টগুলো, ক্রম অনুযায়ী।
pub fn segment_files(dir: &Path) -> Vec<PathBuf> {
    let mut segs: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            name.starts_with("seg_")
                && name.ends_with(".ts")
                && fs::metadata(p).map(|m| m.len() > 0).unwrap_or(false)
        })
        .collect();
    segs.sort();
    segs
}

/// সেগমেন্টগুলো আবার encode না করে (`-c copy`) একটা MP4-এ জোড়া লাগানো, তাই কয়েক সেকেন্ডেই হয়।
/// প্রথমে `.part` নামে লেখা হয়, সফল হলে আসল নামে rename। ফলে অর্ধেক লেখা ফাইল কখনো আসল নামে থাকে না।
pub fn concat_to_mp4(dir: &Path, segments: &[PathBuf], output: &Path) -> AppResult<()> {
    let list_path = dir.join("list.txt");
    let list: String = segments
        .iter()
        .map(|p| {
            let s = p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
            format!("file '{s}'\n")
        })
        .collect();
    fs::write(&list_path, list).map_err(|e| AppError::new("concat_failed", e.to_string()))?;

    let part = output.with_extension("part.mp4");
    let args: Vec<String> = vec![
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-f".into(),
        "concat".into(),
        "-safe".into(),
        "0".into(),
        "-i".into(),
        list_path.to_string_lossy().into(),
        "-c".into(),
        "copy".into(),
        "-movflags".into(),
        "+faststart".into(),
        part.to_string_lossy().into(),
    ];
    let out = ffmpeg::run(&args, Duration::from_secs(30 * 60))?;
    if !out.success {
        let _ = fs::remove_file(&part);
        return Err(AppError::new("concat_failed", ffmpeg::tail(&out.stderr, 6)));
    }
    fs::rename(&part, output).map_err(|e| AppError::new("concat_failed", e.to_string()))?;
    Ok(())
}

/// একই নামের ফাইল থাকলে " (2)", " (3)" ... যোগ করা।
pub fn unique_output_path(dir: &Path, base: &str) -> PathBuf {
    let first = dir.join(format!("{base}.mp4"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|i| dir.join(format!("{base} ({i}).mp4")))
        .find(|p| !p.exists())
        .expect("infinite iterator")
}

/// ফোল্ডারে আসলেই লেখা যায় কিনা, ছোট একটা ফাইল লিখে দেখা।
pub fn ensure_writable(dir: &Path) -> AppResult<()> {
    fs::create_dir_all(dir).map_err(|e| AppError::new("output_not_writable", e.to_string()))?;
    let probe = dir.join(".write_test");
    fs::write(&probe, b"ok").map_err(|e| AppError::new("output_not_writable", e.to_string()))?;
    let _ = fs::remove_file(probe);
    Ok(())
}

/// `seg_00012.ts` → 12
pub fn segment_index(path: &Path) -> Option<u32> {
    let name = path.file_name()?.to_str()?;
    name.strip_prefix("seg_")?.strip_suffix(".ts")?.parse().ok()
}

/// Resume-এর পর নতুন সেগমেন্ট কোন নম্বর থেকে শুরু হবে (আগেরগুলোর পরে, কোনোটা মুছে না দিয়ে)
pub fn next_segment_number(dir: &Path) -> u32 {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| segment_index(&e.path()))
        .max()
        .map(|n| n + 1)
        .unwrap_or(0)
}

pub fn read_info(dir: &Path) -> Option<SessionInfo> {
    let text = fs::read_to_string(dir.join(INFO_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

// ---------------------------------------------------------------- fps বদল (handover)
//
// কম্পিউটারে চাপ পড়লে রেকর্ডিং না থামিয়ে কম fps-এ চলে যাওয়া হয়: নতুন FFmpeg আগে চালু হয়,
// তারপর পুরনোটা থামে। মাঝের কিছুক্ষণ দুটোই রেকর্ড করে, তাই কিছু হারায় না, কিন্তু ওই অংশ দুবার
// থাকে। জোড়া লাগানোর সময় পুরনো run থেকে নতুনটা শুরুর পরের অংশ কেটে বাদ দেওয়া হয়।
// প্রতিটা বদল ফাইলে লেখা থাকে, তাই ক্র্যাশের পর recovery-ও একই হিসাব করে।

const HANDOVER_FILE: &str = "handover.txt";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Handover {
    /// পুরনো run-এর প্রথম সেগমেন্ট
    pub old_first: u32,
    /// নতুন run-এর প্রথম সেগমেন্ট (পুরনো run-এর সব সেগমেন্ট এর আগে)
    pub new_first: u32,
    /// পুরনো run-এর শুরু থেকে এতটুকু রাখা হবে (নতুনটা ঠিক এই মুহূর্তে শুরু)
    pub keep_ms: u64,
}

pub fn record_handover(dir: &Path, h: Handover) {
    use std::io::Write;
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join(HANDOVER_FILE)) {
        let _ = writeln!(f, "{} {} {}", h.old_first, h.new_first, h.keep_ms);
    }
}

pub fn read_handovers(dir: &Path) -> Vec<Handover> {
    fs::read_to_string(dir.join(HANDOVER_FILE))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace().map(|n| n.parse::<u64>().ok());
            Some(Handover {
                old_first: it.next()?? as u32,
                new_first: it.next()?? as u32,
                keep_ms: it.next()??,
            })
        })
        .collect()
}

/// জোড়া লাগানোর একটা অংশ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Whole(u32),
    /// সেগমেন্টের শুরু থেকে এতটুকু (বাকিটা নতুন run-এ আবার আছে)
    Trim(u32, u64),
}

/// কোন সেগমেন্ট পুরো, কোনটা কেটে, কোনটা বাদ। `duration(i)` শুধু পুরনো run-এর সেগমেন্টের জন্য ডাকা হয়।
pub fn plan_parts(indexes: &[u32], handovers: &[Handover], mut duration: impl FnMut(u32) -> u64) -> Vec<Part> {
    let mut parts = Vec::new();
    // প্রতিটা handover-এর পুরনো run-এ এ পর্যন্ত কতটা নেওয়া হয়েছে
    let mut used: Vec<u64> = vec![0; handovers.len()];
    for &i in indexes {
        let Some(h) = handovers.iter().position(|h| (h.old_first..h.new_first).contains(&i)) else {
            parts.push(Part::Whole(i));
            continue;
        };
        let left = handovers[h].keep_ms.saturating_sub(used[h]);
        if left == 0 {
            continue; // পুরোটাই নতুন run-এ আছে
        }
        let d = duration(i);
        if d <= left {
            parts.push(Part::Whole(i));
            used[h] += d;
        } else {
            parts.push(Part::Trim(i, left));
            used[h] += left;
        }
    }
    parts
}

/// সেশনের সেগমেন্ট → জোড়া লাগানোর ফাইল (fps বদলের দুবার রেকর্ড হওয়া অংশ বাদ দিয়ে)।
/// `pick(i)`: সেগমেন্ট i-এর কোন ফাইল নেওয়া হবে (যেমন বাবল বসানোটা)।
pub fn concat_parts(dir: &Path, segments: &[PathBuf], pick: impl Fn(u32, &Path) -> PathBuf) -> Vec<PathBuf> {
    let handovers = read_handovers(dir);
    let by_index: Vec<(u32, PathBuf)> = segments
        .iter()
        .filter_map(|p| Some((segment_index(p)?, pick(segment_index(p)?, p))))
        .collect();
    if handovers.is_empty() {
        return by_index.into_iter().map(|(_, p)| p).collect();
    }
    let file = |i: u32| by_index.iter().find(|(j, _)| *j == i).map(|(_, p)| p.clone());
    let indexes: Vec<u32> = by_index.iter().map(|(i, _)| *i).collect();
    let plan = plan_parts(&indexes, &handovers, |i| {
        file(i).and_then(|p| ffmpeg::probe_duration_ms(&p)).unwrap_or(u64::MAX)
    });
    plan.into_iter()
        .filter_map(|part| match part {
            Part::Whole(i) => file(i),
            Part::Trim(i, ms) => {
                let src = file(i)?;
                let out = dir.join(format!("trim_{i:05}.ts"));
                // কাটা ব্যর্থ হলে পুরোটা: দুবার থাকা অংশ ভালো, হারানোর চেয়ে
                Some(if trim_segment(&src, &out, ms) { out } else { src })
            }
        })
        .collect()
}

/// আবার encode না করে শুরু থেকে `ms` পর্যন্ত রাখা (শেষে কাটায় keyframe লাগে না)
fn trim_segment(src: &Path, out: &Path, ms: u64) -> bool {
    let args: Vec<String> = vec![
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        src.to_string_lossy().into(),
        "-map".into(),
        "0".into(),
        "-t".into(),
        format!("{:.3}", ms as f64 / 1000.0),
        "-c".into(),
        "copy".into(),
        "-f".into(),
        "mpegts".into(),
        out.to_string_lossy().into(),
    ];
    ffmpeg::run(&args, Duration::from_secs(60)).map(|o| o.success).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_numbers_continue_after_pause() {
        let dir = std::env::temp_dir().join(format!("rc-seg-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(next_segment_number(&dir), 0);
        fs::write(dir.join("seg_00000.ts"), b"x").unwrap();
        fs::write(dir.join("seg_00001.ts"), b"x").unwrap();
        fs::write(dir.join("ffmpeg.log"), b"").unwrap();
        assert_eq!(next_segment_number(&dir), 2);
        assert_eq!(segment_index(Path::new("seg_00012.ts")), Some(12));
        assert_eq!(segment_index(Path::new("list.txt")), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn handover_trims_the_doubled_part() {
        // পুরনো run: সেগমেন্ট 0,1,2 (প্রতিটা ৬০s), নতুন run শুরু ১২৫s-এ, সেগমেন্ট 5 থেকে
        let h = [Handover { old_first: 0, new_first: 5, keep_ms: 125_000 }];
        let parts = plan_parts(&[0, 1, 2, 5, 6], &h, |_| 60_000);
        assert_eq!(parts, vec![Part::Whole(0), Part::Whole(1), Part::Trim(2, 5_000), Part::Whole(5), Part::Whole(6)]);
        // কাটার জায়গা ঠিক সেগমেন্টের সীমায়: পরেরটা পুরো বাদ
        let parts = plan_parts(&[0, 1, 2, 5], &[Handover { old_first: 0, new_first: 5, keep_ms: 120_000 }], |_| 60_000);
        assert_eq!(parts, vec![Part::Whole(0), Part::Whole(1), Part::Whole(5)]);
        // handover না থাকলে সব পুরো
        assert_eq!(plan_parts(&[0, 1], &[], |_| unreachable!()), vec![Part::Whole(0), Part::Whole(1)]);
    }

    #[test]
    fn handovers_are_saved_and_read_back() {
        let dir = std::env::temp_dir().join(format!("rc-ho-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let h = Handover { old_first: 3, new_first: 9, keep_ms: 4321 };
        record_handover(&dir, h);
        assert_eq!(read_handovers(&dir), vec![h]);
        fs::remove_dir_all(&dir).ok();
    }
}
