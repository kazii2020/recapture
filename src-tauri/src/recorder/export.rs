//! রেকর্ডিং শেষে সেভ করার আগের অপশন: playback speed বদলানো (যেমন 1.5x, 2x)।
//!
//! ভিডিও আবার encode করা হয় না, শুধু প্রতিটা ফ্রেমের সময় (timestamp) বদলানো হয় (`-itsscale`)।
//! তাই ৩০ মিনিটের রেকর্ডিংও কয়েক সেকেন্ডে হয়। মেপে দেখা: ২ মিনিটের 1080p ভিডিও আবার encode
//! করলে ১৭ সেকেন্ড (ব্যস্ত কম্পিউটারে ৪ মিনিটের বেশি), এভাবে ২.৩ সেকেন্ড।
//! Frame rate speed-এর সাথে বাড়ে (30 fps 1.5x-এ 45 fps), ছবির মান একই থাকে।
//! অডিও: `atempo` দিয়ে দ্রুত করা, এতে গলার স্বর (pitch) বদলায় না। অডিও encode খুব দ্রুত।

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::ffmpeg;
use super::presets;
use crate::error::{AppError, AppResult};

pub const MIN_SPEED: f64 = 0.5;
pub const MAX_SPEED: f64 = 2.0;

/// 1.0-এর এত কাছে হলে speed বদলানোর দরকার নেই
pub fn is_normal_speed(speed: f64) -> bool {
    (speed - 1.0).abs() < 0.001
}

pub fn check_speed(speed: f64) -> AppResult<()> {
    if speed.is_finite() && (MIN_SPEED..=MAX_SPEED).contains(&speed) {
        Ok(())
    } else {
        Err(AppError::new("bad_speed", speed.to_string()))
    }
}

/// "1.5", "2", "1.25": ফাইলের নামে বসানোর জন্য
pub fn speed_label(speed: f64) -> String {
    let s = format!("{speed:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// `Recording 2026-11-23 16-07-51.mp4` → `Recording 2026-11-23 16-07-51 (1.5x).mp4`
/// (একই নামের ফাইল থাকলে " (2)" যোগ হয়)
pub fn speed_output_path(input: &Path, speed: f64) -> PathBuf {
    let dir = input.parent().unwrap_or(Path::new("."));
    let stem = input
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Recording".into());
    super::session::unique_output_path(dir, &format!("{stem} ({}x)", speed_label(speed)))
}

/// ফাইলে অডিও আছে কিনা (মাইক আর সিস্টেম সাউন্ড দুটোই বন্ধ থাকলে থাকে না)
pub fn has_audio(input: &Path) -> AppResult<bool> {
    let out = ffmpeg::run(
        &["-i".into(), input.to_string_lossy().into_owned()],
        Duration::from_secs(15),
    )?;
    Ok(out.stderr.lines().any(|l| l.contains("Stream #") && l.contains("Audio:")))
}

pub fn speed_args(input: &Path, output: &Path, speed: f64, with_audio: bool) -> Vec<String> {
    let mut args: Vec<String> = ["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    // শুধু ভিডিওর সময় ভাগ: অডিও atempo দিয়ে আলাদা দ্রুত হয়
    args.extend(["-itsscale:v".into(), format!("{:.9}", 1.0 / speed)]);
    args.extend(["-i".into(), input.to_string_lossy().into_owned()]);
    args.extend(["-map".into(), "0:v:0".into(), "-c:v".into(), "copy".into()]);
    if with_audio {
        args.extend(["-map".into(), "0:a:0".into(), "-af".into(), format!("atempo={speed}")]);
        args.extend(presets::audio_output_args());
    }
    args.extend(["-movflags".into(), "+faststart".into()]);
    args.push(output.to_string_lossy().into_owned());
    args
}

pub enum ExportError {
    Cancelled,
    Failed(String),
}

/// FFmpeg চালানো, `-progress` পড়ে কতটা হলো জানানো (০-১), আর `cancel` হলে বন্ধ করা।
pub fn run(
    args: &[String],
    expected_out_ms: u64,
    cancel: &AtomicBool,
    on_progress: impl FnMut(f64),
) -> Result<(), ExportError> {
    let cmd = ffmpeg::command().map_err(|e| ExportError::Failed(e.detail))?;
    run_command(cmd, args, expected_out_ms, cancel, on_progress)
}

/// `run`-এর মতো, কিন্তু নিজের তৈরি করা কমান্ড দিয়ে (যেমন কম priority-তে)
pub fn run_command(
    mut cmd: Command,
    args: &[String],
    expected_out_ms: u64,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(f64),
) -> Result<(), ExportError> {
    let mut child = cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| ExportError::Failed(e.to_string()))?;
    ffmpeg::bind_to_app_lifetime(&child);

    let mut stderr = child.stderr.take().expect("stderr piped");
    let err_reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut stderr, &mut s);
        s
    });

    // stdout আলাদা thread-এ পড়া হয়, যাতে এই thread cancel দেখতে পারে
    let stdout = child.stdout.take().expect("stdout piped");
    let (tx, rx) = std::sync::mpsc::channel::<u64>();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(v) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = v.trim().parse::<i64>() {
                    let _ = tx.send((us.max(0) / 1000) as u64);
                }
            }
        }
    });

    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = err_reader.join();
            return Err(ExportError::Cancelled);
        }
        while let Ok(ms) = rx.try_recv() {
            if expected_out_ms > 0 {
                on_progress((ms as f64 / expected_out_ms as f64).clamp(0.0, 1.0));
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(ExportError::Failed(e.to_string())),
        }
    };
    let stderr = err_reader.join().unwrap_or_default();
    if status.success() {
        on_progress(1.0);
        Ok(())
    } else {
        Err(ExportError::Failed(format!("({status})\n{}", ffmpeg::tail(&stderr, 6))))
    }
}

