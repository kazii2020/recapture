//! রেকর্ডিং চলার সময় কম্পিউটারের চাপ পাহারা দেওয়া।
//!
//! FFmpeg real-time-এর সাথে তাল রাখতে না পারলে (encode ধীর, বা অনেক ফ্রেম বাদ পড়ছে) ভিডিও
//! ঝাঁকুনি দেয়। টানা কয়েক সেকেন্ড এমন থাকলে রেকর্ডিং না থামিয়ে কম fps-এ চলে যাওয়া হয়
//! (`commands::lower_fps`: নতুন FFmpeg আগে চালু, তারপর পুরনোটা থামে, তাই কিছু হারায় না)।
//!
//! সাময়িক ঝাঁকুনিতে বদল হয় না: শেষ ~১০ সেকেন্ডের গড় দেখা হয়, শুরুর কয়েক সেকেন্ড বাদ,
//! আর পরপর কয়েকবার চাপ পাওয়া গেলে তবেই।

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use super::commands::{self, Progress, Slot, EVENT_FPS_LOWERED};

/// এর চেয়ে কম fps-এ নামা হয় না
const FPS_STEPS: [u32; 5] = [60, 30, 24, 20, 15];
/// কতটা সময়ের গড় দেখা হয়
const WINDOW: Duration = Duration::from_secs(10);
/// এর কম সময়ের তথ্য থাকলে সিদ্ধান্ত নয়
const MIN_SPAN: Duration = Duration::from_secs(8);
/// run শুরুর এতক্ষণ পর থেকে দেখা (শুরুতে encoder গরম হতে সময় নেয়)
const WARMUP: Duration = Duration::from_secs(12);
/// এর চেয়ে ধীর মানে FFmpeg পিছিয়ে পড়ছে (1.0 = real-time)
const MIN_SPEED: f64 = 0.90;
/// এর চেয়ে বেশি ফ্রেম বাদ পড়লে চাপ
const MAX_DROP_RATIO: f64 = 0.05;
/// পরপর এতবার (প্রতি সেকেন্ডে একবার দেখা) চাপ পেলে fps কমানো
const CONFIRM_CHECKS: u32 = 3;
const CHECK_EVERY: Duration = Duration::from_secs(1);

/// পরের ধাপের কম fps (`None`: আর কমানো যায় না)
pub fn next_fps(fps: u32) -> Option<u32> {
    FPS_STEPS.iter().copied().find(|&f| f < fps)
}

#[derive(Debug, Clone, Copy)]
struct Sample {
    at: Instant,
    out_ms: u64,
    frames: u64,
    drops: u64,
}

/// একটা run-এর progress থেকে চাপ শনাক্ত করা
#[derive(Default)]
pub struct Detector {
    run: Option<Instant>,
    samples: VecDeque<Sample>,
    strained: u32,
}

impl Detector {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// নতুন progress দেওয়া; fps কমানো উচিত হলে true
    pub fn feed(&mut self, now: Instant, run_id: Instant, p: &Progress) -> bool {
        if self.run != Some(run_id) {
            self.reset();
            self.run = Some(run_id);
        }
        self.samples.push_back(Sample { at: now, out_ms: p.out_time_ms, frames: p.frame, drops: p.drop_frames });
        while self.samples.front().is_some_and(|s| now.duration_since(s.at) > WINDOW) {
            self.samples.pop_front();
        }
        if now.duration_since(run_id) < WARMUP {
            self.strained = 0;
            return false;
        }
        let (a, b) = (self.samples.front().unwrap(), self.samples.back().unwrap());
        let span = b.at.duration_since(a.at);
        if span < MIN_SPAN {
            return false;
        }
        let speed = b.out_ms.saturating_sub(a.out_ms) as f64 / span.as_millis() as f64;
        let made = (b.frames + b.drops).saturating_sub(a.frames + a.drops);
        let dropped = b.drops.saturating_sub(a.drops);
        let drop_ratio = if made > 0 { dropped as f64 / made as f64 } else { 0.0 };

        if speed < MIN_SPEED || drop_ratio > MAX_DROP_RATIO {
            self.strained += 1;
        } else {
            self.strained = 0;
        }
        self.strained >= CONFIRM_CHECKS
    }
}

