//! কোয়ালিটি প্রিসেট, encoder আর capture-এর FFmpeg argument।

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    Low,
    Medium,
    High,
}

impl Quality {
    pub fn max_height(self) -> u32 {
        match self {
            Quality::Low => 720,
            Quality::Medium | Quality::High => 1080,
        }
    }

    pub fn fps(self) -> u32 {
        match self {
            Quality::High => 60,
            Quality::Low | Quality::Medium => 30,
        }
    }

    fn pick<'a>(self, low: &'a str, medium: &'a str, high: &'a str) -> &'a str {
        match self {
            Quality::Low => low,
            Quality::Medium => medium,
            Quality::High => high,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CaptureMethod {
    /// Desktop Duplication API: GPU দিয়ে, দ্রুত
    Ddagrab,
    /// GDI: ধীর কিন্তু প্রায় সব জায়গায় চলে (fallback)
    Gdigrab,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Encoder {
    Nvenc,
    Qsv,
    Amf,
    MediaFoundation,
    X264,
}

impl Encoder {
    /// মেশিন টেস্টে এই ক্রমে চেষ্টা করা হয়: আগে GPU, শেষে CPU।
    pub const PRIORITY: [Encoder; 5] = [
        Encoder::Nvenc,
        Encoder::Qsv,
        Encoder::Amf,
        Encoder::MediaFoundation,
        Encoder::X264,
    ];

    pub fn ffmpeg_name(self) -> &'static str {
        match self {
            Encoder::Nvenc => "h264_nvenc",
            Encoder::Qsv => "h264_qsv",
            Encoder::Amf => "h264_amf",
            Encoder::MediaFoundation => "h264_mf",
            Encoder::X264 => "libx264",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Encoder::Nvenc => "NVIDIA NVENC",
            Encoder::Qsv => "Intel Quick Sync",
            Encoder::Amf => "AMD AMF",
            Encoder::MediaFoundation => "Windows Media Foundation",
            Encoder::X264 => "CPU (x264)",
        }
    }

    /// Quality-based rate control: স্ক্রিন স্থির থাকলে ফাইল খুব ছোট হয়।
    pub fn args(self, q: Quality) -> Vec<String> {
        let args: Vec<&str> = match self {
            Encoder::Nvenc => vec![
                "-c:v", "h264_nvenc", "-preset", "p5", "-tune", "hq", "-rc", "vbr",
                "-cq", q.pick("30", "27", "24"), "-b:v", "0", "-profile:v", "high",
                "-forced-idr", "1",
            ],
            Encoder::Qsv => vec![
                "-c:v", "h264_qsv", "-preset", "medium",
                "-global_quality", q.pick("28", "25", "23"), "-profile:v", "high",
                "-forced_idr", "1",
            ],
            Encoder::Amf => vec![
                "-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp",
                "-qp_i", q.pick("28", "25", "22"), "-qp_p", q.pick("30", "27", "24"),
                "-profile:v", "high",
            ],
            Encoder::MediaFoundation => vec![
                "-c:v", "h264_mf", "-rate_control", "u_vbr",
                "-b:v", q.pick("2M", "4M", "8M"),
            ],
            Encoder::X264 => vec![
                "-c:v", "libx264", "-preset", "veryfast",
                "-crf", q.pick("28", "25", "22"), "-profile:v", "high",
            ],
        };
        args.into_iter().map(String::from).collect()
    }

    /// সেগমেন্টে ক্যামেরা বাবল বসানোর (দ্বিতীয় encode) জন্য দ্রুততর preset।
    /// রেকর্ডিং চলার সময় এটা পেছনে কম-priority-তে চলে, তাই গতি দরকার যাতে প্রতিটা সেগমেন্ট
    /// পরেরটা আসার আগেই শেষ হয় (নইলে Stop-এ জমে যায়)। মান সামান্য কমে, কিন্তু স্ক্রিন + ছোট
    /// বাবলের জন্য যথেষ্ট ভালো থাকে।
    pub fn composite_args(self, q: Quality) -> Vec<String> {
        let args: Vec<&str> = match self {
            Encoder::Nvenc => vec![
                "-c:v", "h264_nvenc", "-preset", "p3", "-tune", "hq", "-rc", "vbr",
                "-cq", q.pick("30", "27", "24"), "-b:v", "0", "-profile:v", "high",
                "-forced-idr", "1",
            ],
            Encoder::Qsv => vec![
                "-c:v", "h264_qsv", "-preset", "veryfast",
                "-global_quality", q.pick("28", "25", "23"), "-profile:v", "high",
                "-forced_idr", "1",
            ],
            Encoder::Amf => vec![
                "-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp",
                "-qp_i", q.pick("28", "25", "22"), "-qp_p", q.pick("30", "27", "24"),
                "-profile:v", "high",
            ],
            Encoder::MediaFoundation => vec![
                "-c:v", "h264_mf", "-rate_control", "u_vbr",
                "-b:v", q.pick("2M", "4M", "8M"),
            ],
            Encoder::X264 => vec![
                "-c:v", "libx264", "-preset", "superfast",
                "-crf", q.pick("28", "25", "22"), "-profile:v", "high",
            ],
        };
        args.into_iter().map(String::from).collect()
    }
}

/// স্ক্রিনের যে অংশ রেকর্ড হবে (physical pixel)।
#[derive(Debug, Clone, Copy)]
pub struct ScreenArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// কী রেকর্ড হবে (UI থেকে আসে)
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    /// প্রধান মনিটর পুরোটা
    #[default]
    Screen,
    /// স্ক্রিনের একটা অংশ (virtual desktop-এর physical pixel, মাপ জোড় সংখ্যা)
    Area { x: i32, y: i32, width: u32, height: u32 },
    /// একটা উইন্ডো, অন্য উইন্ডো উপরে থাকলেও
    Window { hwnd: u64 },
}

