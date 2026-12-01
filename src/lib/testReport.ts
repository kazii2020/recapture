// ৫ সেকেন্ডের টেস্ট রেকর্ডিংয়ের ফল বিচার করা। শুধু হিসাব, কোনো UI বা IPC নেই।

import type { Prefs } from "./settings";
import type { AudioStartReport, Progress, Quality, RecordingAnalysis } from "./types";

export type TestStatus = "ok" | "warn" | "error" | "off";
export type TestFix = "unmute_mic" | "reprobe" | "quality_low";

export interface TestItem {
  /** locales-এর t.test.items-এর key */
  id:
    | "screen_ok"
    | "screen_black"
    | "smooth"
    | "laggy"
    | "mic_ok"
    | "mic_silent"
    | "mic_failed"
    | "mic_off"
    | "system_ok"
    | "system_quiet"
    | "system_failed"
    | "system_off"
    | "audio_missing";
  status: TestStatus;
  fix?: TestFix;
}

export interface TestReport {
  path: string;
  items: TestItem[];
  /** "ঠিক করুন" চাপা হয়ে গেছে এমন সমাধান (বাটনের জায়গায় "ঠিক হয়েছে" দেখায়) */
  fixed: TestFix[];
  /** সব ঠিক থাকলে true (warn থাকলেও রেকর্ড করা যায়, error থাকলে নয়) */
  ok: boolean;
}

/** এর চেয়ে নিচে হলে প্রায় নীরব ধরা হয় (-50 dB ≈ খুব হালকা ফিসফিস) */
const SILENT_DB = -50;
/** রেকর্ড হওয়া ফাইলে এর চেয়ে নিচে মানে ফাইলে কোনো শব্দই নেই */
const FILE_SILENT_DB = -60;

export const toDb = (peak: number) => 20 * Math.log10(Math.max(peak, 1e-6));

export function buildTestReport(input: {
  path: string;
  analysis: RecordingAnalysis;
  progress: Progress | null;
  prefs: Prefs;
  quality: Quality;
  audioReport: AudioStartReport | null;
  /** টেস্টের সময় শোনা সবচেয়ে জোরালো শব্দ (0-1) */
  peaks: { mic: number; system: number };
  recordedWithAudio: boolean;
}): TestReport {
  const { analysis, progress, prefs, audioReport, peaks } = input;
  const items: TestItem[] = [];

  // ১. স্ক্রিন: প্রায় পুরোটা কালো হলে DRM বা capture-এর সমস্যা
  const duration = Math.max(analysis.durationSecs, 0.1);
  if (analysis.blackSecs / duration > 0.9) {
    items.push({ id: "screen_black", status: "error", fix: "reprobe" });
  } else {
    items.push({ id: "screen_ok", status: "ok" });
  }

  // ২. মসৃণতা: ফ্রেম বাদ পড়া বা real-time-এর চেয়ে ধীর
  if (progress) {
    const total = progress.frame + progress.dropFrames;
    const dropRatio = total > 0 ? progress.dropFrames / total : 0;
    if (dropRatio > 0.05 || progress.speed < 0.9) {
      items.push({
        id: "laggy",
        status: "warn",
        fix: input.quality !== "low" ? "quality_low" : undefined,
      });
    } else {
      items.push({ id: "smooth", status: "ok" });
    }
  }

  // ৩. মাইক
  if (!prefs.micEnabled) {
    items.push({ id: "mic_off", status: "off" });
  } else if (!audioReport?.mic.running) {
    items.push({ id: "mic_failed", status: "error" });
  } else if (toDb(peaks.mic) < SILENT_DB) {
    items.push({ id: "mic_silent", status: "warn", fix: "unmute_mic" });
  } else {
    items.push({ id: "mic_ok", status: "ok" });
  }

  // ৪. কম্পিউটারের সাউন্ড: কিছু না বাজালে চুপ থাকাই স্বাভাবিক, তাই শুধু জানানো
  if (!prefs.systemAudioEnabled) {
    items.push({ id: "system_off", status: "off" });
  } else if (!audioReport?.system.running) {
    items.push({ id: "system_failed", status: "error" });
  } else if (toDb(peaks.system) < SILENT_DB) {
    items.push({ id: "system_quiet", status: "off" });
  } else {
    items.push({ id: "system_ok", status: "ok" });
  }

  // ৫. শব্দ শোনা গেছে কিন্তু ফাইলে আসেনি: রেকর্ডিংয়ের পথে কোথাও সমস্যা
  const heard = Math.max(toDb(peaks.mic), toDb(peaks.system)) > -40;
  const fileSilent =
    !analysis.hasAudioStream ||
    analysis.maxVolumeDb === null ||
    analysis.maxVolumeDb <= FILE_SILENT_DB;
  if (input.recordedWithAudio && heard && fileSilent) {
    items.push({ id: "audio_missing", status: "error" });
  }

  return { path: input.path, items, fixed: [], ok: !items.some((i) => i.status === "error") };
}