#[derive(Clone, serde::Serialize)]
struct FpsLowered {
    from: u32,
    to: u32,
}

/// এই রেকর্ডিং যতক্ষণ চলে, পেছনে পাহারা (প্রতি সেকেন্ডে একবার, খুব হালকা)
pub(super) fn spawn(app: AppHandle, slot: Slot, recording_id: String) {
    std::thread::Builder::new()
        .name("fps-guard".into())
        .spawn(move || {
            let mut detector = Detector::default();
            loop {
                std::thread::sleep(CHECK_EVERY);
                let snapshot = match commands::run_snapshot(&slot, &recording_id) {
                    None => break, // রেকর্ডিং শেষ
                    Some(None) => {
                        detector.reset(); // pause
                        continue;
                    }
                    Some(Some(s)) => s,
                };
                if !snapshot.may_lower {
                    detector.reset();
                    continue;
                }
                if detector.feed(Instant::now(), snapshot.run_id, &snapshot.progress) {
                    if let Some((from, to)) = commands::lower_fps(&app, &slot, &recording_id) {
                        let _ = app.emit(EVENT_FPS_LOWERED, FpsLowered { from, to });
                    }
                    detector.reset();
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn progress(out_ms: u64, frame: u64, drops: u64) -> Progress {
        Progress { frame, drop_frames: drops, out_time_ms: out_ms, ..Default::default() }
    }

    #[test]
    fn fps_steps_down_to_a_floor() {
        assert_eq!(next_fps(60), Some(30));
        assert_eq!(next_fps(30), Some(24));
        assert_eq!(next_fps(24), Some(20));
        assert_eq!(next_fps(20), Some(15));
        assert_eq!(next_fps(15), None);
    }

    /// `rate` = প্রতি সেকেন্ডে কত ms ভিডিও তৈরি হয় (1000 = real-time)
    fn run(rate: u64, drops_per_sec: u64, secs: u64) -> Vec<bool> {
        let start = Instant::now();
        let mut d = Detector::default();
        (1..=secs)
            .map(|s| {
                let now = start + Duration::from_secs(s);
                d.feed(now, start, &progress(s * rate, s * 30, s * drops_per_sec))
            })
            .collect()
    }

    #[test]
    fn real_time_never_lowers() {
        assert!(run(1000, 0, 60).iter().all(|&x| !x));
        // সামান্য কম গতি (0.95) বা অল্প ফ্রেম বাদ (৩%) চাপ নয়
        assert!(run(950, 1, 60).iter().all(|&x| !x));
    }

    #[test]
    fn sustained_slowness_lowers_after_warmup() {
        let r = run(800, 0, 30);
        let first = r.iter().position(|&x| x).expect("should lower");
        // warm-up (১২s) + পরপর ৩ বার দেখা
        assert!((13..=16).contains(&(first + 1)), "lowered at {}s", first + 1);
    }

    #[test]
    fn heavy_drops_lower() {
        // প্রতি সেকেন্ডে ৩০ ফ্রেম তৈরি, ৫টা বাদ (১৪%)
        assert!(run(1000, 5, 30).iter().any(|&x| x));
    }

    #[test]
    fn a_short_hiccup_does_not_lower() {
        let start = Instant::now();
        let mut d = Detector::default();
        let mut out = 0;
        let mut lowered = false;
        for s in 1..=60u64 {
            // ২০ সেকেন্ডে একবার ১ সেকেন্ডের আটকে যাওয়া
            out += if s == 20 { 0 } else { 1000 };
            lowered |= d.feed(start + Duration::from_secs(s), start, &progress(out, s * 30, 0));
        }
        assert!(!lowered);
    }

    #[test]
    fn new_run_starts_fresh() {
        let start = Instant::now();
        let mut d = Detector::default();
        for s in 1..=11 {
            d.feed(start + Duration::from_secs(s), start, &progress(s * 700, s * 30, 0));
        }
        // অন্য run (fps বদলের পর): warm-up আবার
        let next = start + Duration::from_secs(11);
        assert!(!d.feed(next + Duration::from_secs(1), next, &progress(700, 30, 0)));
    }
}
