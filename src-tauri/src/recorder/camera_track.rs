//! একটা উইন্ডো রেকর্ড করার সময় ক্যামেরা।
//!
//! Windows শুধু বেছে নেওয়া উইন্ডোর ছবি দেয়, তাই স্ক্রিনের ক্যামেরা বাবল নিজে থেকে ভিডিওতে আসে না।
//! সমাধান:
//! 1. রেকর্ডিংয়ের সময় বাবল উইন্ডো (MediaRecorder) ক্যামেরা আলাদা ফাইলে (`.webm`) রেকর্ড করে,
//!    ইফেক্টসহ। টুকরোগুলো `camera_chunk` দিয়ে এখানে আসে।
//! 2. শুরুতে বাবলটা উইন্ডোর কোথায় আর কত বড়, তা অনুপাতে (০-১) মনে রাখা হয়।
//! 3. রেকর্ডিং চলার সময়েই পেছনে প্রতিটা শেষ হওয়া সেগমেন্টে ক্যামেরা গোল (বা গোলাকার কোণের)
//!    বাবল হিসেবে, সাদা রিংসহ, বসানো হয় (compositor.rs)। তাই Stop চাপলে শুধু শেষ কয়েক
//!    সেকেন্ড বাকি থাকে, রেকর্ডিং যত লম্বাই হোক। আকৃতির মাস্ক একবারই ছবি হিসেবে তৈরি হয়
//!    (প্রতি ফ্রেমে হিসাব করলে খুব ধীর হতো)।
//!
//! সময় মেলানো হয় ঘড়ি দিয়ে: ক্যামেরা pause-এও থামে না, তাই ক্যামেরার ফাইলে t সেকেন্ড মানে
//! ক্যামেরা শুরুর t সেকেন্ড পরের মুহূর্ত। প্রতিটা FFmpeg run কখন শুরু হয়েছে তা জানা আছে,
//! তাই ভিডিওর যেকোনো সেগমেন্টের জন্য ক্যামেরার ঠিক অংশটা বের করা যায় (pause যতবারই হোক)।

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::error::{AppError, AppResult};
use crate::targets::Rect;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BubbleShape {
    Circle,
    Rounded,
}

/// UI থেকে: বাবল দেখতে কেমন
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct CameraSpec {
    pub shape: BubbleShape,
    pub mirror: bool,
}

/// বাবল ভিডিওর কোথায়: ভিডিওর প্রস্থ/উচ্চতার অনুপাতে (০-১)
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub x: f64,
    pub y: f64,
    /// বাবলের মাপ, ভিডিওর প্রস্থের অনুপাতে (বাবল বর্গাকার)
    pub size: f64,
}

/// ভিডিওতে বসানোর জন্য যা লাগে
#[derive(Debug, Clone)]
pub struct CameraTrack {
    pub path: PathBuf,
    /// ক্যামেরা রেকর্ডিং কখন শুরু (Unix ms): ফাইলের ০ সেকেন্ড এই মুহূর্ত
    pub started_ms: u64,
    pub spec: CameraSpec,
    pub placement: Placement,
}

/// রেকর্ডিং চলার সময় ক্যামেরার ফাইল
pub struct CameraRecording {
    pub path: PathBuf,
    file: Option<File>,
    /// ক্যামেরা রেকর্ডিং কখন শুরু (Unix ms, বাবল জানায়)
    started_ms: Option<u64>,
    spec: CameraSpec,
    placement: Placement,
}

/// বাবলের উইন্ডোর ভেতরে চারদিকে ফাঁকা (CSS `p-1.5` = ৬px)
const BUBBLE_PADDING: f64 = 6.0;
/// বাবল উইন্ডোর বাইরে পড়লে নিচে-বাঁয়ে, কিনারা থেকে এতটা ভেতরে
const EDGE: f64 = 0.03;

