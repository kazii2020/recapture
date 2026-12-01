import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ActiveStatus,
  Aspect,
  Encoder,
  ExportProgress,
  FitMode,
  Recoverable,
  StopReason,
  AppError,
  AudioConfig,
  AudioDevices,
  AudioStartReport,
  GoogleTokens,
  Levels,
  MachineProfile,
  PreflightOptions,
  PreflightReport,
  Progress,
  Quality,
  RecordingAnalysis,
  RecordingResult,
  StartInfo,
  StartOptions,
} from "./types";

/** Rust রেকর্ডিং ইঞ্জিনের সাথে যোগাযোগ */
export const recorder = {
  probeMachine: () => invoke<MachineProfile>("probe_machine"),
  probeVersion: () => invoke<number>("probe_version"),
  defaultOutputDir: () => invoke<string>("default_output_dir"),
  start: (options: StartOptions) => invoke<StartInfo>("start_recording", { options }),
  stop: () => invoke<RecordingResult>("stop_recording"),
  /** ফেরত দেয়: এ পর্যন্ত কতক্ষণ রেকর্ড হয়েছে (ms, pause বাদে) */
  pause: () => invoke<number>("pause_recording"),
  resume: () => invoke<number>("resume_recording"),
  status: () => invoke<ActiveStatus | null>("recording_status"),
  open: (path: string) => invoke<void>("open_recording", { path }),
  reveal: (path: string) => invoke<void>("reveal_recording", { path }),
  /**
   * সেভের আগে playback speed আর আকৃতি বদলানো।
   * শুধু speed হলে stream copy (সাথে সাথে) আর আসল ফাইল মুছে যায়;
   * আকৃতি বদলালে ভিডিও আবার encode হয় আর **আসল ফাইলটা থেকে যায়**।
   */
  changeSpeed: (
    path: string,
    speed: number,
    options?: { aspect?: Aspect; fit?: FitMode; encoder?: Encoder; quality?: Quality },
  ) => invoke<RecordingResult>("change_speed", { path, speed, ...options }),
  cancelExport: () => invoke<void>("cancel_export"),
  discard: (path: string) => invoke<void>("discard_recording", { path }),

  onProgress: (cb: (p: Progress) => void) =>
    listen<Progress>("recorder://progress", (e) => cb(e.payload)),
  onUnexpectedStop: (cb: (reason: StopReason) => void) =>
    listen<{ reason: StopReason }>("recorder://unexpected-stop", (e) => cb(e.payload.reason)),
  onExportProgress: (cb: (p: ExportProgress) => void) =>
    listen<ExportProgress>("recorder://export-progress", (e) => cb(e.payload)),
  /** কম্পিউটারে চাপ পড়ায় রেকর্ডিং না থামিয়ে fps কমানো হয়েছে */
  onFpsLowered: (cb: (change: { from: number; to: number }) => void) =>
    listen<{ from: number; to: number }>("recorder://fps-lowered", (e) => cb(e.payload)),
};

/** ক্র্যাশের পর পড়ে থাকা রেকর্ডিং ফিরিয়ে আনা */
export const recovery = {
  list: () => invoke<Recoverable[]>("list_recoverable"),
  recover: (id: string) => invoke<RecordingResult>("recover_session", { id }),
  discard: (id: string) => invoke<void>("discard_session", { id }),
};

/** Rust অডিও engine */
export const audio = {
  devices: () => invoke<AudioDevices>("audio_devices"),
  start: (config: AudioConfig) => invoke<AudioStartReport>("audio_start", { config }),
  stop: () => invoke<void>("audio_stop"),
  setMix: (micVolume: number, systemVolume: number, noiseSuppression: boolean) =>
    invoke<void>("audio_set_mix", { micVolume, systemVolume, noiseSuppression }),

  onLevels: (cb: (l: Levels) => void) => listen<Levels>("audio://levels", (e) => cb(e.payload)),
  onDeviceError: (cb: (source: "mic" | "system") => void) =>
    listen<{ source: "mic" | "system" }>("audio://device-error", (e) => cb(e.payload.source)),
  onSinkLost: (cb: () => void) => listen("audio://sink-lost", () => cb()),
};

/** রেকর্ডের আগের চেক আর ৫ সেকেন্ডের টেস্ট (Rust: preflight.rs) */
export const checks = {
  preflight: (options: PreflightOptions) => invoke<PreflightReport>("preflight", { options }),
  fixMic: (micDeviceId: string | null) => invoke<void>("fix_mic", { micDeviceId }),
  prepareTestDir: () => invoke<string>("prepare_test_dir"),
  deleteTest: (path: string) => invoke<void>("delete_test_recording", { path }),
  analyze: (path: string) => invoke<RecordingAnalysis>("analyze_recording", { path }),
};

/** Google লগইন (Rust): ব্রাউজারে লগইন, token Windows Credential Manager-এ */
export const auth = {
  signIn: () => invoke<GoogleTokens>("auth_sign_in"),
  cancel: () => invoke<void>("auth_cancel"),
  /** সেভ করা লগইন থেকে নতুন token; null = আগে লগইন করা হয়নি */
  restore: () => invoke<GoogleTokens | null>("auth_restore"),
  signOut: () => invoke<void>("auth_sign_out"),
  computerName: () => invoke<string>("computer_name"),
};

export function toAppError(e: unknown): AppError {
  if (e && typeof e === "object" && "code" in e) {
    const { code, detail } = e as { code: unknown; detail?: unknown };
    return { code: String(code), detail: detail ? String(detail) : "" };
  }
  return { code: "internal", detail: e instanceof Error ? e.message : String(e) };
}
