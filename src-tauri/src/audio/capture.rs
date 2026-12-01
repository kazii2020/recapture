//! একটা ডিভাইস থেকে অডিও ধরা (cpal/WASAPI) আর mixer-এর জন্য প্রস্তুত করা:
//! চ্যানেল ঠিক করা → 48 kHz-এ resample (drift সংশোধনসহ) → মাইকে RNNoise।

use std::sync::atomic::Ordering;
use std::sync::Arc;

use cpal::traits::DeviceTrait;
use cpal::{FromSample, SampleFormat, SizedSample};
use nnnoiseless::DenoiseState;
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{
    Adjustable, Async, FixedAsync, Resampler, SincInterpolationParameters, WindowFunction,
};

use super::mixer::{Shared, SourceBuffer};
use super::SAMPLE_RATE;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceKind {
    /// মাইক: mono করে নয়েজ কমানো হয়
    Mic,
    /// কম্পিউটারের সাউন্ড: আউটপুট ডিভাইস থেকে loopback, stereo
    System,
}

impl SourceKind {
    fn out_channels(self) -> usize {
        match self {
            SourceKind::Mic => 1,
            SourceKind::System => 2,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::Mic => "mic",
            SourceKind::System => "system",
        }
    }
}

/// RNNoise ৪৮০ ফ্রেম (10ms) করে কাজ করে, আর মান i16-এর পরিসরে চায়
const DENOISE_FRAME: usize = DenoiseState::FRAME_SIZE;
const I16_SCALE: f32 = 32767.0;

struct Processor {
    kind: SourceKind,
    in_channels: usize,
    out_channels: usize,
    resampler: Async<f32>,
    /// resampler-এর জন্য অপেক্ষমাণ (ইনপুট রেটে, out_channels)
    pending: Vec<f32>,
    resampled: Vec<f32>,
    current_correction: f64,
    denoiser: Option<Box<DenoiseState<'static>>>,
    denoise_in: Vec<f32>,
    denoise_out: Vec<f32>,
    shared: Arc<Shared>,
}

impl Processor {
    fn new(
        kind: SourceKind,
        in_channels: usize,
        in_rate: u32,
        shared: Arc<Shared>,
    ) -> Result<Self, AppError> {
        let out_channels = kind.out_channels();
        let chunk = (in_rate as usize / 100).max(64); // ~10ms
        let resampler = Async::<f32>::new_sinc(
            SAMPLE_RATE as f64 / in_rate as f64,
            1.01,
            &SincInterpolationParameters::new(128, WindowFunction::BlackmanHarris2),
            chunk,
            out_channels,
            FixedAsync::Input,
        )
        .map_err(|e| AppError::new("audio_init_failed", e.to_string()))?;
        let resampled = vec![0.0; resampler.output_frames_max() * out_channels];

        Ok(Self {
            kind,
            in_channels,
            out_channels,
            resampler,
            pending: Vec::with_capacity(chunk * out_channels * 4),
            resampled,
            current_correction: 1.0,
            denoiser: (kind == SourceKind::Mic).then(DenoiseState::new),
            denoise_in: Vec::with_capacity(DENOISE_FRAME * 4),
            denoise_out: vec![0.0; DENOISE_FRAME],
            shared,
        })
    }

    fn buffer(&self) -> &SourceBuffer {
        match self.kind {
            SourceKind::Mic => &self.shared.mic,
            SourceKind::System => &self.shared.system,
        }
    }

    fn process<T>(&mut self, data: &[T])
    where
        T: Copy,
        f32: FromSample<T>,
    {
        // ১. চ্যানেল ঠিক করা
        for frame in data.chunks_exact(self.in_channels) {
            let s = |i: usize| f32::from_sample_(frame[i]);
            match (self.kind, self.in_channels) {
                (SourceKind::Mic, n) => {
                    let sum: f32 = (0..n).map(s).sum();
                    self.pending.push(sum / n as f32);
                }
                (SourceKind::System, 1) => {
                    self.pending.push(s(0));
                    self.pending.push(s(0));
                }
                (SourceKind::System, n) => {
                    // 5.1/7.1 হলে center চ্যানেল দুই পাশে মেশানো
                    let center = if n >= 3 { s(2) * 0.707 } else { 0.0 };
                    self.pending.push(s(0) + center);
                    self.pending.push(s(1) + center);
                }
            }
        }

        // ২. mixer-এর বলা drift সংশোধন
        let wanted = self.buffer().correction();
        if (wanted - self.current_correction).abs() > 1e-6
            && self.resampler.set_resample_ratio_relative(wanted, true).is_ok()
        {
            self.current_correction = wanted;
        }

        // ৩. 48 kHz-এ resample
        let ch = self.out_channels;
        loop {
            let need = self.resampler.input_frames_next();
            if self.pending.len() < need * ch {
                break;
            }
            let out_cap = self.resampled.len() / ch;
            let result = {
                let Ok(input) = InterleavedSlice::new(&self.pending[..need * ch], ch, need) else {
                    break;
                };
                let Ok(mut output) = InterleavedSlice::new_mut(&mut self.resampled, ch, out_cap)
                else {
                    break;
                };
                self.resampler.process_into_buffer(&input, &mut output, None)
            };
            self.pending.drain(..need * ch);
            let Ok((_, written)) = result else { continue };
            let n = written * ch;

            match self.kind {
                SourceKind::System => {
                    let out = &self.resampled[..n];
                    self.shared.system.push_stereo(out);
                }
                SourceKind::Mic => {
                    self.denoise_in.extend_from_slice(&self.resampled[..n]);
                    self.flush_denoise();
                }
            }
        }
    }