impl CameraRecording {
    pub fn new(path: PathBuf, spec: CameraSpec, placement: Placement) -> Self {
        Self { path, file: None, started_ms: None, spec, placement }
    }

    /// প্রথম টুকরো এসে গেলে: পেছনে বাবল বসানো শুরু করার তথ্য
    pub fn track(&self) -> Option<CameraTrack> {
        self.file.as_ref()?;
        Some(CameraTrack {
            path: self.path.clone(),
            started_ms: self.started_ms?,
            spec: self.spec,
            placement: self.placement,
        })
    }

    /// বাবল থেকে আসা একটা টুকরো ফাইলে যোগ করা
    pub fn append(&mut self, bytes: &[u8], started_ms: Option<u64>) -> AppResult<()> {
        if self.started_ms.is_none() {
            self.started_ms = started_ms;
        }
        if self.file.is_none() {
            if let Some(dir) = self.path.parent() {
                fs::create_dir_all(dir).map_err(|e| AppError::new("camera_record_failed", e.to_string()))?;
            }
            let f = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&self.path)
                .map_err(|e| AppError::new("camera_record_failed", e.to_string()))?;
            self.file = Some(f);
        }
        self.file
            .as_mut()
            .unwrap()
            .write_all(bytes)
            .map_err(|e| AppError::new("camera_record_failed", e.to_string()))
    }

    /// রেকর্ডিং শেষ: কিছু রেকর্ড হয়ে থাকলে ভিডিওতে বসানোর তথ্য
    pub fn finish(mut self) -> Option<CameraTrack> {
        let file = self.file.take()?;
        let _ = file.sync_all();
        drop(file);
        let size = fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0);
        if size < 1024 {
            let _ = fs::remove_file(&self.path);
            return None;
        }
        Some(CameraTrack {
            path: self.path,
            started_ms: self.started_ms?,
            spec: self.spec,
            placement: self.placement,
        })
    }
}

/// বাবল (physical px, পুরো উইন্ডো) রেকর্ড হওয়া উইন্ডোর কোথায়, অনুপাতে।
/// বাবল উইন্ডোর বাইরে থাকলে নিচে-বাঁ কোণে বসে; আংশিক বাইরে থাকলে ভেতরে সরে আসে।
pub fn placement(bubble: Rect, scale: f64, window: Rect) -> Placement {
    let ww = window.width.max(1) as f64;
    let wh = window.height.max(1) as f64;
    let pad = BUBBLE_PADDING * scale;
    let d = (bubble.width as f64 - pad * 2.0).max(1.0);
    let cx = bubble.x as f64 + pad;
    let cy = bubble.y as f64 + pad;

    let size = (d / ww).min(0.5);
    let size_h = size * ww / wh;
    let inside = cx + d > window.x as f64
        && cy + d > window.y as f64
        && cx < window.x as f64 + ww
        && cy < window.y as f64 + wh;
    if !inside {
        return Placement { x: EDGE, y: (1.0 - EDGE - size_h).max(0.0), size };
    }
    Placement {
        x: ((cx - window.x as f64) / ww).clamp(0.0, (1.0 - size).max(0.0)),
        y: ((cy - window.y as f64) / wh).clamp(0.0, (1.0 - size_h).max(0.0)),
        size,
    }
}

/// আকৃতির ভেতরে থাকা অংশ (০-১), কিনারায় মসৃণ (৪×৪ নমুনা)
fn coverage(shape: BubbleShape, size: u32, px: u32, py: u32, inset: f64) -> f64 {
    let n = size as f64;
    let r = n / 2.0 - inset;
    let mut hit = 0;
    for sy in 0..4 {
        for sx in 0..4 {
            let x = px as f64 + (sx as f64 + 0.5) / 4.0 - n / 2.0;
            let y = py as f64 + (sy as f64 + 0.5) / 4.0 - n / 2.0;
            let inside = match shape {
                BubbleShape::Circle => x.hypot(y) <= r,
                BubbleShape::Rounded => {
                    // অ্যাপের বাবলের মতো: কোণের ব্যাসার্ধ মাপের ২২%
                    let rr = (n * 0.22 - inset).max(0.0);
                    let dx = (x.abs() - (r - rr)).max(0.0);
                    let dy = (y.abs() - (r - rr)).max(0.0);
                    x.abs() <= r && y.abs() <= r && dx.hypot(dy) <= rr
                }
            };
            if inside {
                hit += 1;
            }
        }
    }
    hit as f64 / 16.0
}

