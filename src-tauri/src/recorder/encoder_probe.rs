//! মেশিন টেস্ট: কোন capture পদ্ধতি আর কোন encoder এই কম্পিউটারে সবচেয়ে ভালো চলে।

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::ffmpeg;
use super::presets::{CaptureMethod, Encoder, Quality};
use crate::error::{AppError, AppResult};

/// এই সংখ্যা বাড়ালে সব ব্যবহারকারীর কম্পিউটারে আবার মেশিন টেস্ট চলবে।
pub const PROBE_VERSION: u32 = 1;

/// encoder-কে অন্তত এত গুণ real-time গতিতে চলতে হবে (বাকি অংশ capture-এর জন্য)।
const MIN_REALTIME_FACTOR: f64 = 1.2;
const TEST_FRAMES: u32 = 90; // 30fps-এ ৩ সেকেন্ড

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderTest {
    pub encoder: Encoder,
    pub label: String,
    pub ok: bool,
    pub realtime_factor: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineProfile {
    pub probe_version: u32,
    pub capture: CaptureMethod,
    pub encoder: Encoder,
    pub encoder_label: String,
    pub tests: Vec<EncoderTest>,
    pub ffmpeg_version: String,
    pub probed_at: String,
}

pub fn probe_machine() -> AppResult<MachineProfile> {
    let version = ffmpeg::run(&["-version".to_string()], Duration::from_secs(10))?;
    let ffmpeg_version = version.stdout.lines().next().unwrap_or("").to_string();

    let list = ffmpeg::run(&["-encoders".to_string()], Duration::from_secs(10))?;
    let capture = probe_capture()?;

    let mut tests = Vec::new();
    let mut chosen = None;
    for enc in Encoder::PRIORITY {
        let present = list
            .stdout
            .lines()
            .any(|l| l.split_whitespace().nth(1) == Some(enc.ffmpeg_name()));
        if !present {
            continue;
        }
        let test = test_encoder(enc);
        let good = test.ok && test.realtime_factor >= MIN_REALTIME_FACTOR;
        tests.push(test);
        if good {
            chosen = Some(enc);
            break; // সবচেয়ে ভালোটা পাওয়া গেছে, বাকি টেস্ট করে সময় নষ্ট করার দরকার নেই
        }
    }

    // কোনোটাই যথেষ্ট দ্রুত না হলে যেটা চলেছে তার মধ্যে সবচেয়ে দ্রুতটা
    let encoder = chosen
        .or_else(|| {
            tests
                .iter()
                .filter(|t| t.ok)
                .max_by(|a, b| a.realtime_factor.total_cmp(&b.realtime_factor))
                .map(|t| t.encoder)
        })
        .ok_or_else(|| {
            let detail = tests
                .iter()
                .map(|t| format!("{}: {}", t.label, t.error.clone().unwrap_or_default()))
                .collect::<Vec<_>>()
                .join("\n");
            AppError::new("no_encoder", detail)
        })?;

    Ok(MachineProfile {
        probe_version: PROBE_VERSION,
        capture,
        encoder,
        encoder_label: encoder.label().to_string(),
        tests,
        ffmpeg_version,
        probed_at: chrono::Local::now().to_rfc3339(),
    })
}

fn probe_capture() -> AppResult<CaptureMethod> {
    let to_args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    let dda = ffmpeg::run(
        &to_args(&[
            "-loglevel", "error", "-f", "lavfi", "-i", "ddagrab=output_idx=0:framerate=30",
            "-frames:v", "15", "-vf", "hwdownload,format=bgra", "-f", "null", "-",
        ]),
        Duration::from_secs(10),
    )?;
    if dda.success {
        return Ok(CaptureMethod::Ddagrab);
    }

    let gdi = ffmpeg::run(
        &to_args(&[
            "-loglevel", "error", "-f", "gdigrab", "-framerate", "30", "-i", "desktop",
            "-frames:v", "15", "-f", "null", "-",
        ]),
        Duration::from_secs(10),
    )?;
    if gdi.success {
        return Ok(CaptureMethod::Gdigrab);
    }

    Err(AppError::new(
        "no_capture",
        format!(
            "ddagrab: {}\ngdigrab: {}",
            ffmpeg::tail(&dda.stderr, 3),
            ffmpeg::tail(&gdi.stderr, 3)
        ),
    ))
}

fn test_encoder(enc: Encoder) -> EncoderTest {
    let mut args: Vec<String> = [
        "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30",
        "-frames:v", &TEST_FRAMES.to_string(), "-vf", "format=nv12",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    args.extend(enc.args(Quality::Medium));
    args.extend(["-f", "null", "-"].iter().map(|s| s.to_string()));

    let content_secs = TEST_FRAMES as f64 / 30.0;
    match ffmpeg::run(&args, Duration::from_secs(20)) {
        Ok(out) => EncoderTest {
            encoder: enc,
            label: enc.label().to_string(),
            ok: out.success,
            realtime_factor: if out.success {
                content_secs / out.elapsed.as_secs_f64().max(0.001)
            } else {
                0.0
            },
            error: (!out.success).then(|| ffmpeg::tail(&out.stderr, 2)),
        },
        Err(e) => EncoderTest {
            encoder: enc,
            label: enc.label().to_string(),
            ok: false,
            realtime_factor: 0.0,
            error: Some(e.detail),
        },
    }
}
