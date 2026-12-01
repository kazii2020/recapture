// রেকর্ডিং রিপোর্ট কার্ড (রোডম্যাপ ধাপ ১০): রেকর্ডিং শেষে এক নজরে কী ঠিক ছিল, কী হয়নি।
//
// পারফরম্যান্সের নিয়ম: এখানে ভিডিও ফাইল একবারও পড়া হয় না। সব তথ্য রেকর্ডিং চলার সময়ই
// জমা হয়েছে (FFmpeg-এর -progress, অডিও লেভেল, হটকি/pause), তাই ৩ ঘণ্টার রেকর্ডিংয়েও
// রিপোর্ট সাথে সাথে তৈরি হয় — অপেক্ষা শূন্য।

import type { Prefs } from "./settings";
import type { AudioStartReport, RecordingResult, StopReason } from "./types";

export type CardStatus = "ok" | "warn" | "error" | "off";
/** রিপোর্ট কার্ডের "ঠিক করুন" বাটন কী করবে */
export type CardFix = "quality_low" | "unmute_mic" | "reprobe";

export interface CardItem {
  /** locales-এর t.report.items-এর key */
  id:
    | "smooth"
    | "dropped"
    | "slow"
    | "fps_lowered"
    | "mic_ok"
    | "mic_silent"
    | "mic_failed"
    | "mic_off"
    | "system_ok"
    | "system_quiet"
    | "system_failed"
    | "system_off"
    | "audio_lost"
    | "audio_none"
    | "stopped_early"
    | "paused";
  status: CardStatus;
  /** বার্তায় বসানোর সংখ্যা (যেমন কত শতাংশ ফ্রেম বাদ পড়েছে) */
  values?: (string | number)[];
  fix?: CardFix;
}

/** সব মিলিয়ে রেকর্ডিংটা কেমন হলো */
export type Grade = "good" | "fair" | "bad";

export interface ReportCard {
  grade: Grade;
  items: CardItem[];
  /** উপরে এক লাইনে দেখানোর তথ্য */
  facts: { encoder: string; size: string; fps: number | null; resolution: string | null };
  /** "ঠিক করুন" চাপা হয়ে গেছে এমন সমাধান */
  fixed: CardFix[];
}

/** রেকর্ডিং চলার সময় জমানো হিসাব (store রাখে, প্রতি -progress ইভেন্টে হালকা আপডেট) */
export interface RecordingStats {
  /** শেষ পর্যন্ত কত ফ্রেম লেখা হয়েছে */
  frames: number;
  /** কতগুলো ফ্রেম বাদ পড়েছে */
  dropped: number;
  /** সবচেয়ে ধীর গতি (1.0 = real-time) */
  minSpeed: number;
  /** রেকর্ডিংয়ের সময় শোনা সবচেয়ে জোরালো শব্দ (0-1) */
  peaks: { mic: number; system: number };
  /** কতবার pause করা হয়েছে */
  pauses: number;
}

export const EMPTY_STATS: RecordingStats = {
  frames: 0,
  dropped: 0,
  minSpeed: 1,
  peaks: { mic: 0, system: 0 },
  pauses: 0,
};

/** এর বেশি ফ্রেম বাদ পড়লে ভিডিও আটকে আটকে চলে */
const DROP_WARN = 0.02;
/** এর নিচে গতি নামলে encoder পেরে উঠছিল না */
const SLOW_WARN = 0.9;
/**
 * FFmpeg-এর `speed` পুরো এনকোডের গড়, শুরুতে encoder গরম হওয়ার সময়টা টেনে নিচে রাখে।
 * ছোট রেকর্ডিংয়ে সেই গড় কখনো ঠিকমতো ওঠেই না, তাই এর চেয়ে ছোট হলে "ধীর" বলা হয় না।
 */
const SLOW_MIN_DURATION_MS = 15_000;
/** এর নিচে হলে প্রায় নীরব (৫ সেকেন্ডের টেস্টের মতোই মাপ) */
const SILENT_DB = -50;

export const toDb = (peak: number) => 20 * Math.log10(Math.max(peak, 1e-6));

