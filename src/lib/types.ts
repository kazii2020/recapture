// Rust (src-tauri/src/recorder) এর type-গুলোর TypeScript রূপ
import type { Target } from "./targets";

export type Quality = "low" | "medium" | "high";
export type CaptureMethod = "ddagrab" | "gdigrab";
export type Encoder = "nvenc" | "qsv" | "amf" | "media_foundation" | "x264";

export interface EncoderTest {
  encoder: Encoder;
  label: string;
  ok: boolean;
  realtimeFactor: number;
  error: string | null;
}

export interface MachineProfile {
  probeVersion: number;
  capture: CaptureMethod;
  encoder: Encoder;
  encoderLabel: string;
  tests: EncoderTest[];
  ffmpegVersion: string;
  probedAt: string;
}

export interface Progress {
  frame: number;
  fps: number;
  dropFrames: number;
  dupFrames: number;
  outTimeMs: number;
  speed: number;
}

export interface StartOptions {
  quality: Quality;
  encoder: Encoder;
  capture: CaptureMethod;
  outputDir: string;
  withAudio: boolean;
  /** পুরো স্ক্রিন, অংশ, না উইন্ডো */
  target: Target;
  /** উইন্ডো রেকর্ডিংয়ে ক্যামেরা: পরে ভিডিওতে বসানোর জন্য বাবলের আকৃতি */
  camera: { shape: "circle" | "rounded"; mirror: boolean } | null;
}

export interface StartInfo {
  outputPath: string;
  encoderLabel: string;
  fps: number;
  hasAudio: boolean;
}

export interface ActiveStatus {
  outputPath: string;
  /** pause-এর সময় বাদে */
  elapsedMs: number;
  paused: boolean;
  hasAudio: boolean;
}

/** রেকর্ডিং নিজে থেকে থামার কারণ; "recovered" = ক্র্যাশের পর ফিরিয়ে আনা */
export type StopReason = "ffmpeg_exited" | "stalled" | "disk_full" | "recovered" | "window_closed";

/** ক্র্যাশের পর পড়ে থাকা রেকর্ডিং (src-tauri/src/recorder/recovery.rs) */
export interface Recoverable {
  id: string;
  startedAt: string | null;
  segments: number;
  sizeBytes: number;
}

export interface RecordingResult {
  path: string;
  sizeBytes: number;
  durationMs: number;
  segments: number;
  unexpectedStop: boolean;
}

export interface ExportProgress {
  /** ০ থেকে ১ */
  fraction: number;
}

/** সেভের সময় ভিডিওর আকৃতি। "original" = যেমন রেকর্ড হয়েছে (সাথে সাথে সেভ)। */
export type Aspect = "original" | "reels";

/** নতুন আকৃতিতে ছবি কীভাবে বসবে */
export type FitMode =
  /** পুরো ছবি থাকে, উপরে-নিচে ঝাপসা পটভূমি */
  | "fit"
  /** ফ্রেম ভরে যায়, দুপাশ কাটা পড়ে */
  | "crop";

export interface AppError {
  code: string;
  detail: string;
}

// ---- অডিও (src-tauri/src/audio) ----

export interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface AudioDevices {
  inputs: AudioDeviceInfo[];
  output: AudioDeviceInfo | null;
}

export interface AudioConfig {
  micEnabled: boolean;
  micDeviceId: string | null;
  systemEnabled: boolean;
  noiseSuppression: boolean;
  micVolume: number;
  systemVolume: number;
}

export interface SourceReport {
  running: boolean;
  deviceId: string | null;
  deviceName: string | null;
  fellBack: boolean;
  error: AppError | null;
}

export interface AudioStartReport {
  mic: SourceReport;
  system: SourceReport;
}

export interface Levels {
  mic: number;
  system: number;
}

// ---- লগইন (src-tauri/src/auth.rs) ----

/** Rust থেকে আসা Google token, শুধু Firebase-এ লগইনের জন্য। refresh token কখনো এখানে আসে না। */
export interface GoogleTokens {
  idToken: string | null;
  accessToken: string;
}

/** লগইন করা ব্যবহারকারী। লোকালে cache থাকে, তাই ইন্টারনেট ছাড়াও অ্যাপ খোলে। */
export interface Account {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
}

// ---- রেকর্ডের আগের চেক আর টেস্ট (src-tauri/src/preflight.rs) ----

export interface Problem {
  code: string;
  level: "warning" | "error";
  /** "ঠিক করুন" বাটন যা করবে */
  fix: "choose_folder" | "unmute_mic" | null;
  /** disk_low-এ কত মিনিট বাকি */
  minutes: number | null;
  detail: string;
}

export interface PreflightReport {
  problems: Problem[];
  minutesLeft: number | null;
}

export interface PreflightOptions {
  outputDir: string;
  quality: Quality;
  micEnabled: boolean;
  micDeviceId: string | null;
}

export interface RecordingAnalysis {
  hasAudioStream: boolean;
  /** রেকর্ড হওয়া অডিওর সবচেয়ে জোরালো অংশ (dB) */
  maxVolumeDb: number | null;
  blackSecs: number;
  durationSecs: number;
}