/// মাস্ক (PGM: ভেতরে সাদা) আর রিং (PAM: সাদা রিং, বাকিটা স্বচ্ছ) ছবি তৈরি
pub fn write_masks(dir: &Path, size: u32, shape: BubbleShape) -> AppResult<(PathBuf, PathBuf)> {
    // অ্যাপের বাবলের মতো রিং: ২২০px বাবলে ৩px
    let ring = (size as f64 * 3.0 / 208.0).max(2.0);
    let mut mask = format!("P5\n{size} {size}\n255\n").into_bytes();
    let mut rgba = format!(
        "P7\nWIDTH {size}\nHEIGHT {size}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"
    )
    .into_bytes();
    for y in 0..size {
        for x in 0..size {
            let outer = coverage(shape, size, x, y, 0.0);
            let inner = coverage(shape, size, x, y, ring);
            mask.push((outer * 255.0).round() as u8);
            let ring_alpha = ((outer - inner).max(0.0) * 0.92 * 255.0).round() as u8;
            rgba.extend_from_slice(&[255, 255, 255, ring_alpha]);
        }
    }
    let mask_path = dir.join("camera-mask.pgm");
    let ring_path = dir.join("camera-ring.pam");
    fs::write(&mask_path, mask).map_err(|e| AppError::new("export_failed", e.to_string()))?;
    fs::write(&ring_path, rgba).map_err(|e| AppError::new("export_failed", e.to_string()))?;
    Ok((mask_path, ring_path))
}

/// বাবলের মাপ আর জায়গা (pixel), ভিডিওর মাপ থেকে
pub fn bubble_pixels(p: Placement, video_w: u32, video_h: u32) -> (u32, i64, i64) {
    let size = ((video_w as f64 * p.size).round() as u32).max(16) & !1;
    let x = (video_w as f64 * p.x).round() as i64;
    let y = (video_h as f64 * p.y).round() as i64;
    (size, x, y)
}

/// ভিডিওর একটা সেগমেন্টের শুরুতে ক্যামেরার ফাইলের কোন মুহূর্ত (ms; ঋণাত্মক = ক্যামেরা তখনো শুরু হয়নি)।
/// `run_wall_ms`: সেগমেন্টটা যে FFmpeg run-এর, সেটা কখন শুরু (Unix ms);
/// `into_run_ms`: সেই run শুরুর কত পরে সেগমেন্টটা শুরু।
pub fn camera_seek_ms(run_wall_ms: u64, into_run_ms: u64, camera_started_ms: u64) -> i64 {
    (run_wall_ms + into_run_ms) as i64 - camera_started_ms as i64
}

/// ক্যামেরা input-এর FFmpeg argument: সেগমেন্টের সময়ের ক্যামেরা অংশটুকু
pub fn segment_camera_args(path: &Path, seek_ms: i64, duration_ms: u64) -> Vec<String> {
    let mut args = Vec::new();
    if seek_ms > 0 {
        args.extend(["-ss".into(), format!("{:.3}", seek_ms as f64 / 1000.0)]);
    } else if seek_ms < 0 {
        // ক্যামেরা সেগমেন্টের মাঝখানে শুরু হয়েছে: ততক্ষণ পিছিয়ে বসানো
        args.extend(["-itsoffset".into(), format!("{:.3}", -seek_ms as f64 / 1000.0)]);
    }
    // সেগমেন্টের চেয়ে একটু বেশি পড়া, বাকিটা লাগবে না
    args.extend(["-t".into(), format!("{:.3}", (duration_ms + 1000) as f64 / 1000.0)]);
    args.extend(["-i".into(), path.to_string_lossy().into_owned()]);
    args
}