/// Speed বদলে নতুন ফাইল বানানো। আগে `.part.mp4`-এ লেখা হয়, সফল হলে আসল নামে।
pub fn change_speed(
    input: &Path,
    speed: f64,
    duration_ms: u64,
    cancel: &AtomicBool,
    on_progress: impl FnMut(f64),
) -> AppResult<PathBuf> {
    check_speed(speed)?;
    let with_audio = has_audio(input)?;
    let output = speed_output_path(input, speed);
    let part = output.with_extension("part.mp4");
    let expected = (duration_ms as f64 / speed) as u64;
    let args = speed_args(input, &part, speed, with_audio);
    match run(&args, expected, cancel, on_progress) {
        Ok(()) => {
            fs::rename(&part, &output).map_err(|e| AppError::new("export_failed", e.to_string()))?;
            Ok(output)
        }
        Err(ExportError::Cancelled) => {
            let _ = fs::remove_file(&part);
            Err(AppError::new("export_cancelled", ""))
        }
        Err(ExportError::Failed(detail)) => {
            let _ = fs::remove_file(&part);
            Err(AppError::new("export_failed", detail))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_limits_and_labels() {
        assert!(check_speed(1.5).is_ok());
        assert!(check_speed(2.0).is_ok());
        assert!(check_speed(0.5).is_ok());
        assert!(check_speed(2.5).is_err());
        assert!(check_speed(0.0).is_err());
        assert!(check_speed(f64::NAN).is_err());
        assert_eq!(speed_label(1.5), "1.5");
        assert_eq!(speed_label(2.0), "2");
        assert_eq!(speed_label(1.25), "1.25");
        assert!(is_normal_speed(1.0));
        assert!(!is_normal_speed(1.25));
    }

    #[test]
    fn output_name_has_speed() {
        let dir = std::env::temp_dir();
        let p = speed_output_path(&dir.join("Recording 2026-11-23 16-07-51.mp4"), 1.5);
        assert_eq!(
            p.file_name().unwrap().to_string_lossy(),
            "Recording 2026-11-23 16-07-51 (1.5x).mp4"
        );
    }

    #[test]
    fn args_copy_video_and_speed_up_audio() {
        let a = speed_args(Path::new("in.mp4"), Path::new("out.mp4"), 1.5, true).join(" ");
        assert!(a.contains("-itsscale:v 0.666666667 -i in.mp4"), "{a}");
        assert!(a.contains("-map 0:v:0 -c:v copy"), "{a}");
        assert!(a.contains("-map 0:a:0 -af atempo=1.5"), "{a}");
        let no_audio = speed_args(Path::new("in.mp4"), Path::new("out.mp4"), 2.0, false).join(" ");
        assert!(no_audio.contains("-itsscale:v 0.500000000"), "{no_audio}");
        assert!(!no_audio.contains("atempo") && !no_audio.contains("-c:a"), "{no_audio}");
    }

    /// আসল FFmpeg দিয়ে ৪ সেকেন্ডের ভিডিও বানিয়ে 2x করা, তারপর দৈর্ঘ্য মাপা।
    /// `RECAPTURE_FFMPEG=<ffmpeg.exe> cargo test --lib speed_export_halves_duration -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn speed_export_halves_duration() {
        let dir = std::env::temp_dir().join(format!("rc-speed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let input = dir.join("Recording test.mp4");
        let make = ffmpeg::run(
            &[
                "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4", "-f", "lavfi", "-i",
                "sine=f=440:d=4", "-c:v", "libx264", "-c:a", "aac", "-shortest",
            ]
            .iter()
            .map(|s| s.to_string())
            .chain([input.to_string_lossy().into_owned()])
            .collect::<Vec<_>>(),
            Duration::from_secs(30),
        )
        .unwrap();
        assert!(make.success, "{}", make.stderr);

        let cancel = AtomicBool::new(false);
        let mut last = 0.0;
        let out = change_speed(&input, 2.0, 4000, &cancel, |p| last = p).expect("export");
        assert_eq!(last, 1.0);
        let info = ffmpeg::run(&["-i".into(), out.to_string_lossy().into_owned()], Duration::from_secs(10)).unwrap();
        let line = info.stderr.lines().find(|l| l.contains("Duration")).unwrap().to_string();
        println!("{line}");
        assert!(line.contains("00:00:02.0") || line.contains("00:00:01.9"), "{line}");
        assert!(info.stderr.contains("Audio:"));
        assert!(info.stderr.contains("60 tbr"), "frames are kept, so 2x plays at 60 fps:
{}", info.stderr);
        fs::remove_dir_all(&dir).ok();
    }
}
