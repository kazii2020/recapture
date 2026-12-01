//! Mixer: প্রতিটা উৎসের buffer থেকে ঘড়ি ধরে (wall clock) অডিও নিয়ে মেশায়।
//!
//! - ঘড়ি ধরে চলে বলে কম্পিউটারে কোনো সাউন্ড না বাজলেও (তখন loopback কোনো data দেয় না)
//!   ঠিক দৈর্ঘ্যের নীরবতা যায়, ফলে ভিডিওর সাথে মিলে থাকে।
//! - প্রতিটা buffer কতটা ভরা তা দেখে capture-এর resampler-কে খুব সামান্য দ্রুত/ধীর
//!   করতে বলে (drift control), যাতে লম্বা রেকর্ডিংয়েও অডিও সরে না যায়।

use std::collections::VecDeque;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{CHANNELS, SAMPLE_RATE};

pub const EVENT_LEVELS: &str = "audio://levels";
pub const EVENT_SINK_LOST: &str = "audio://sink-lost";

/// UI-তে পাঠানোর মতো অডিও ঘটনা। callback হওয়ায় test-এ AppHandle ছাড়াই চালানো যায়।
pub enum AudioEvent {
    Levels(Levels),
    SinkLost,
    DeviceError { source: &'static str, detail: String },
}

pub type EventSink = Arc<dyn Fn(AudioEvent) + Send + Sync>;

const TICK: Duration = Duration::from_millis(10);
const FRAMES_PER_MS: usize = SAMPLE_RATE as usize / 1000;
/// underrun-এর পর এতটুকু জমলে আবার বাজানো শুরু (jitter buffer)
const PRIME_FRAMES: usize = 30 * FRAMES_PER_MS;
/// drift control এই পরিমাণ buffer রাখার চেষ্টা করে
const TARGET_FRAMES: f64 = 50.0 * FRAMES_PER_MS as f64;
/// এর বেশি জমলে পুরোনো অংশ ফেলে দেওয়া হয় (latency সীমিত রাখতে)
const MAX_FRAMES: usize = 300 * FRAMES_PER_MS;
/// শেষ data এর চেয়ে পুরোনো হলে উৎসটা "চুপ" ধরা হয় (loopback-এ সাউন্ড না বাজলে)
const ACTIVE_WINDOW_MS: u64 = 200;
const LEVEL_EVERY: Duration = Duration::from_millis(66);
/// drift সংশোধনের সীমা: ±০.৫%
const MAX_CORRECTION: f64 = 0.005;

fn f32_load(a: &AtomicU32) -> f32 {
    f32::from_bits(a.load(Ordering::Relaxed))
}

/// একটা উৎসের (মাইক বা সিস্টেম) 48 kHz stereo buffer।
pub struct SourceBuffer {
    queue: Mutex<VecDeque<f32>>,
    /// engine শুরুর পর থেকে শেষ data আসার সময় (ms), 0 = কখনো আসেনি
    last_push_ms: AtomicU64,
    /// resampler-এর জন্য আপেক্ষিক ratio (f64 bits)
    correction: AtomicU64,
    epoch: Instant,
}

impl SourceBuffer {
    fn new(epoch: Instant) -> Self {
        Self {
            queue: Mutex::new(VecDeque::with_capacity(MAX_FRAMES * CHANNELS)),
            last_push_ms: AtomicU64::new(0),
            correction: AtomicU64::new(1.0f64.to_bits()),
            epoch,
        }
    }

    /// interleaved stereo যোগ করা
    pub fn push_stereo(&self, samples: &[f32]) {
        let mut q = self.queue.lock().unwrap();
        q.extend(samples.iter().copied());
        Self::trim(&mut q);
        drop(q);
        self.mark();
    }

    /// mono → stereo (দুই চ্যানেলে একই) যোগ করা
    pub fn push_mono(&self, samples: &[f32]) {
        let mut q = self.queue.lock().unwrap();
        for &s in samples {
            q.push_back(s);
            q.push_back(s);
        }
        Self::trim(&mut q);
        drop(q);
        self.mark();
    }

    fn trim(q: &mut VecDeque<f32>) {
        let max = MAX_FRAMES * CHANNELS;
        if q.len() > max {
            // buffer অনেক বেশি জমে গেলে TARGET পর্যন্ত নামিয়ে আনা
            let keep = TARGET_FRAMES as usize * CHANNELS;
            let excess = q.len() - keep;
            q.drain(..excess);
        }
    }