/// ক্যামেরা বাবল বসানোর filter (input: 1 = ক্যামেরা, 2 = মাস্ক, 3 = রিং; ফল `[cam]`)
pub fn camera_filter(spec: CameraSpec, size: u32) -> String {
    let flip = if spec.mirror { "hflip," } else { "" };
    format!(
        "[1:v]crop='min(iw,ih)':'min(iw,ih)',scale={size}:{size}:flags=bicubic,{flip}format=rgba[c0];\
         [2:v]format=gray,scale={size}:{size}[m];\
         [c0][m]alphamerge[c1];\
         [3:v]format=rgba,scale={size}:{size}[ring];\
         [c1][ring]overlay=format=auto:shortest=1[cam]"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN: Rect = Rect { x: 100, y: 100, width: 1000, height: 500 };

    #[test]
    fn bubble_inside_window_maps_to_fractions() {
        // ১.০ scale, ২২০px বাবল, ভেতরের বৃত্ত ২০৮px
        let p = placement(Rect { x: 200, y: 300, width: 220, height: 220 }, 1.0, WIN);
        assert!((p.x - 0.106).abs() < 1e-9);
        assert!((p.y - 0.412).abs() < 1e-9);
        assert!((p.size - 0.208).abs() < 1e-9);
    }

    #[test]
    fn bubble_outside_window_goes_bottom_left() {
        let p = placement(Rect { x: 3000, y: 3000, width: 220, height: 220 }, 1.0, WIN);
        assert_eq!(p.x, EDGE);
        assert!(p.y > 0.5 && p.y < 1.0);
    }

    #[test]
    fn bubble_partly_outside_is_pulled_in() {
        let p = placement(Rect { x: 1000, y: 500, width: 220, height: 220 }, 1.0, WIN);
        assert!(p.x + p.size <= 1.0 + 1e-9);
        assert!(p.y + p.size * 1000.0 / 500.0 <= 1.0 + 1e-9);
    }

    #[test]
    fn segment_seek_follows_the_clock() {
        // ভিডিও run ১০০০-এ শুরু, ক্যামেরা ১৭৫০-এ: প্রথম সেগমেন্টে ক্যামেরা ০.৭৫ সেকেন্ড পরে আসে
        assert_eq!(camera_seek_ms(1000, 0, 1750), -750);
        // একই run-এর তৃতীয় ১০ সেকেন্ডের সেগমেন্ট
        assert_eq!(camera_seek_ms(1000, 20_000, 1750), 19_250);
        // pause-এর পরের run: ক্যামেরা থামেনি, তাই pause-এর সময়টা ক্যামেরার ফাইলে বাদ যায়
        assert_eq!(camera_seek_ms(60_000, 0, 1750), 58_250);
        let p = Path::new("c.webm");
        assert_eq!(segment_camera_args(p, -750, 10_000)[..4], ["-itsoffset", "0.750", "-t", "11.000"]);
        assert_eq!(segment_camera_args(p, 19_250, 10_000)[..2], ["-ss", "19.250"]);
    }

    #[test]
    fn circle_mask_is_round() {
        let size = 64;
        assert_eq!(coverage(BubbleShape::Circle, size, 32, 32, 0.0), 1.0);
        assert_eq!(coverage(BubbleShape::Circle, size, 0, 0, 0.0), 0.0);
        // গোলাকার কোণের বর্গে কোণার একটু ভেতরের বিন্দু বৃত্তের বাইরে কিন্তু বর্গের ভেতরে
        assert_eq!(coverage(BubbleShape::Rounded, size, 32, 1, 0.0), 1.0);
    }
}
