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
/// ভিডিও এতক্ষণ একটাও নতুন ফ্রেম না দিলে ক্যাপচার আটকে গেছে ধরে আবার চালু করা হয়
/// (STALL_TIMEOUT-এর চেয়ে কম, যাতে রেকর্ডিং থামার আগেই ঠিক হয়)। ddagrab idle স্ক্রিনেও
/// ফ্রেম duplicate করে পাঠায়, তাই ফ্রেম-গোনা থামা মানে সত্যিই ক্যাপচার বন্ধ।
const FREEZE_TIMEOUT: Duration = Duration::from_secs(6);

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

/// ভিডিও ফ্রেম থেমে গেছে কিনা পাহারা। অডিও চললে out_time/speed এগোতেই থাকে, তাই সেসব না দেখে
/// শুধু ভিডিও ফ্রেম-গোনা দেখা হয়: টানা `FREEZE_TIMEOUT` ধরে একটাও নতুন ফ্রেম না এলে ক্যাপচার
/// আটকে গেছে। নতুন run এলে (fps বদল বা restart) আবার শুরু থেকে গোনা হয়, তাই ঠিক পরপর দুবার
/// restart হয় না — প্রতিবার একটা পুরো সময়-জানালা পাওয়া যায়।
#[derive(Default)]
struct FreezeDetector {
    run: Option<Instant>,
    last_frame: u64,
    last_change: Option<Instant>,
}

impl FreezeDetector {
    fn reset(&mut self) {
        *self = Self::default();
    }

    /// ক্যাপচার আবার চালু করা উচিত হলে true
    fn feed(&mut self, now: Instant, run_id: Instant, frame: u64, restartable: bool) -> bool {
        if self.run != Some(run_id) {
            self.run = Some(run_id);
            self.last_frame = frame;
            self.last_change = Some(now);
            return false;
        }
        if frame != self.last_frame {
            self.last_frame = frame;
            self.last_change = Some(now);
        }
        restartable && self.last_change.is_some_and(|t| now.duration_since(t) > FREEZE_TIMEOUT)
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
            let mut freeze = FreezeDetector::default();
            loop {
                std::thread::sleep(CHECK_EVERY);
                let snapshot = match commands::run_snapshot(&slot, &recording_id) {
                    None => break, // রেকর্ডিং শেষ
                    Some(None) => {
                        detector.reset(); // pause
                        freeze.reset();
                        continue;
                    }
                    Some(Some(s)) => s,
                };
                // ভিডিও আটকে গেছে কিনা আগে দেখা (fps কমানোর সাথে সম্পর্কহীন): আটকালে একই
                // fps-এ নতুন ddagrab চালু। সফল/ব্যর্থ যাই হোক আবার শুরু থেকে গোনা হয়।
                if freeze.feed(Instant::now(), snapshot.run_id, snapshot.progress.frame, snapshot.restartable) {
                    commands::restart_capture(&app, &slot, &recording_id);
                    freeze.reset();
                    detector.reset();
                    continue;
                }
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
    fn frozen_video_triggers_restart_after_timeout() {
        let start = Instant::now();
        let mut f = FreezeDetector::default();
        // প্রথম বার: শুরু, এখনো আটকায়নি
        assert!(!f.feed(start, start, 30, true));
        // ফ্রেম একদম থেমে আছে (৩০-এই আটকে)
        let mut fired = None;
        for s in 1..=10u64 {
            if f.feed(start + Duration::from_secs(s), start, 30, true) {
                fired = Some(s);
                break;
            }
        }
        // FREEZE_TIMEOUT (৬s) পার হলে
        assert_eq!(fired, Some(7));
    }

    #[test]
    fn advancing_video_never_restarts() {
        let start = Instant::now();
        let mut f = FreezeDetector::default();
        // প্রতি সেকেন্ডে ফ্রেম বাড়ছে → কখনো আটকানো ধরা হয় না
        assert!((0..30u64).all(|s| !f.feed(start + Duration::from_secs(s), start, s * 30, true)));
    }

    #[test]
    fn window_recording_is_never_restarted() {
        let start = Instant::now();
        let mut f = FreezeDetector::default();
        // উইন্ডো রেকর্ডিং (restartable = false): ফ্রেম না এলেও restart নয়
        assert!((0..30u64).all(|s| !f.feed(start + Duration::from_secs(s), start, 30, false)));
    }

    #[test]
    fn a_new_run_gets_a_fresh_window() {
        let start = Instant::now();
        let mut f = FreezeDetector::default();
        // পুরনো run ৬s ধরে আটকে ছিল
        for s in 0..=7u64 {
            f.feed(start + Duration::from_secs(s), start, 100, true);
        }
        // restart হলো → নতুন run (নতুন id): ঠিক পরেই আবার আটকানো ধরা যাবে না
        let next = start + Duration::from_secs(8);
        assert!(!f.feed(next, next, 0, true));
        assert!(!f.feed(next + Duration::from_secs(3), next, 0, true));
        // নতুন run-ও ৬s আটকে থাকলে তবেই আবার restart
        assert!(f.feed(next + Duration::from_secs(7), next, 0, true));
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