    fn mark(&self) {
        let ms = self.epoch.elapsed().as_millis() as u64;
        self.last_push_ms.store(ms.max(1), Ordering::Relaxed);
    }

    fn is_active(&self) -> bool {
        let last = self.last_push_ms.load(Ordering::Relaxed);
        last != 0 && (self.epoch.elapsed().as_millis() as u64).saturating_sub(last) < ACTIVE_WINDOW_MS
    }

    pub fn correction(&self) -> f64 {
        f64::from_bits(self.correction.load(Ordering::Relaxed))
    }

    fn set_correction(&self, v: f64) {
        self.correction.store(v.to_bits(), Ordering::Relaxed);
    }
}

/// capture, mixer আর UI-এর মধ্যে ভাগ করা অবস্থা
pub struct Shared {
    pub mic: SourceBuffer,
    pub system: SourceBuffer,
    mic_gain: AtomicU32,
    system_gain: AtomicU32,
    pub noise_suppression: AtomicBool,
    stop: AtomicBool,
    /// মেশানো অডিও যেখানে যায় (প্রতিটা চলমান FFmpeg)। সাধারণত একটা; fps বদলের সময়
    /// কিছুক্ষণ পুরনো আর নতুন দুটো FFmpeg একসাথে একই অডিও পায়, যাতে কিছু না হারায়।
    sinks: Mutex<Vec<(u64, TcpStream)>>,
    next_sink: AtomicU64,
    epoch: Instant,
}

impl Shared {
    pub fn new(
        mic_gain: f32,
        system_gain: f32,
        noise_suppression: bool,
    ) -> Self {
        let epoch = Instant::now();
        Self {
            mic: SourceBuffer::new(epoch),
            system: SourceBuffer::new(epoch),
            mic_gain: AtomicU32::new(mic_gain.to_bits()),
            system_gain: AtomicU32::new(system_gain.to_bits()),
            noise_suppression: AtomicBool::new(noise_suppression),
            stop: AtomicBool::new(false),
            sinks: Mutex::new(Vec::new()),
            next_sink: AtomicU64::new(1),
            epoch,
        }
    }

    pub fn set_gains(&self, mic: f32, system: f32) {
        self.mic_gain
            .store(mic.clamp(0.0, 2.0).to_bits(), Ordering::Relaxed);
        self.system_gain
            .store(system.clamp(0.0, 2.0).to_bits(), Ordering::Relaxed);
    }

    /// একটা FFmpeg run শুরু: এখন থেকে মেশানো অডিও সেখানেও যাবে। ফেরত: এই সংযোগের id
    pub fn attach_sink(&self, stream: TcpStream) -> u64 {
        let _ = stream.set_nodelay(true);
        let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
        let id = self.next_sink.fetch_add(1, Ordering::SeqCst);
        self.sinks.lock().unwrap().push((id, stream));
        id
    }

    /// একটা run শেষ: শুধু তার সংযোগ বন্ধ (FFmpeg অডিওর শেষ পায়), অন্যগুলো চলতে থাকে
    pub fn detach_sink(&self, id: u64) {
        let mut sinks = self.sinks.lock().unwrap();
        if let Some(i) = sinks.iter().position(|(sid, _)| *sid == id) {
            let (_, s) = sinks.remove(i);
            let _ = s.shutdown(std::net::Shutdown::Both);
        }
    }

    fn detach_all(&self) {
        for (_, s) in self.sinks.lock().unwrap().drain(..) {
            let _ = s.shutdown(std::net::Shutdown::Both);
        }
    }

    pub fn request_stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.detach_all();
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Levels {
    /// gain-এর পরের peak, 0.0 - 1.0+
    pub mic: f32,
    pub system: f32,
}

/// প্রতিটা উৎসের mixer-পাশের অবস্থা
struct Tap {
    primed: bool,
    avg_fill: f64,
    scratch: Vec<f32>,
}

impl Tap {
    fn new() -> Self {
        Self {
            primed: false,
            avg_fill: TARGET_FRAMES,
            scratch: Vec::new(),
        }
    }