/// FFmpeg-এর ভিডিও input
pub struct VideoInput {
    pub args: Vec<String>,
    /// ফ্রেম GPU-তে (D3D11) থাকে, তাই আগে hwdownload লাগে
    pub gpu: bool,
}

/// কোন উৎস থেকে কীভাবে ধরা হবে:
/// - পুরো স্ক্রিন: ddagrab (GPU), না চললে gdigrab
/// - অংশ: প্রধান মনিটরে থাকলে ddagrab-এর নিজের crop (GPU, স্থির fps); অন্য মনিটরে বা ddagrab না চললে gdigrab
/// - উইন্ডো: Windows Graphics Capture (`gfxcapture`, Windows 11+), নইলে gdigrab-এর hwnd
///   (gfxcapture শুধু উইন্ডো বদলালে নতুন ফ্রেম দেয়, তাই ভিডিওর fps পরিবর্তনশীল হয়; সব player-এ চলে)
pub fn video_input(
    method: CaptureMethod,
    fps: u32,
    primary: &ScreenArea,
    target: &Target,
    window_capture: bool,
) -> VideoInput {
    let gpu = method == CaptureMethod::Ddagrab;
    match target {
        Target::Screen if gpu => lavfi(format!("ddagrab=output_idx=0:framerate={fps}:draw_mouse=1")),
        Target::Screen => gdigrab(fps, "desktop", Some(primary)),
        Target::Area { x, y, width, height } => {
            let area = ScreenArea { x: *x, y: *y, width: width & !1, height: height & !1 };
            if gpu && contains(primary, &area) {
                lavfi(format!(
                    "ddagrab=output_idx=0:framerate={fps}:draw_mouse=1:offset_x={}:offset_y={}:video_size={}x{}",
                    area.x - primary.x,
                    area.y - primary.y,
                    area.width,
                    area.height
                ))
            } else {
                gdigrab(fps, "desktop", Some(&area))
            }
        }
        Target::Window { hwnd } if gpu && window_capture => lavfi(format!(
            "gfxcapture=hwnd={hwnd}:max_framerate={fps}:capture_cursor=1:resize_mode=scale_aspect"
        )),
        Target::Window { hwnd } => gdigrab(fps, &format!("hwnd={hwnd}"), None),
    }
}

fn lavfi(graph: String) -> VideoInput {
    VideoInput { args: vec!["-f".into(), "lavfi".into(), "-i".into(), graph], gpu: true }
}

fn gdigrab(fps: u32, input: &str, region: Option<&ScreenArea>) -> VideoInput {
    let mut args: Vec<String> = vec![
        "-f".into(),
        "gdigrab".into(),
        "-framerate".into(),
        fps.to_string(),
        "-draw_mouse".into(),
        "1".into(),
    ];
    if let Some(r) = region {
        args.extend([
            "-offset_x".into(),
            r.x.to_string(),
            "-offset_y".into(),
            r.y.to_string(),
            "-video_size".into(),
            format!("{}x{}", r.width, r.height),
        ]);
    }
    args.extend(["-i".into(), input.into()]);
    VideoInput { args, gpu: false }
}

