//! অডিও: মাইক + কম্পিউটারের সাউন্ড ধরা, 48 kHz-এ আনা, নয়েজ কমানো, মেশানো, FFmpeg-এ পাঠানো।
//!
//! ```text
//! মাইক ──► mono ──► 48kHz ──► RNNoise ──┐
//!                                        ├─► mixer (ঘড়ি ধরে) ──► TCP ──► FFmpeg
//! সিস্টেম সাউন্ড (loopback) ──► 48kHz ───┘        └─► লেভেল মিটার
//! ```

pub mod capture;
pub mod commands;
pub mod devices;
pub mod mixer;

pub use commands::AudioState;

/// সব অডিও এই রেটে মেশানো ও রেকর্ড হয়
pub const SAMPLE_RATE: u32 = 48_000;
/// mixer-এর আউটপুট সবসময় stereo
pub const CHANNELS: usize = 2;