    /// `frames` ফ্রেম নেওয়া; না থাকলে নীরবতা। সাথে drift control আপডেট।
    fn take(&mut self, buf: &SourceBuffer, frames: usize) {
        self.scratch.clear();
        self.scratch.resize(frames * CHANNELS, 0.0);

        let fill = {
            let mut q = buf.queue.lock().unwrap();
            let avail = q.len() / CHANNELS;
            if !self.primed && avail >= PRIME_FRAMES {
                self.primed = true;
            }
            if self.primed {
                let n = avail.min(frames);
                for (dst, src) in self.scratch.iter_mut().zip(q.drain(..n * CHANNELS)) {
                    *dst = src;
                }
                if n < frames {
                    self.primed = false; // underrun: আবার জমা হওয়া পর্যন্ত নীরবতা
                }
            }
            q.len() / CHANNELS
        };

        // drift control: buffer TARGET-এর বেশি ভরা হলে উৎসকে একটু ধীর করা, কম হলে দ্রুত
        if buf.is_active() && self.primed {
            self.avg_fill = self.avg_fill * 0.98 + fill as f64 * 0.02;
            let err_secs = (self.avg_fill - TARGET_FRAMES) / SAMPLE_RATE as f64;
            let rel = (1.0 - err_secs * 0.05).clamp(1.0 - MAX_CORRECTION, 1.0 + MAX_CORRECTION);
            buf.set_correction(rel);
        } else {
            self.avg_fill = TARGET_FRAMES;
        }
    }

    fn peak(&self, gain: f32) -> f32 {
        self.scratch
            .iter()
            .fold(0.0f32, |m, s| m.max(s.abs()))
            * gain
    }
}

/// নরম limiter: ±1-এর কাছে গেলে ধীরে চেপে দেয়, হঠাৎ কেটে যায় না
fn soft_clip(x: f32) -> f32 {
    const KNEE: f32 = 0.9;
    let a = x.abs();
    if a <= KNEE {
        x
    } else {
        let over = (a - KNEE) / (1.0 - KNEE);
        x.signum() * (KNEE + (1.0 - KNEE) * over.tanh())
    }
}

pub fn spawn_mixer(shared: Arc<Shared>, events: EventSink) -> JoinHandle<()> {
    std::thread::Builder::new()
        .name("audio-mixer".into())
        .spawn(move || run(shared, events))
        .expect("spawn mixer thread")
}

fn run(shared: Arc<Shared>, events: EventSink) {
    let mut mic = Tap::new();
    let mut system = Tap::new();
    let mut produced: u64 = 0;
    let mut out: Vec<f32> = Vec::new();
    let mut bytes: Vec<u8> = Vec::new();
    let mut levels = Levels::default();
    let mut last_level = Instant::now();
    let mut next_tick = Instant::now();

    while !shared.stop.load(Ordering::SeqCst) {
        next_tick += TICK;
        let now = Instant::now();
        if next_tick > now {
            std::thread::sleep(next_tick - now);
        } else if now - next_tick > Duration::from_millis(200) {
            next_tick = now; // অনেক পিছিয়ে পড়লে (কম্পিউটার আটকে গেলে) আবার ঠিক করা
        }

        let due = (shared.epoch.elapsed().as_secs_f64() * SAMPLE_RATE as f64) as u64;
        // একবারে সর্বোচ্চ ২০০ms (দীর্ঘ আটকে যাওয়ার পর বিশাল burst এড়াতে)
        let frames = due.saturating_sub(produced).min(200 * FRAMES_PER_MS as u64) as usize;
        produced = due;
        if frames == 0 {
            continue;
        }

        let mic_gain = f32_load(&shared.mic_gain);
        let sys_gain = f32_load(&shared.system_gain);
        mic.take(&shared.mic, frames);
        system.take(&shared.system, frames);

        levels.mic = levels.mic.max(mic.peak(mic_gain));
        levels.system = levels.system.max(system.peak(sys_gain));

        out.clear();
        out.extend(
            mic.scratch
                .iter()
                .zip(&system.scratch)
                .map(|(m, s)| soft_clip(m * mic_gain + s * sys_gain)),
        );

        {
            let mut sinks = shared.sinks.lock().unwrap();
            if !sinks.is_empty() {
                bytes.clear();
                bytes.reserve(out.len() * 4);
                for s in &out {
                    bytes.extend_from_slice(&s.to_le_bytes());
                }
                let before = sinks.len();
                sinks.retain_mut(|(_, stream)| stream.write_all(&bytes).is_ok());
                if sinks.len() < before {
                    events(AudioEvent::SinkLost);
                }
            }
        }

        if last_level.elapsed() >= LEVEL_EVERY {
            events(AudioEvent::Levels(levels));
            levels = Levels::default();
            last_level = Instant::now();
        }
    }
}