fn contains(outer: &ScreenArea, inner: &ScreenArea) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.x + inner.width as i32 <= outer.x + outer.width as i32
        && inner.y + inner.height as i32 <= outer.y + outer.height as i32
}

/// রেজোলিউশন সীমা, জোড় সংখ্যার মাপ, আর সঠিক রং (BT.709), যাতে সব এডিটরে রং ঠিক দেখায়।
pub fn video_filter(gpu: bool, max_height: u32) -> String {
    let scale = format!(
        "scale=-2:'trunc(min(ih,{max_height})/2)*2':flags=bicubic:out_color_matrix=bt709:out_range=tv"
    );
    // scale রং বদলালেও frame-এর tag sRGB থেকে যায়; setparams দিয়ে ঠিক BT.709 tag বসানো
    let tags = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv";
    if gpu {
        format!("hwdownload,format=bgra,{scale},format=nv12,{tags}")
    } else {
        format!("{scale},format=nv12,{tags}")
    }
}

/// mixer-এর অডিও TCP দিয়ে আসে: 48 kHz, stereo, 32-bit float।
/// `probesize`/`analyzeduration` ছোট রাখা হয়েছে যাতে FFmpeg শুরুতে অডিও জমিয়ে রেখে দেরি না করে।
pub fn audio_input_args(port: u16) -> Vec<String> {
    [
        "-thread_queue_size",
        "4096",
        "-probesize",
        "32",
        "-analyzeduration",
        "0",
        "-f",
        "f32le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-i",
        &format!("tcp://127.0.0.1:{port}"),
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// AAC: সব এডিটর, ফোন আর ওয়েবে চলে
pub fn audio_output_args() -> Vec<String> {
    ["-c:a", "aac", "-b:a", "160k"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// প্রতি ৫ সেকেন্ডে keyframe। ২ সেকেন্ডের তুলনায় ফাইল ~৪০% ছোট হয় (মেপে দেখা),
/// আর এডিটরে seek ও সেগমেন্ট কাটার জন্য এটুকুই যথেষ্ট।
pub const KEYFRAME_SECONDS: u32 = 5;

pub fn common_video_args(fps: u32) -> Vec<String> {
    [
        "-g",
        &(fps * KEYFRAME_SECONDS).to_string(),
        "-force_key_frames",
        &format!("expr:gte(t,n_forced*{KEYFRAME_SECONDS})"),
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        "-color_range",
        "tv",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRIMARY: ScreenArea = ScreenArea { x: 0, y: 0, width: 1920, height: 1080 };

    fn graph(i: &VideoInput) -> &str {
        i.args.last().unwrap()
    }

    #[test]
    fn area_on_primary_uses_ddagrab_crop() {
        let t = Target::Area { x: 100, y: 50, width: 641, height: 361 };
        let i = video_input(CaptureMethod::Ddagrab, 30, &PRIMARY, &t, true);
        assert!(i.gpu);
        assert!(graph(&i).contains("offset_x=100:offset_y=50:video_size=640x360"));
    }

    #[test]
    fn area_on_other_monitor_uses_gdigrab() {
        let t = Target::Area { x: 2000, y: 100, width: 800, height: 600 };
        let i = video_input(CaptureMethod::Ddagrab, 30, &PRIMARY, &t, true);
        assert!(!i.gpu);
        assert!(i.args.windows(2).any(|w| w[0] == "-offset_x" && w[1] == "2000"));
    }

    #[test]
    fn window_uses_graphics_capture_only_when_supported() {
        let t = Target::Window { hwnd: 4242 };
        let i = video_input(CaptureMethod::Ddagrab, 30, &PRIMARY, &t, true);
        assert!(i.gpu && graph(&i).starts_with("gfxcapture=hwnd=4242"));
        let i = video_input(CaptureMethod::Ddagrab, 30, &PRIMARY, &t, false);
        assert!(!i.gpu && graph(&i) == "hwnd=4242");
    }

    #[test]
    fn target_json_shape() {
        let t: Target = serde_json::from_str(r#"{"kind":"window","hwnd":12}"#).unwrap();
        assert_eq!(t, Target::Window { hwnd: 12 });
        let t: Target = serde_json::from_str(r#"{"kind":"screen"}"#).unwrap();
        assert_eq!(t, Target::Screen);
    }
}