    /// ৪. মাইকে RNNoise (চালু থাকলে), 10ms করে
    fn flush_denoise(&mut self) {
        let enabled = self.shared.noise_suppression.load(Ordering::Relaxed);
        while self.denoise_in.len() >= DENOISE_FRAME {
            let frame: Vec<f32> = self.denoise_in.drain(..DENOISE_FRAME).collect();
            match (&mut self.denoiser, enabled) {
                (Some(dn), true) => {
                    let scaled: Vec<f32> = frame.iter().map(|s| s * I16_SCALE).collect();
                    dn.process_frame(&mut self.denoise_out, &scaled);
                    for s in self.denoise_out.iter_mut() {
                        *s /= I16_SCALE;
                    }
                    self.shared.mic.push_mono(&self.denoise_out);
                }
                _ => self.shared.mic.push_mono(&frame),
            }
        }
    }
}

/// ডিভাইস থেকে অডিও ধরা শুরু। ফেরত দেওয়া stream drop হলে ধরা বন্ধ হয়।
pub fn start(
    kind: SourceKind,
    device: &cpal::Device,
    shared: Arc<Shared>,
    on_error: impl Fn(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, AppError> {
    let supported = match kind {
        SourceKind::Mic => device.default_input_config(),
        // আউটপুট ডিভাইসে input stream খুললে cpal নিজেই WASAPI loopback চালু করে
        SourceKind::System => device.default_output_config(),
    }
    .map_err(|e| map_error(kind, &e))?;

    let config = supported.config();
    let mut processor = Processor::new(
        kind,
        config.channels as usize,
        config.sample_rate,
        shared,
    )?;

    fn build<T>(
        device: &cpal::Device,
        config: cpal::StreamConfig,
        mut processor: Processor,
        on_error: impl Fn(cpal::Error) + Send + 'static,
    ) -> Result<cpal::Stream, cpal::Error>
    where
        T: SizedSample + Send + 'static,
        f32: FromSample<T>,
    {
        device.build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| processor.process(data),
            on_error,
            None,
        )
    }

    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(device, config, processor, on_error),
        SampleFormat::I16 => build::<i16>(device, config, processor, on_error),
        SampleFormat::I32 => build::<i32>(device, config, processor, on_error),
        SampleFormat::U16 => build::<u16>(device, config, processor, on_error),
        other => {
            // খুব বিরল ফরম্যাট
            processor.pending.clear();
            return Err(AppError::new(
                match kind {
                    SourceKind::Mic => "mic_failed",
                    SourceKind::System => "system_audio_failed",
                },
                format!("unsupported sample format {other:?}"),
            ));
        }
    }
    .map_err(|e| map_error(kind, &e))?;

    use cpal::traits::StreamTrait;
    stream.play().map_err(|e| map_error(kind, &e))?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// real-time-এর কত ভাগ সময় প্রসেসিংয়ে লাগে (১.০ = ঠিক real-time, এর বেশি হলে অডিও ভাঙবে)
    fn load(kind: SourceKind, in_channels: usize, in_rate: u32, denoise: bool) -> f64 {
        let shared = Arc::new(Shared::new(1.0, 1.0, denoise));
        let mut p = Processor::new(kind, in_channels, in_rate, shared).unwrap();
        // WASAPI-র মতো 10ms করে callback
        let chunk: Vec<f32> = (0..in_rate as usize / 100 * in_channels)
            .map(|i| (i as f32 * 0.05).sin() * 0.3)
            .collect();
        let secs = 3;
        let start = Instant::now();
        for _ in 0..secs * 100 {
            p.process(&chunk);
        }
        start.elapsed().as_secs_f64() / secs as f64
    }

    /// `cargo test --lib audio_processing_speed -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn audio_processing_speed() {
        let mic = load(SourceKind::Mic, 2, 48_000, true);
        let mic_raw = load(SourceKind::Mic, 2, 48_000, false);
        let mic_44k = load(SourceKind::Mic, 2, 44_100, true);
        let system = load(SourceKind::System, 2, 48_000, false);
        let pct = |x: f64| format!("{:.1}%", x * 100.0);
        println!("real-time-এর কত ভাগ সময় লাগে (কম = ভালো):");
        println!("  mic 48k + RNNoise : {}", pct(mic));
        println!("  mic 48k, RNNoise ছাড়া: {}", pct(mic_raw));
        println!("  mic 44.1k + RNNoise: {}", pct(mic_44k));
        println!("  system 48k        : {}", pct(system));
        // দুটো উৎস আলাদা thread-এ চলে, তবু প্রতিটা callback-কে অনেক কম সময়ে শেষ হতে হয়
        assert!(mic_44k < 0.25 && system < 0.25, "অডিও প্রসেসিং খুব ধীর");
    }
}

fn map_error(kind: SourceKind, e: &cpal::Error) -> AppError {
    use cpal::ErrorKind as K;
    let code = match (kind, e.kind()) {
        (SourceKind::Mic, K::PermissionDenied) => "mic_permission",
        (SourceKind::Mic, K::DeviceBusy) => "mic_busy",
        (SourceKind::Mic, K::DeviceNotAvailable) => "mic_unavailable",
        (SourceKind::Mic, _) => "mic_failed",
        (SourceKind::System, _) => "system_audio_failed",
    };
    AppError::new(code, e.to_string())
}