export function buildReportCard(input: {
  result: RecordingResult;
  stats: RecordingStats;
  prefs: Prefs;
  audioReport: AudioStartReport | null;
  /** রেকর্ডিংয়ে আসলে অডিও ছিল কিনা (FFmpeg-এ অডিও যোগ হয়েছিল কিনা) */
  hasAudio: boolean;
  /** চাপের কারণে fps কমানো হয়েছিল */
  fpsLowered: { from: number; to: number } | null;
  /** রেকর্ডিং চলার সময় অডিও ডিভাইস হারানো */
  audioWarnings: { micLost: boolean; systemLost: boolean; sinkLost: boolean };
  stopReason: StopReason | null;
  /** এই রেকর্ডিং যে fps-এ শুরু হয়েছিল */
  fps: number | null;
  encoderLabel: string;
  resolution: string | null;
}): ReportCard {
  const { result, stats, prefs, audioReport, fpsLowered, audioWarnings } = input;
  const items: CardItem[] = [];

  // ১. মসৃণতা: ফ্রেম বাদ পড়া আর real-time-এর সাথে তুলনা
  const total = stats.frames + stats.dropped;
  const dropRatio = total > 0 ? stats.dropped / total : 0;
  if (dropRatio > DROP_WARN) {
    items.push({
      id: "dropped",
      status: "warn",
      values: [Math.round(dropRatio * 100)],
      fix: prefs.quality !== "low" ? "quality_low" : undefined,
    });
  } else if (stats.minSpeed < SLOW_WARN && !fpsLowered && result.durationMs > SLOW_MIN_DURATION_MS) {
    items.push({
      id: "slow",
      status: "warn",
      values: [stats.minSpeed.toFixed(2)],
      fix: prefs.quality !== "low" ? "quality_low" : undefined,
    });
  } else if (total > 0) {
    items.push({ id: "smooth", status: "ok" });
  }

  // ২. চাপ পড়ায় নিজে থেকে fps কমানো (ভিডিও বাঁচাতেই, তাই সমস্যা নয় — শুধু জানানো)
  if (fpsLowered) {
    items.push({ id: "fps_lowered", status: "warn", values: [fpsLowered.from, fpsLowered.to] });
  }

  // ৩. অডিও: চালু ছিল কিনা, চলেছে কিনা, শব্দ এসেছে কিনা
  if (!prefs.micEnabled) {
    items.push({ id: "mic_off", status: "off" });
  } else if (!input.hasAudio || !audioReport?.mic.running) {
    items.push({ id: "mic_failed", status: "error" });
  } else if (toDb(stats.peaks.mic) < SILENT_DB) {
    items.push({ id: "mic_silent", status: "warn", fix: "unmute_mic" });
  } else {
    items.push({ id: "mic_ok", status: "ok" });
  }

  if (!prefs.systemAudioEnabled) {
    items.push({ id: "system_off", status: "off" });
  } else if (!input.hasAudio || !audioReport?.system.running) {
    items.push({ id: "system_failed", status: "error" });
  } else if (toDb(stats.peaks.system) < SILENT_DB) {
    // কিছু না বাজালে চুপ থাকাই স্বাভাবিক, তাই শুধু জানানো
    items.push({ id: "system_quiet", status: "off" });
  } else {
    items.push({ id: "system_ok", status: "ok" });
  }

  // ৪. রেকর্ডিংয়ের মাঝে অডিও হারানো (হেডফোন খুলে ফেলা, ডিভাইস বদলানো)
  if (audioWarnings.micLost || audioWarnings.systemLost || audioWarnings.sinkLost) {
    items.push({ id: "audio_lost", status: "warn" });
  }
  // শব্দ চালু ছিল কিন্তু ভিডিওতে অডিও ট্র্যাকই নেই
  if ((prefs.micEnabled || prefs.systemAudioEnabled) && !input.hasAudio) {
    items.push({ id: "audio_none", status: "error" });
  }

  // ৫. নিজে থেকে থেমে যাওয়া বা pause
  if (input.stopReason || result.unexpectedStop) {
    items.push({ id: "stopped_early", status: "warn" });
  }
  if (stats.pauses > 0) {
    items.push({ id: "paused", status: "off", values: [stats.pauses] });
  }

  const mbPerMinute = result.durationMs > 0 ? result.sizeBytes / 1048576 / (result.durationMs / 60000) : 0;
  return {
    grade: grade(items),
    items,
    facts: {
      encoder: input.encoderLabel,
      size: `${mbPerMinute.toFixed(1)} MB`,
      fps: fpsLowered?.to ?? input.fps,
      resolution: input.resolution,
    },
    fixed: [],
  };
}

function grade(items: CardItem[]): Grade {
  if (items.some((i) => i.status === "error")) return "bad";
  if (items.some((i) => i.status === "warn")) return "fair";
  return "good";
}
