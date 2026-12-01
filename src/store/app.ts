import { create } from "zustand";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { audio, auth, checks, recorder, recovery, toAppError } from "../lib/recorder";
import { buildTestReport, type TestFix, type TestReport } from "../lib/testReport";
import {
  buildReportCard,
  EMPTY_STATS,
  type CardFix,
  type RecordingStats,
  type ReportCard,
} from "../lib/reportCard";
import {
  DEFAULT_DEVICE,
  DEFAULT_PREFS,
  loadCustomBackgrounds,
  loadSettings,
  saveCustomBackgrounds,
  saveAccount,
  saveDevice,
  savePrefs,
  type DeviceConfig,
  type Prefs,
} from "../lib/settings";
import { firebaseDeleteUser, firebaseSignIn, firebaseSignOut } from "../lib/firebase";
import {
  deleteCloudData,
  pushBackground,
  pushDevice,
  removeBackground,
  syncBackgrounds,
  syncPrefs,
  upsertProfile,
} from "../lib/sync";
import {
  backgroundImageUrl,
  makeCustomBackground,
  MAX_CUSTOM_BACKGROUNDS,
  type CameraBg,
  type CustomBackground,
} from "../lib/backgrounds";
import { deleteMyFeedback, isBlocked, lastAdminText, unreadReplies, type FeedbackThread } from "../lib/feedback";
import { notify } from "../lib/notify";
import { checkForUpdate, installUpdate as runUpdateInstall, type UpdateInfo } from "../lib/updater";
import { targets, type CaptureMode, type Target, type WindowInfo } from "../lib/targets";
import { annotate } from "../lib/annotate";
import { createHotkeys, type HotkeyRole } from "../lib/hotkeys";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  BUBBLE_PX,
  camera,
  type CameraAction,
  type CameraConfig,
  type CameraStatus,
  type EffectState,
} from "../lib/camera";
import type {
  Account,
  ActiveStatus,
  AppError,
  Aspect,
  FitMode,
  AudioDevices,
  AudioStartReport,
  Levels,
  PreflightReport,
  Problem,
  Progress,
  Quality,
  Recoverable,
  RecordingResult,
  StopReason,
} from "../lib/types";
import { LOCALE, t } from "../locales";

export type Phase =
  | "loading"
  | "probing"
  | "ready"
  | "starting"
  // রেকর্ড শুরুর ঠিক আগে ৩-২-১ (ভিডিওতে আসে না; এর পরেই FFmpeg চালু হয়)
  | "countdown"
  | "recording"
  | "finalizing"
  // ক্র্যাশের পর পড়ে থাকা রেকর্ডিং জোড়া লাগানো হচ্ছে
  | "recovering"
  // সেভের আগের অপশন (playback speed), তারপর speed বদলানো চলছে
  | "review"
  | "exporting"
  | "done"
  // ৫ সেকেন্ডের টেস্ট
  | "testing"
  | "analyzing"
  | "testResult";

/** checking: লোকাল সেটিংস পড়া হচ্ছে · signedOut: লগইন স্ক্রিন · signingIn: ব্রাউজারে লগইন চলছে */
export type AuthPhase = "checking" | "signedOut" | "signingIn" | "signedIn";

/** ক্লাউড সিঙ্কের অবস্থা (অ্যাকাউন্ট মেনুতে দেখানো হয়) */
export type CloudStatus = "idle" | "syncing" | "synced" | "offline" | "error";

/** রেকর্ডিং চলার সময় অডিওতে সমস্যা হলে দেখানোর জন্য */
export interface AudioWarnings {
  micLost: boolean;
  systemLost: boolean;
  sinkLost: boolean;
}

const NO_WARNINGS: AudioWarnings = { micLost: false, systemLost: false, sinkLost: false };

type MixPatch = Partial<Pick<Prefs, "micVolume" | "systemVolume" | "noiseSuppression">>;

export interface AppState {
  phase: Phase;
  prefs: Prefs;
  prefsUpdatedAt: number;
  device: DeviceConfig;
  progress: Progress | null;
  /** রেকর্ডিং কখন শুরু হয়েছে (Date.now()) */
  recordingSince: number | null;
  recordingHasAudio: boolean;
  /** ৩-২-১ কাউন্টডাউনের এখনকার সংখ্যা (phase === "countdown" থাকলে) */
  countdown: number | null;
  /** pause করা থাকলে কখন থেকে (Date.now()); টাইমার তখন থেমে থাকে */
  pausedAt: number | null;
  /** pause/resume চলছে (দুবার চাপা আটকাতে) */
  pauseBusy: boolean;
  /** রেকর্ডিং নিজে থেকে থামলে তার কারণ (Review/Result স্ক্রিনে দেখানো হয়) */
  stopReason: StopReason | null;
  /** ক্র্যাশের পর পড়ে থাকা রেকর্ডিং (প্রথমটার জন্য ডায়ালগ দেখায়) */
  recoverable: Recoverable[];
  /** ক্যামেরা বাবলের অবস্থা (চালু হচ্ছে, চলছে, সমস্যা) আর পাওয়া ক্যামেরাগুলো */
  cameraStatus: CameraStatus;
  /** ব্যাকগ্রাউন্ড ইফেক্টের অবস্থা (বাবল জানায়): লোড হচ্ছে, চলছে, ধীর, চালু হয়নি */
  cameraEffect: EffectState;
  /** ব্যবহারকারীর নিজের ব্যাকগ্রাউন্ড ছবি */
  customBgs: CustomBackground[];
  /** "একটা উইন্ডো" মোডে বেছে নেওয়া উইন্ডো (HWND বদলায়, তাই শুধু এই সেশনে মনে থাকে) */
  captureWindow: WindowInfo | null;
  windowPickerOpen: boolean;
  /** রেকর্ডিংয়ের সময় স্ক্রিনে আঁকার পর্দা খোলা */
  annotating: boolean;
  /** রেকর্ডিংয়ের মাঝে ক্যামেরা বাবল লুকানো (শুধু এই রেকর্ডিংয়ের জন্য) */
  cameraHidden: boolean;
  /** যে হটকিগুলো অন্য অ্যাপ আগে থেকে ধরে রেখেছে (কাজ করবে না) */
  hotkeyFailed: HotkeyRole[];
  /** এই রেকর্ডিংয়ে চাপের কারণে fps কমানো হয়েছে (প্রথম আর এখনকার) */
  fpsLowered: { from: number; to: number } | null;
  /** রেকর্ডিং চলার সময় জমা হওয়া হিসাব (রিপোর্ট কার্ড এটা দিয়েই তৈরি হয়) */
  stats: RecordingStats;
  /** শেষ রেকর্ডিংয়ের রিপোর্ট কার্ড; ভিডিও ফাইল পড়া হয় না, তাই সাথে সাথেই তৈরি */
  reportCard: ReportCard | null;
  /** রিপোর্ট কার্ডের বিস্তারিত প্যানেল খোলা */
  reportOpen: boolean;
  /** লাইব্রেরি (আগের রেকর্ডিং) প্যানেল খোলা */
  libraryOpen: boolean;
  /** "সমস্যা খুঁজুন" প্যানেল খোলা */
  diagnoseOpen: boolean;
  /** "নতুন কী আছে" (রিলিজ নোট) প্যানেল খোলা */
  changelogOpen: boolean;
  /** এই রেকর্ডিং যে fps আর encoder দিয়ে শুরু হয়েছিল (রিপোর্ট কার্ডে দেখানো হয়) */
  recordingFps: number | null;
  recordingEncoder: string;
  /** Feedback প্যানেল খোলা */
  feedbackOpen: boolean;
  /** admin-এর কতগুলো উত্তর এখনো দেখা হয়নি (header-এ লাল বিন্দু) */
  feedbackUnread: number;
  /** নতুন ভার্সন পাওয়া গেলে (banner দেখায়); null = নেই */
  update: UpdateInfo | null;
  /** আপডেট নামানো/ইনস্টলের অবস্থা */
  updateState: "idle" | "downloading";
  /** আপডেট নামানো কতটা হলো (০-১; মোট সাইজ জানা না থাকলে null) */
  updateProgress: number | null;
  result: RecordingResult | null;
  /** সেভ করা ফাইলটা কোন playback speed-এ (Result স্ক্রিনে দেখানোর জন্য) */
  savedSpeed: number;
  /** সেভের সময় কোন আকৃতিতে (প্রতি রেকর্ডিংয়ে নতুন করে বাছা হয়, মনে রাখা হয় না) */
  saveAspect: Aspect;
  /** নতুন আকৃতিতে ছবি কীভাবে বসবে */
  saveFit: FitMode;
  /** speed বদলানো কতটা হলো (০-১) */
  exportFraction: number;
  error: AppError | null;

  audioDevices: AudioDevices | null;
  audioReport: AudioStartReport | null;
  levels: Levels;
  audioWarnings: AudioWarnings;

  authPhase: AuthPhase;
  account: Account | null;
  cloud: CloudStatus;
  cloudError: AppError | null;
  deletingAccount: boolean;

  /** রেকর্ডের আগের চেকে সমস্যা পেলে (ডায়ালগ খোলা থাকে) */
  preflight: PreflightReport | null;
  /** কোন "ঠিক করুন" বাটনের কাজ চলছে */
  fixing: string | null;
  /** টেস্ট কখন শেষ হবে (Date.now()) */
  testEndsAt: number | null;
  testReport: TestReport | null;

  init: () => Promise<void>;
  runProbe: () => Promise<void>;
  setQuality: (q: Quality) => void;
  chooseFolder: () => Promise<void>;
  start: () => Promise<void>;
  /** ৩-২-১ চলাকালীন বাতিল (Esc বা বাতিল বোতাম) */
  cancelCountdown: () => void;
  stop: () => Promise<void>;
  togglePause: () => Promise<void>;
  setCameraEnabled: (on: boolean) => void;
  setCameraDevice: (id: string | null) => void;
  /** বাবলের বোতাম: সাইজ, আকৃতি, mirror, বন্ধ */
  cameraAction: (action: CameraAction) => void;
  setCameraBg: (bg: CameraBg) => void;
  setCaptureMode: (mode: CaptureMode) => void;
  setWindowPickerOpen: (open: boolean) => void;
  chooseWindow: (w: WindowInfo) => void;
  /** স্ক্রিনের উপর অংশ বাছাইয়ের পর্দা খোলা */
  selectArea: () => Promise<void>;
  /** স্ক্রিনে আঁকা চালু/বন্ধ (শুধু রেকর্ডিংয়ের সময়) */
  toggleAnnotate: () => Promise<void>;
  /** রেকর্ডিংয়ের মাঝে বাবল লুকানো/দেখানো (উইন্ডো রেকর্ডিংয়ে নয়: সেখানে ক্যামেরা আলাদা রেকর্ড হয়) */
  toggleCameraHidden: () => void;
  setCameraLight: (on: boolean) => void;
  /** ছবি থেকে নিজের ব্যাকগ্রাউন্ড বানিয়ে সেটাই বেছে নেওয়া */
  addCustomBg: (file: File) => Promise<void>;
  removeCustomBg: (id: string) => void;
  setFeedbackOpen: (open: boolean) => void;
  /** রিপোর্ট কার্ডের বিস্তারিত দেখা/বন্ধ করা */
  setReportOpen: (open: boolean) => void;
  /** রিপোর্ট কার্ডের "ঠিক করুন" */
  fixReportItem: (fix: CardFix) => Promise<void>;
  setLibraryOpen: (open: boolean) => void;
  setDiagnoseOpen: (open: boolean) => void;
  setChangelogOpen: (open: boolean) => void;
  /** admin-এর নতুন উত্তর আছে কিনা দেখা */
  refreshFeedbackUnread: () => Promise<void>;
  /** নতুন ভার্সন আছে কিনা দেখা (পেছনে, চুপচাপ) */
  checkUpdate: () => Promise<void>;
  /** আপডেট নামিয়ে ইনস্টল করে অ্যাপ রিস্টার্ট */
  installUpdate: () => Promise<void>;
  /** এখন নয় — banner লুকানো (পরের চালুতে আবার দেখাবে) */
  dismissUpdate: () => void;
  checkRecovery: () => Promise<void>;
  recoverSession: (id: string) => Promise<void>;
  discardSession: (id: string) => Promise<void>;
  newRecording: () => void;
  setSaveSpeed: (speed: number) => void;
  setSaveAspect: (aspect: Aspect) => void;
  setSaveFit: (fit: FitMode) => void;
  /** বেছে নেওয়া speed-এ সেভ করা (1x হলে ফাইল যেমন আছে তেমনই থাকে) */
  saveRecording: () => Promise<void>;
  cancelExport: () => void;
  /** সেভ না করে রেকর্ডিং মুছে ফেলা (আগে জিজ্ঞেস করে) */
  discardRecording: () => Promise<void>;
  clearError: () => void;

  refreshDevices: () => Promise<void>;
  /** duringStart: Start চাপার পর ("starting") ব্যর্থ অডিও আরেকবার চালু করার জন্য */
  applyAudio: (duringStart?: boolean) => Promise<void>;
  setMicEnabled: (on: boolean) => void;
  setSystemAudioEnabled: (on: boolean) => void;
  setMicDevice: (id: string | null) => void;
  setMix: (patch: MixPatch) => void;

  signIn: () => Promise<void>;
  cancelSignIn: () => void;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  /** ক্লাউডের সাথে এখনই মেলানো (ইন্টারনেট ফিরে এলে বা "আবার চেষ্টা" চাপলে) */
  syncNow: () => Promise<void>;

  /** সতর্কবার্তা জেনেও রেকর্ড করা */
  startAnyway: () => Promise<void>;
  closePreflight: () => void;
  /** রেকর্ডের আগের চেকের "ঠিক করুন" */
  fixProblem: (problem: Problem) => Promise<void>;
  runTest: () => Promise<void>;
  fixTestItem: (fix: TestFix) => Promise<void>;
  closeTest: () => void;
  openTestVideo: () => Promise<void>;
}

let initStarted = false;
/** হটকি দিয়ে শুরু: কাউন্টডাউন ছাড়া (অ্যাপ তখন অন্য উইন্ডোর পেছনে থাকতে পারে, ৩-২-১ দেখা যেত না) */
let startedByHotkey = false;
// অডিও engine একসাথে দুবার চালু/বন্ধ না হওয়ার জন্য কাজগুলো একটার পর একটা চলে
let audioQueue: Promise<void> = Promise.resolve();

// ---- ক্লাউডের অবস্থা (UI-তে দেখানোর দরকার নেই, তাই store-এর বাইরে)
/** যে uid দিয়ে Firebase-এ এখন লগইন করা আছে; null = এখনো সংযোগ হয়নি (যেমন ইন্টারনেট নেই) */
let cloudUid: string | null = null;
let connecting: Promise<void> | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncRunning: Promise<void> | null = null;
/** রেকর্ডিং চলার সময় সিঙ্ক বাকি থাকলে রেকর্ডিং শেষে চালানো হয় */
let syncPending = false;
let lastSyncAt = 0;
let deviceId = "";
let computerName = "";

/** কিছু বদলানোর কত পরে ক্লাউডে যাবে */
const SYNC_DEBOUNCE_MS = 1000;
/** অ্যাপে ফিরে এলে অন্য কম্পিউটারের বদল আনার জন্য, তবে এর চেয়ে ঘন ঘন নয় */
const FOCUS_SYNC_MIN_MS = 30_000;
/** অনেকগুলো ডিভাইস-error একসাথে এলে একবারই অডিও নতুন করে চালু করা */
const DEVICE_REFRESH_DELAY_MS = 1000;
/** Start চাপার পর অডিও engine-এর জন্য সর্বোচ্চ এতক্ষণ অপেক্ষা; তারপর রেকর্ডিং শুরু হবেই */
const START_AUDIO_WAIT_MS = 3000;
/** চালু হওয়ার কতক্ষণ পর নতুন ভার্সন খোঁজা (শুরুর ব্যস্ততা মিটলে) */
const UPDATE_CHECK_DELAY_MS = 8000;
let deviceRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let cameraMoveTimer: ReturnType<typeof setTimeout> | null = null;
/** বাবলে শেষ পাঠানো সেটিং আর দেখানো অবস্থা (একই কাজ বারবার না করতে) */
let lastCameraConfig = "";
let cameraShown: string | null = null;

/** এই স্ক্রিনগুলোতে ক্যামেরা চালু থাকলে বাবল দেখায় */
// "finalizing": Stop চাপার পরও বাবল খোলা থাকে, যাতে আলাদা রেকর্ড হওয়া ক্যামেরার শেষ টুকরো পৌঁছাতে পারে
const CAMERA_PHASES: Phase[] = ["ready", "starting", "countdown", "recording", "finalizing", "testing", "analyzing", "testResult"];

/** রেকর্ড শুরুর আগে ৩-২-১ কাউন্টডাউন (সেকেন্ডপ্রতি একটা সংখ্যা) */
const COUNTDOWN_FROM = 3;
const COUNTDOWN_TICK_MS = 800;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const isBusy = (phase: Phase) =>
  phase === "starting" ||
  phase === "countdown" ||
  phase === "recording" ||
  phase === "finalizing" ||
  phase === "recovering" ||
  phase === "review" ||
  phase === "exporting" ||
  phase === "testing" ||
  phase === "analyzing";

/**
 * admin-এর উত্তর কত পরপর খোঁজা হবে (Firestore lite-এ live listener নেই)।
 * শুধু না-দেখা উত্তর খোঁজা হয়, কিছু না থাকলে খরচ ১টা read।
 */
const FEEDBACK_POLL_MS = 60_000;

/** কোন উত্তরের notification দেখানো হয়ে গেছে: থ্রেড id → সেই উত্তরের updatedAt */
const NOTIFIED_KEY = "recapture.notifiedReplies";
let feedbackChecking = false;

/** নতুন উত্তর এলে Windows notification, প্রতিটা উত্তরের জন্য একবারই */
async function notifyNewReplies(threads: FeedbackThread[], panelInFront: boolean) {
  let seen: Record<string, number> = {};
  try {
    seen = JSON.parse(localStorage.getItem(NOTIFIED_KEY) ?? "{}");
  } catch {
    // নষ্ট হলে নতুন করে শুরু
  }
  const next: Record<string, number> = {};
  for (const th of threads) {
    next[th.id] = th.updatedAt;
    // ব্যবহারকারী এখনই feedback প্যানেল দেখছে, আলাদা করে জানানোর দরকার নেই
    if (seen[th.id] === th.updatedAt || panelInFront) continue;
    const text = await lastAdminText(th.id).catch(() => null);
    const body = text ? (text.length > 140 ? `${text.slice(0, 139)}…` : text) : t.feedback.notifyBody;
    await notify(t.feedback.newReply, body);
  }
  // শুধু এখনো না-দেখা থ্রেডগুলো মনে রাখা হয়, তাই তালিকা বড় হয় না
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify(next));
}

/** টেস্টের দৈর্ঘ্য */
const TEST_MS = 5000;
/** টেস্ট চলার সময় শোনা সবচেয়ে জোরালো শব্দ */
let testPeaks = { mic: 0, system: 0 };
/**
 * রিপোর্ট কার্ডের হিসাব জমানো। pause বা fps বদলালে FFmpeg নতুন করে ফ্রেম গোনে
 * (সংখ্যা আবার ০ থেকে শুরু), তাই আগের রানগুলোর যোগফল আলাদা রাখা হয়।
 */
let runTotals = { frames: 0, dropped: 0 };
let lastRun = { frames: 0, dropped: 0 };
/** শুরুর কয়েক সেকেন্ড encoder গরম হয়, তখনকার ধীর গতি হিসাবে ধরা হয় না */
const SPEED_WARMUP_MS = 5000;

function resetStats() {
  runTotals = { frames: 0, dropped: 0 };
  lastRun = { frames: 0, dropped: 0 };
}

/** প্রতিটা -progress ইভেন্টে হালকা হিসাব (ফাইল পড়া নেই, তাই খরচ শূন্যের কাছাকাছি) */
function accumulate(stats: RecordingStats, p: Progress): RecordingStats {
  // নতুন FFmpeg run: আগেরটার যোগফল জমা করে নতুন করে গোনা
  if (p.frame < lastRun.frames) {
    runTotals = {
      frames: runTotals.frames + lastRun.frames,
      dropped: runTotals.dropped + lastRun.dropped,
    };
    lastRun = { frames: 0, dropped: 0 };
  }
  lastRun = { frames: p.frame, dropped: p.dropFrames };
  return {
    ...stats,
    frames: runTotals.frames + p.frame,
    dropped: runTotals.dropped + p.dropFrames,
    minSpeed:
      p.outTimeMs > SPEED_WARMUP_MS && p.speed > 0 ? Math.min(stats.minSpeed, p.speed) : stats.minSpeed,
  };
}

/** "তবুও রেকর্ড করুন" চাপা সতর্কবার্তা: এই সেশনে আর আটকাবে না */
const acknowledged = new Set<string>();
const problemKey = (p: Problem) => `${p.code}|${p.detail}`;

const AUDIO_KEYS = [
  "micEnabled",
  "systemAudioEnabled",
  "noiseSuppression",
  "micVolume",
  "systemVolume",
] as const;

export const useApp = create<AppState>((set, get) => {
  /** অ্যাকাউন্টের সেটিংস বদলানো: লোকালে সাথে সাথে, ক্লাউডে ১ সেকেন্ড পর */
  function updatePrefs(patch: Partial<Prefs>) {
    const prefs = { ...get().prefs, ...patch };
    const prefsUpdatedAt = Date.now();
    set({ prefs, prefsUpdatedAt });
    void savePrefs(prefs, prefsUpdatedAt);
    scheduleSync();
  }

  /** এই কম্পিউটারের কনফিগ বদলানো */
  async function updateDevice(patch: Partial<DeviceConfig>) {
    const device = { ...get().device, ...patch };
    set({ device });
    scheduleSync();
    await saveDevice(device);
  }

  function scheduleSync() {
    if (!get().account) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      void get().syncNow();
    }, SYNC_DEBOUNCE_MS);
  }

  /** রেকর্ডের আগের চেক। চেক নিজেই ব্যর্থ হলে null (তখন রেকর্ডিং আটকানো হয় না) */
  async function runPreflight(): Promise<PreflightReport | null> {
    const { prefs, device } = get();
    if (!device.outputDir) return null;
    const report = await checks
      .preflight({
        outputDir: device.outputDir,
        quality: prefs.quality,
        micEnabled: prefs.micEnabled,
        micDeviceId: device.micDeviceId,
      })
      .catch(() => null);
    const extra: Problem[] = [];
    // ক্যামেরা মোড চালু অথচ ক্যামেরা চলছে না: জানানো, তবে চাইলে ক্যামেরা ছাড়াই রেকর্ড করা যায়
    const cam = get().cameraStatus;
    if (prefs.cameraEnabled && cam.state === "error") {
      extra.push({ code: cam.error, level: "warning", fix: null, minutes: null, detail: cam.detail });
    }
    // মাইক বা কম্পিউটারের সাউন্ড চালু করা আছে অথচ চলছে না: আগে চুপচাপ অডিও ছাড়া রেকর্ড হতো
    const audioReport = get().audioReport;
    if (prefs.micEnabled && audioReport && !audioReport.mic.running) {
      extra.push({ code: "mic_not_running", level: "warning", fix: null, minutes: null, detail: audioReport.mic.error?.detail ?? "" });
    }
    if (prefs.systemAudioEnabled && audioReport && !audioReport.system.running) {
      extra.push({ code: "system_not_running", level: "warning", fix: null, minutes: null, detail: audioReport.system.error?.detail ?? "" });
    }
    if (extra.length === 0) return report;
    return { problems: [...(report?.problems ?? []), ...extra], minutesLeft: report?.minutesLeft ?? null };
  }

  /** চালু করা মাইক বা সিস্টেম সাউন্ড আসলে চলছে না (চালু হতে ব্যর্থ হয়েছিল) */
  function audioFailed() {
    const { prefs, audioReport } = get();
    if (!audioReport) return false;
    return (prefs.micEnabled && !audioReport.mic.running) || (prefs.systemAudioEnabled && !audioReport.system.running);
  }

  /** অডিও engine চালু হওয়া শেষ হোক, তবে কোনো কারণে আটকে থাকলে চিরকাল অপেক্ষা নয় */
  function waitForAudio() {
    return Promise.race([
      audioQueue,
      new Promise((resolve) => setTimeout(resolve, START_AUDIO_WAIT_MS)),
    ]);
  }

  /** রেকর্ডিং শেষে রিপোর্ট কার্ড (রেকর্ডিং চলার সময় জমানো হিসাব থেকেই, ফাইল পড়া ছাড়া) */
  function makeReportCard(result: RecordingResult): ReportCard {
    const { prefs, device, stats, audioReport, fpsLowered, audioWarnings, stopReason } = get();
    const area = prefs.captureMode === "area" ? device.captureArea : null;
    return buildReportCard({
      result,
      stats,
      prefs,
      audioReport,
      hasAudio: get().recordingHasAudio,
      fpsLowered,
      audioWarnings,
      stopReason,
      fps: get().recordingFps,
      encoderLabel: get().recordingEncoder || (device.machine?.encoderLabel ?? ""),
      resolution: area ? `${area.width}×${area.height}` : null,
    });
  }

  /** রেকর্ডিং শুরু (আসল রেকর্ডিং আর টেস্ট দুটোই এই পথে) */
  function launch(outputDir: string) {
    const { prefs, device, audioReport } = get();
    const audioRunning = !!audioReport && (audioReport.mic.running || audioReport.system.running);
    return recorder.start({
      quality: prefs.quality,
      encoder: device.machine!.encoder,
      capture: device.machine!.capture,
      outputDir,
      withAudio: audioRunning && (prefs.micEnabled || prefs.systemAudioEnabled),
      target: currentTarget()!,
      camera: windowCamera()
        ? { shape: prefs.cameraShape === "rounded" ? "rounded" : "circle", mirror: prefs.cameraMirror }
        : null,
    });
  }

  /** একটা উইন্ডো রেকর্ড হচ্ছে আর ক্যামেরা চলছে: ক্যামেরা আলাদা রেকর্ড হয়ে সেভের সময় ভিডিওতে বসে */
  function windowCamera() {
    const { prefs, cameraStatus } = get();
    return prefs.captureMode === "window" && prefs.cameraEnabled && cameraStatus.state === "live";
  }

  /** যা রেকর্ড হবে; উইন্ডো বা অংশ এখনো বাছা না হলে null */
  function currentTarget(): Target | null {
    const { prefs, device, captureWindow } = get();
    if (prefs.captureMode === "window") return captureWindow ? { kind: "window", hwnd: captureWindow.hwnd } : null;
    if (prefs.captureMode === "area") return device.captureArea ? { kind: "area", ...device.captureArea } : null;
    return { kind: "screen" };
  }

  /** উইন্ডো/অংশ বাছা না থাকলে আগে সেটা বেছে নিতে বলা; true = শুরু করা যাবে */
  async function ensureTarget(): Promise<boolean> {
    const { prefs, captureWindow } = get();
    if (prefs.captureMode === "window") {
      const alive = captureWindow && (await targets.windowInfo(captureWindow.hwnd).catch(() => null));
      if (!alive) {
        set({ captureWindow: null, windowPickerOpen: true });
        return false;
      }
    }
    if (!currentTarget()) {
      await get().selectArea();
      return false;
    }
    return true;
  }

  /** লগইনের পর রেকর্ডিং ইঞ্জিন, অডিও আর মেশিন টেস্ট চালু করা */
  async function boot() {
    try {
      // UI reload হলেও চলমান রেকর্ডিং হারাবে না
      const active = await recorder.status();
      if (active) {
        restoreRecording(active);
        return;
      }

      await get().refreshDevices();
      void get().applyAudio();

      const version = await recorder.probeVersion();
      const { machine } = get().device;
      if (!machine || machine.probeVersion !== version) {
        await get().runProbe();
      } else {
        set({ phase: "ready" });
      }
      void get().checkRecovery();
    } catch (e) {
      set({ error: toAppError(e), phase: "ready" });
    }
  }

  /** UI reload হলে চলমান (বা pause করা) রেকর্ডিংয়ের স্ক্রিনে ফেরা */
  function restoreRecording(active: ActiveStatus) {
    const now = Date.now();
    set({
      phase: "recording",
      recordingSince: now - active.elapsedMs,
      pausedAt: active.paused ? now : null,
      recordingHasAudio: active.hasAudio,
    });
  }

  /** নতুন লগইন হওয়া ব্যবহারকারীকে মনে রাখা */
  async function adoptAccount(account: Account) {
    // admin block করে থাকলে অ্যাপে ঢোকা যাবে না। ইন্টারনেট না থাকলে চেক বাদ (লোকালে চলবে)।
    const blocked = await isBlocked(account.uid).catch(() => false);
    if (blocked) throw { code: "account_blocked", detail: account.email };
    const { lastUid } = await loadSettings();
    cloudUid = account.uid;
    // অন্য কেউ আগে এই কম্পিউটারে লগইন করেছিল: লোকাল prefs তার, তাই ক্লাউডেরটা জিতবে
    if (lastUid && lastUid !== account.uid) {
      set({ prefsUpdatedAt: 0 });
      await savePrefs(get().prefs, 0);
    }
    set({ account });
    await saveAccount(account);
    void upsertProfile(account, LOCALE).catch(() => {});
  }

  /** সেভ করা লগইন দিয়ে পেছনে Firebase-এ সংযোগ (অ্যাপ খোলার সময় বা ইন্টারনেট ফিরে এলে) */
  function connectCloud(): Promise<void> {
    connecting ??= (async () => {
      set({ cloud: "syncing", cloudError: null });
      try {
        const tokens = await auth.restore();
        if (!tokens) {
          await endSession({ code: "session_expired", detail: "no saved token" });
          return;
        }
        const account = await firebaseSignIn(tokens);
        await adoptAccount(account);
        await get().syncNow();
        void get().refreshFeedbackUnread();
      } catch (e) {
        const err = toAppError(e);
        if (err.code === "session_expired" || err.code === "account_blocked") await endSession(err);
        else set({ cloud: err.code === "offline" ? "offline" : "error", cloudError: err });
      } finally {
        connecting = null;
      }
    })();
    return connecting;
  }

  /** লগইন শেষ (logout, token মেয়াদোত্তীর্ণ, অ্যাকাউন্ট মোছা)। রেকর্ডিং চললে সেটা চলতে থাকে। */
  async function endSession(reason: AppError | null) {
    cloudUid = null;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
    syncPending = false;
    await Promise.allSettled([auth.signOut(), firebaseSignOut(), saveAccount(null)]);
    set({
      authPhase: "signedOut",
      account: null,
      cloud: "idle",
      cloudError: null,
      error: reason,
    });
    if (!isBusy(get().phase)) {
      // লগইন স্ক্রিনে মাইক চালু রাখার কারণ নেই
      await audio.stop().catch(() => {});
      set({ phase: "loading", audioReport: null, levels: { mic: 0, system: 0 } });
    }
  }

  return {
    phase: "loading",
    prefs: DEFAULT_PREFS,
    prefsUpdatedAt: 0,
    device: DEFAULT_DEVICE,
    progress: null,
    recordingSince: null,
    recordingHasAudio: false,
    countdown: null,
    pausedAt: null,
    pauseBusy: false,
    stopReason: null,
    recoverable: [],
    cameraStatus: { state: "off" },
    cameraEffect: "off",
    customBgs: [],
    captureWindow: null,
    windowPickerOpen: false,
    annotating: false,
    cameraHidden: false,
    hotkeyFailed: [],
    fpsLowered: null,
    stats: EMPTY_STATS,
    reportCard: null,
    reportOpen: false,
    libraryOpen: false,
    diagnoseOpen: false,
    changelogOpen: false,
    recordingFps: null,
    recordingEncoder: "",
    feedbackOpen: false,
    feedbackUnread: 0,
    update: null,
    updateState: "idle",
    updateProgress: null,
    result: null,
    savedSpeed: 1,
    saveAspect: "original",
    saveFit: "fit",
    exportFraction: 0,
    error: null,
    audioDevices: null,
    audioReport: null,
    levels: { mic: 0, system: 0 },
    audioWarnings: NO_WARNINGS,
    authPhase: "checking",
    account: null,
    cloud: "idle",
    cloudError: null,
    deletingAccount: false,
    preflight: null,
    fixing: null,
    testEndsAt: null,
    testReport: null,

    async init() {
      if (initStarted) return; // React StrictMode দুবার চালায়
      initStarted = true;

      await recorder.onProgress((progress) => {
        set({ progress });
        // রিপোর্ট কার্ডের হিসাব রেকর্ডিং চলার সময়ই জমে, শেষে কিছু গুনতে হয় না
        if (get().phase === "recording") set({ stats: accumulate(get().stats, progress) });
      });
      await recorder.onExportProgress(({ fraction }) => set({ exportFraction: fraction }));
      // একাধিকবার কমলে শুরুর fps মনে রেখে শুধু এখনকারটা বদলানো (যেমন ৬০ → ২৪)
      await recorder.onFpsLowered(({ from, to }) =>
        set({ fpsLowered: { from: get().fpsLowered?.from ?? from, to } }),
      );
      // FFmpeg নিজে থেকে থেমে গেলে যতটুকু রেকর্ড হয়েছে সেভ করে ফেলা
      // FFmpeg থেমে বা আটকে গেলে, কিংবা ডিস্ক প্রায় ভরে গেলে: যতটুকু রেকর্ড হয়েছে সেভ করা
      await recorder.onUnexpectedStop((reason) => {
        if (get().phase !== "recording") return;
        set({ stopReason: reason });
        void get().stop();
      });
      await audio.onLevels((levels) => {
        set({ levels });
        if (get().phase === "testing") {
          testPeaks = {
            mic: Math.max(testPeaks.mic, levels.mic),
            system: Math.max(testPeaks.system, levels.system),
          };
        } else if (get().phase === "recording") {
          // রিপোর্ট কার্ডে: মাইক বা কম্পিউটারের সাউন্ড আসলেই শোনা গেছে কিনা
          const { peaks, ...rest } = get().stats;
          set({
            stats: {
              ...rest,
              peaks: {
                mic: Math.max(peaks.mic, levels.mic),
                system: Math.max(peaks.system, levels.system),
              },
            },
          });
        }
      });
      await audio.onDeviceError((source) => {
        if (get().phase === "recording") {
          const w = get().audioWarnings;
          set({ audioWarnings: { ...w, [source === "mic" ? "micLost" : "systemLost"]: true } });
        } else if (!deviceRefreshTimer) {
          // আগে প্রতিটা error-এ আলাদা রিস্টার্ট লাইনে জমত, আর লাইন কখনো শেষ হতো না
          deviceRefreshTimer = setTimeout(() => {
            deviceRefreshTimer = null;
            void get()
              .refreshDevices()
              .then(() => get().applyAudio());
          }, DEVICE_REFRESH_DELAY_MS);
        }
      });
      await audio.onSinkLost(() =>
        set({ audioWarnings: { ...get().audioWarnings, sinkLost: true } }),
      );
      window.addEventListener("focus", () => {
        // অ্যাপে ফিরে এলে নতুন লাগানো মাইক/হেডফোন খোঁজা
        if (get().phase === "ready") void get().refreshDevices();
        // আর অন্য কম্পিউটারে বদলানো সেটিংস আনা
        if (cloudUid && Date.now() - lastSyncAt > FOCUS_SYNC_MIN_MS) {
          void get().syncNow();
          void get().refreshFeedbackUnread();
        }
      });
      // চালুর কিছু পরে একবার নতুন ভার্সন খোঁজা (পেছনে, অ্যাপ চালু হওয়া আটকায় না)
      setTimeout(() => void get().checkUpdate(), UPDATE_CHECK_DELAY_MS);
      // ক্যামেরা বাবল: প্রস্তুত হলে সেটিং পাঠানো, অবস্থা আর বোতাম চাপা শোনা, সরালে জায়গা সেভ
      await camera.onHello(() => pushCameraConfig(true));
      await camera.onStatus((cameraStatus) => {
        set({ cameraStatus });
        // সেভ করা ক্যামেরা না পেয়ে ডিফল্টটা চলছে: নাম মনে রাখা, ID নয় (ফিরে এলে আবার সেটা)
        if (cameraStatus.state === "live" && !cameraStatus.fellBack) {
          const d = get().device;
          if (d.cameraDeviceId && d.cameraDeviceName !== cameraStatus.activeLabel) {
            void updateDevice({ cameraDeviceName: cameraStatus.activeLabel });
          }
        }
      });
      await camera.onAction((action) => get().cameraAction(action));
      await camera.onEffect((cameraEffect) => set({ cameraEffect }));
      await annotate.onClosed(() => set({ annotating: false }));
      await targets.onAreaSelected((captureArea) => {
        void updateDevice({ captureArea });
        if (get().prefs.captureMode !== "area") updatePrefs({ captureMode: "area" });
      });
      await camera.onMoved((cameraPosition) => {
        if (cameraMoveTimer) clearTimeout(cameraMoveTimer);
        cameraMoveTimer = setTimeout(() => void updateDevice({ cameraPosition }), 600);
      });

      // অ্যাপ খোলা থাকলে মাঝে মাঝে admin-এর নতুন উত্তর খোঁজা
      setInterval(() => void get().refreshFeedbackUnread(), FEEDBACK_POLL_MS);
      window.addEventListener("online", () => {
        if (!get().account) return;
        if (cloudUid) void get().syncNow();
        else void connectCloud();
      });

      try {
        const local = await loadSettings();
        deviceId = local.deviceId;
        computerName = await auth.computerName().catch(() => "");
        if (!local.device.outputDir) {
          local.device.outputDir = await recorder.defaultOutputDir();
          await saveDevice(local.device);
        }
        set({ prefs: local.prefs, prefsUpdatedAt: local.prefsUpdatedAt, device: local.device });
        set({ customBgs: await loadCustomBackgrounds().catch(() => []) });

        if (local.account) {
          // আগে লগইন করা: লোকাল থেকে সাথে সাথে চালু, ক্লাউড পেছনে (ইন্টারনেট না থাকলেও চলে)
          set({ account: local.account, authPhase: "signedIn" });
          void connectCloud();
          await boot();
        } else {
          set({ authPhase: "signedOut" });
          // লগইন না থাকলেও চলমান রেকর্ডিং দেখাতে হবে
          const active = await recorder.status();
          if (active) restoreRecording(active);
        }
      } catch (e) {
        set({ error: toAppError(e), phase: "ready" });
      }
    },

    async runProbe() {
      set({ phase: "probing", error: null });
      try {
        const machine = await recorder.probeMachine();
        await updateDevice({ machine });
        set({ phase: "ready" });
      } catch (e) {
        set({ error: toAppError(e), phase: "ready" });
      }
    },

    setQuality(quality) {
      updatePrefs({ quality });
    },

    async chooseFolder() {
      const dir = await open({
        directory: true,
        defaultPath: get().device.outputDir ?? undefined,
        title: t.home.chooseFolder,
      });
      if (typeof dir === "string") await updateDevice({ outputDir: dir });
    },

    async start() {
      const byHotkey = startedByHotkey;
      startedByHotkey = false;
      const { device, phase } = get();
      if (phase !== "ready" || !device.machine || !device.outputDir) return;
      if (!(await ensureTarget())) {
        if (byHotkey) void showMainWindow(); // উইন্ডো বেছে নেওয়ার তালিকা খুলেছে
        return;
      }
      // আগেই "starting": বাটনে "Starting…" দেখায়, আর দুবার চাপলে দ্বিতীয়টা এখানেই থামে
      set({
        phase: "starting",
        error: null,
        progress: null,
        result: null,
        audioWarnings: NO_WARNINGS,
        preflight: null,
        pausedAt: null,
        stopReason: null,
        fpsLowered: null,
        stats: EMPTY_STATS,
        reportCard: null,
        saveAspect: "original",
      });
      resetStats();

      // অডিও আগে চালু হতে ব্যর্থ হয়ে থাকলে (যেমন হেডফোন লাগানোর মুহূর্তে) রেকর্ডের আগে আরেকবার চেষ্টা
      if (audioFailed()) await get().applyAudio(true);

      // রেকর্ডের আগের চেক (১-২ সেকেন্ড)। আগে "তবুও রেকর্ড করুন" চাপা সতর্কবার্তায় আর আটকায় না।
      const report = await runPreflight();
      if (report?.problems.some((p) => p.level === "error" || !acknowledged.has(problemKey(p)))) {
        set({ phase: "ready", preflight: report });
        if (byHotkey) void showMainWindow(); // সতর্কবার্তাটা যেন চোখে পড়ে
        return;
      }

      // ৩-২-১: রেকর্ড শুরুর ঠিক আগে। FFmpeg এর পরেই চালু হয়, তাই কাউন্টডাউন ভিডিওতে আসে না।
      if (!byHotkey) {
        set({ phase: "countdown", countdown: COUNTDOWN_FROM });
        for (let n = COUNTDOWN_FROM; n >= 1; n--) {
          set({ countdown: n });
          await delay(COUNTDOWN_TICK_MS);
          // মাঝপথে বাতিল (Esc/stop): phase বদলে গেলে আর রেকর্ড শুরু করব না
          if (get().phase !== "countdown") {
            set({ countdown: null });
            return;
          }
        }
        set({ countdown: null });
      }

      try {
        await waitForAudio();
        const info = await launch(get().device.outputDir!);
        // FFmpeg চালু হয়েছে Start ফেরার ~১ সেকেন্ড আগে; টাইমার যেন ভিডিওর দৈর্ঘ্যের সাথে মেলে
        const active = await recorder.status().catch(() => null);
        set({
          phase: "recording",
          recordingSince: Date.now() - (active?.elapsedMs ?? 0),
          recordingHasAudio: info.hasAudio,
          recordingFps: info.fps,
          recordingEncoder: info.encoderLabel,
        });
      } catch (e) {
        const err = toAppError(e);
        // বেছে নেওয়া উইন্ডোটা মাঝে বন্ধ হয়ে গেছে: আবার বেছে নিতে দেওয়া
        if (err.code === "window_gone") set({ captureWindow: null, windowPickerOpen: true });
        set({ phase: "ready", error: err });
      }
    },

    cancelCountdown() {
      if (get().phase === "countdown") set({ phase: "ready", countdown: null });
    },

    async startAnyway() {
      const report = get().preflight;
      if (!report || report.problems.some((p) => p.level === "error")) return;
      report.problems.forEach((p) => acknowledged.add(problemKey(p)));
      set({ preflight: null });
      await get().start();
    },

    closePreflight() {
      set({ preflight: null });
    },

    async fixProblem(problem) {
      set({ fixing: problem.code });
      try {
        if (problem.fix === "choose_folder") await get().chooseFolder();
        if (problem.fix === "unmute_mic") await checks.fixMic(get().device.micDeviceId);
      } catch (e) {
        set({ error: toAppError(e) });
      }
      // আবার দেখা; সব ঠিক হলে রেকর্ডিং শুরু (ব্যবহারকারী তো Start-ই চেপেছিলেন)
      const report = await runPreflight();
      const blocking = report?.problems.filter(
        (p) => p.level === "error" || !acknowledged.has(problemKey(p)),
      );
      set({ fixing: null });
      if (!blocking?.length) {
        set({ preflight: null });
        await get().start();
      } else {
        set({ preflight: report });
      }
    },

    async runTest() {
      const { phase, device } = get();
      if (phase !== "ready" || !device.machine) return;
      if (!(await ensureTarget())) return;
      set({
        phase: "testing",
        error: null,
        progress: null,
        testReport: null,
        testEndsAt: null,
        audioWarnings: NO_WARNINGS,
      });
      try {
        const dir = await checks.prepareTestDir();
        await waitForAudio();
        const info = await launch(dir);
        testPeaks = { mic: 0, system: 0 };
        set({ testEndsAt: Date.now() + TEST_MS });
        await new Promise((resolve) => setTimeout(resolve, TEST_MS));

        set({ phase: "analyzing", testEndsAt: null });
        const result = await recorder.stop();
        const analysis = await checks.analyze(result.path).catch((e) => {
          void checks.deleteTest(result.path);
          throw e;
        });
        const { prefs, audioReport, progress } = get();
        const testReport = buildTestReport({
          path: result.path,
          analysis,
          progress,
          prefs,
          quality: prefs.quality,
          audioReport,
          peaks: testPeaks,
          recordedWithAudio: info.hasAudio,
        });
        set({ phase: "testResult", testReport });
      } catch (e) {
        // মাঝপথে থেমে গেলে রেকর্ডিং চালু থেকে যেতে পারে
        await recorder
          .stop()
          .then((r) => checks.deleteTest(r.path))
          .catch(() => {});
        set({ phase: "ready", error: toAppError(e), testEndsAt: null });
      }
    },

    async fixTestItem(fix) {
      set({ fixing: fix });
      try {
        if (fix === "unmute_mic") await checks.fixMic(get().device.micDeviceId);
        if (fix === "quality_low") get().setQuality("low");
        if (fix === "reprobe") {
          get().closeTest();
          await get().runProbe();
          return;
        }
        const report = get().testReport;
        if (report) set({ testReport: { ...report, fixed: [...report.fixed, fix] } });
      } catch (e) {
        set({ error: toAppError(e) });
      } finally {
        set({ fixing: null });
      }
    },

    closeTest() {
      const path = get().testReport?.path;
      if (path) void checks.deleteTest(path).catch(() => {});
      set({ phase: "ready", testReport: null, progress: null });
      void get().refreshDevices();
    },

    async openTestVideo() {
      const path = get().testReport?.path;
      if (path) await recorder.open(path).catch((e) => set({ error: toAppError(e) }));
    },

    async stop() {
      if (get().phase !== "recording") return;
      // ক্যামেরা আলাদা রেকর্ড হলে: phase বদলালে বাবল রেকর্ডিং থামায়, শেষ টুকরো আসা পর্যন্ত অপেক্ষা
      const flushed = cameraRecordingFlushed();
      set({ phase: "finalizing" });
      try {
        await flushed;
        const result = await recorder.stop();
        set({
          phase: "review",
          result,
          reportCard: makeReportCard(result),
          savedSpeed: 1,
          recordingSince: null,
          pausedAt: null,
        });
      } catch (e) {
        set({ phase: "ready", error: toAppError(e), recordingSince: null, pausedAt: null });
      }
    },

    setCameraEnabled(on) {
      if (isBusy(get().phase)) return;
      updatePrefs({ cameraEnabled: on });
      if (!on) set({ cameraStatus: { state: "off" }, cameraEffect: "off" });
    },

    setCameraDevice(id) {
      if (isBusy(get().phase)) return;
      const status = get().cameraStatus;
      const name =
        status.state === "live" ? (status.devices.find((d) => d.id === id)?.label ?? null) : null;
      void updateDevice({ cameraDeviceId: id, cameraDeviceName: id ? name : null });
    },

    cameraAction(action) {
      const p = get().prefs;
      if (action === "close") return get().setCameraEnabled(false);
      if (get().phase === "recording") return; // রেকর্ডিংয়ের মাঝে বাবল বদলালে ভিডিওতে লাফ দেখাবে
      if (action === "size") {
        const order = ["s", "m", "l"] as const;
        updatePrefs({ cameraSize: order[(order.indexOf(p.cameraSize) + 1) % order.length] });
      } else if (action === "shape") {
        updatePrefs({ cameraShape: p.cameraShape === "circle" ? "rounded" : "circle" });
      } else if (action === "mirror") {
        updatePrefs({ cameraMirror: !p.cameraMirror });
      }
    },

    setCaptureMode(mode) {
      if (isBusy(get().phase)) return;
      updatePrefs({ captureMode: mode });
      // প্রথমবার বেছে নিলে সাথে সাথে উইন্ডো/অংশ বাছাই
      if (mode === "window" && !get().captureWindow) set({ windowPickerOpen: true });
      if (mode === "area" && !get().device.captureArea) void get().selectArea();
    },

    setWindowPickerOpen(open) {
      set({ windowPickerOpen: open });
    },

    chooseWindow(w) {
      set({ captureWindow: w, windowPickerOpen: false, error: null });
      if (get().prefs.captureMode !== "window") updatePrefs({ captureMode: "window" });
    },

    async toggleAnnotate() {
      const { phase, annotating, prefs, device } = get();
      if (annotating) {
        await annotate.close().catch(() => {});
        set({ annotating: false });
        return;
      }
      // একটা উইন্ডো রেকর্ড হলে অন্য উইন্ডো (আঁকার পর্দা) ভিডিওতে আসে না
      if (phase !== "recording" || prefs.captureMode === "window") return;
      try {
        await annotate.open(prefs.captureMode === "area" ? device.captureArea : null);
        set({ annotating: true });
      } catch (e) {
        set({ error: toAppError(e) });
      }
    },

    toggleCameraHidden() {
      const { phase, prefs, cameraStatus, cameraHidden } = get();
      // উইন্ডো রেকর্ডিংয়ে বাবল লুকালেও ক্যামেরা আলাদা ফাইলে রেকর্ড হতে থাকত, তাই সেখানে নয়
      if (phase !== "recording" || prefs.captureMode === "window" || !prefs.cameraEnabled) return;
      if (cameraStatus.state === "off") return;
      set({ cameraHidden: !cameraHidden });
    },

    async selectArea() {
      if (isBusy(get().phase)) return;
      try {
        await targets.selectArea();
      } catch (e) {
        set({ error: toAppError(e) });
      }
    },

    setCameraBg(bg) {
      if (isBusy(get().phase)) return;
      updatePrefs({ cameraBg: bg });
    },

    setCameraLight(on) {
      if (isBusy(get().phase)) return;
      updatePrefs({ cameraLight: on });
    },

    async addCustomBg(file) {
      if (get().customBgs.length >= MAX_CUSTOM_BACKGROUNDS) {
        set({ error: { code: "background_limit", detail: "" } });
        return;
      }
      try {
        const bg = await makeCustomBackground(file);
        const list = [...get().customBgs, bg];
        set({ customBgs: list });
        await saveCustomBackgrounds(list);
        get().setCameraBg(bg.id);
        // ইন্টারনেট না থাকলে পরের সিঙ্কে উঠবে
        if (cloudUid) void pushBackground(cloudUid, bg).catch(() => {});
      } catch (e) {
        const code = e instanceof Error && e.message.startsWith("background_") ? e.message : "background_failed";
        set({ error: { code, detail: String(e) } });
      }
    },

    removeCustomBg(id) {
      const list = get().customBgs.filter((b) => b.id !== id);
      set({ customBgs: list });
      void saveCustomBackgrounds(list);
      if (get().prefs.cameraBg === id) get().setCameraBg("none");
      if (cloudUid) void removeBackground(cloudUid, id).catch(() => {});
    },

    setFeedbackOpen(open) {
      set({ feedbackOpen: open });
      if (!open) void get().refreshFeedbackUnread();
    },

    setReportOpen(open) {
      set({ reportOpen: open });
    },

    async fixReportItem(fix) {
      set({ fixing: fix });
      try {
        if (fix === "unmute_mic") await checks.fixMic(get().device.micDeviceId);
        if (fix === "quality_low") get().setQuality("low");
        if (fix === "reprobe") {
          // মেশিন টেস্ট নতুন করে: এর জন্য রিপোর্টের প্যানেল বন্ধ করে ready-তে ফেরা দরকার
          set({ reportOpen: false, fixing: null });
          if (get().phase === "done") get().newRecording();
          await get().runProbe();
          return;
        }
        const card = get().reportCard;
        if (card) set({ reportCard: { ...card, fixed: [...card.fixed, fix] } });
      } catch (e) {
        set({ error: toAppError(e) });
      } finally {
        set({ fixing: null });
      }
    },

    setLibraryOpen(open) {
      // রেকর্ডিং বা সেভ চলার সময় লাইব্রেরি নয় (তখন ফাইলটা এখনো তৈরি হচ্ছে)
      if (open && isBusy(get().phase) && get().phase !== "review") return;
      set({ libraryOpen: open });
    },

    setDiagnoseOpen(open) {
      set({ diagnoseOpen: open });
    },

    setChangelogOpen(open) {
      set({ changelogOpen: open });
    },

    async refreshFeedbackUnread() {
      const uid = cloudUid;
      // একসাথে দুটো খোঁজা চললে একই উত্তরের notification দুবার যেতে পারত
      if (!uid || feedbackChecking) return;
      feedbackChecking = true;
      try {
        const threads = await unreadReplies(uid);
        if (cloudUid !== uid) return; // মাঝে লগআউট হয়ে গেছে
        set({ feedbackUnread: threads.length });
        await notifyNewReplies(threads, get().feedbackOpen && document.hasFocus());
      } catch {
        // পরের বার আবার চেষ্টা হবে
      } finally {
        feedbackChecking = false;
      }
    },

    async checkUpdate() {
      // রেকর্ডিং চলার সময় আপডেট banner দেখানো ঠিক নয় (মনোযোগ সরে যায়)
      if (get().update || isBusy(get().phase)) return;
      const info = await checkForUpdate();
      if (info && !isBusy(get().phase)) set({ update: info });
    },

    async installUpdate() {
      if (!get().update || get().updateState === "downloading") return;
      set({ updateState: "downloading", updateProgress: null, error: null });
      try {
        await runUpdateInstall(({ total, downloaded }) => {
          set({ updateProgress: total ? downloaded / total : null });
        });
        // সফল হলে অ্যাপ রিস্টার্ট হয়, এখানে আর পৌঁছায় না
      } catch (e) {
        set({ updateState: "idle", updateProgress: null, error: toAppError(e) });
      }
    },

    dismissUpdate() {
      set({ update: null, updateState: "idle", updateProgress: null });
    },

    async togglePause() {
      const { phase, pausedAt, pauseBusy } = get();
      if (phase !== "recording" || pauseBusy) return;
      set({ pauseBusy: true });
      try {
        if (pausedAt === null) {
          // সাথে সাথে টাইমার থামানো, তারপর Rust-এর হিসাব দিয়ে ঠিক করা
          set({ pausedAt: Date.now() });
          const elapsed = await recorder.pause();
          const now = Date.now();
          const stats = get().stats;
          set({
            pausedAt: now,
            recordingSince: now - elapsed,
            progress: null,
            stats: { ...stats, pauses: stats.pauses + 1 },
          });
        } else {
          const elapsed = await recorder.resume();
          set({ pausedAt: null, recordingSince: Date.now() - elapsed });
        }
      } catch (e) {
        // আসল অবস্থা Rust থেকে আবার পড়া, যাতে UI আর রেকর্ডিং আলাদা কথা না বলে
        const active = await recorder.status().catch(() => null);
        if (active) restoreRecording(active);
        set({ error: toAppError(e) });
      } finally {
        set({ pauseBusy: false });
      }
    },

    async checkRecovery() {
      if (get().phase !== "ready") return;
      const recoverable = await recovery.list().catch(() => [] as Recoverable[]);
      set({ recoverable });
    },

    async recoverSession(id) {
      if (get().phase !== "ready") return;
      set({ phase: "recovering", error: null });
      try {
        const result = await recovery.recover(id);
        set({
          phase: "review",
          result,
          savedSpeed: 1,
          stopReason: "recovered",
          recoverable: get().recoverable.filter((r) => r.id !== id),
        });
      } catch (e) {
        set({ phase: "ready", error: toAppError(e) });
      }
    },

    async discardSession(id) {
      const sure = await ask(t.recovery.discardConfirm, {
        title: t.recovery.discardTitle,
        kind: "warning",
        okLabel: t.recovery.discardOk,
        cancelLabel: t.recovery.keep,
      });
      if (!sure) return;
      try {
        await recovery.discard(id);
        set({ recoverable: get().recoverable.filter((r) => r.id !== id) });
      } catch (e) {
        set({ error: toAppError(e) });
      }
    },

    newRecording() {
      // রেকর্ডিংয়ের মাঝে লগইন শেষ হয়ে গিয়ে থাকলে এখন লগইন স্ক্রিন
      set({
        phase: get().account ? "ready" : "loading",
        result: null,
        progress: null,
        reportCard: null,
        reportOpen: false,
        stats: EMPTY_STATS,
        saveAspect: "original",
      });
      if (get().account) void get().refreshDevices();
    },

    setSaveSpeed(speed) {
      updatePrefs({ saveSpeed: speed });
    },

    setSaveAspect(saveAspect) {
      set({ saveAspect });
    },

    setSaveFit(saveFit) {
      set({ saveFit });
    },

    async saveRecording() {
      const { phase, result, prefs, saveAspect, saveFit, device } = get();
      if (phase !== "review" || !result) return;
      const speed = prefs.saveSpeed;
      // কিছুই বদলানোর নেই: ফাইল যেমন আছে তেমনই থাকে, কোনো অপেক্ষা নেই
      if (speed === 1 && saveAspect === "original") {
        set({ phase: "done", savedSpeed: 1 });
        return;
      }
      set({ phase: "exporting", exportFraction: 0, error: null });
      try {
        const saved = await recorder.changeSpeed(result.path, speed, {
          aspect: saveAspect,
          fit: saveFit,
          // আকৃতি বদলালে আবার encode হয়, তাই এই কম্পিউটারের hardware encoder
          encoder: device.machine?.encoder,
          quality: prefs.quality,
        });
        set({
          phase: "done",
          savedSpeed: speed,
          result: { ...saved, segments: result.segments, unexpectedStop: result.unexpectedStop },
        });
      } catch (e) {
        // ব্যর্থ বা বাতিল হলে আসল (1x) ফাইল অক্ষত থাকে, তাই আবার বেছে নেওয়া যায়
        const error = toAppError(e);
        set({ phase: "review", error: error.code === "export_cancelled" ? null : error });
      }
    },

    cancelExport() {
      void recorder.cancelExport();
    },

    async discardRecording() {
      const result = get().result;
      if (get().phase !== "review" || !result) return;
      const sure = await ask(t.review.discardConfirm, {
        title: t.review.discardTitle,
        kind: "warning",
        okLabel: t.review.discardOk,
        cancelLabel: t.review.keep,
      });
      if (!sure) return;
      try {
        await recorder.discard(result.path);
        get().newRecording();
      } catch (e) {
        set({ error: toAppError(e) });
      }
    },

    clearError() {
      set({ error: null });
    },

    async refreshDevices() {
      const devices = await audio.devices();
      set({ audioDevices: devices });
      const { device, audioReport, prefs } = get();
      // আগে সেভ করা মাইক না পেয়ে ডিফল্ট চলছিল, এখন সেটা আবার পাওয়া গেলে ফিরে যাওয়া
      const savedMicBack =
        !!audioReport?.mic.fellBack &&
        !!device.micDeviceId &&
        devices.inputs.some((d) => d.id === device.micDeviceId || d.name === device.micDeviceName);
      // ডিফল্ট স্পিকার বদলেছে (যেমন হেডফোন লাগানো), তাই নতুনটা থেকে সাউন্ড ধরা
      const outputChanged =
        prefs.systemAudioEnabled &&
        !!audioReport?.system.running &&
        !!devices.output &&
        devices.output.id !== audioReport.system.deviceId;
      // আগে চালু হতে ব্যর্থ হয়েছিল (যেমন হেডফোন লাগানোর মুহূর্তে): এখন আবার চেষ্টা
      if (savedMicBack || outputChanged || audioFailed()) {
        await get().applyAudio();
      }
    },

    applyAudio(duringStart = false) {
      const run = async () => {
        // রেকর্ডিং চলার সময় ডিভাইস বদলানো যাবে না (Start-এর ঠিক আগের আবার চেষ্টা বাদে)
        const phase = get().phase;
        if (isBusy(phase) && !(duringStart && phase === "starting")) return;
        if (!get().account) return; // লগইন স্ক্রিনে মাইক চালু হবে না
        const { prefs } = get();
        let { device } = get();

        // সেভ করা ID না মিললে একই নামের ডিভাইস খোঁজা (driver আপডেটে ID বদলাতে পারে)
        const inputs = get().audioDevices?.inputs ?? [];
        if (device.micDeviceId && !inputs.some((d) => d.id === device.micDeviceId)) {
          const byName = inputs.find((d) => d.name === device.micDeviceName);
          if (byName) {
            await updateDevice({ micDeviceId: byName.id });
            device = get().device;
          }
        }

        if (!prefs.micEnabled && !prefs.systemAudioEnabled) {
          await audio.stop();
          set({ audioReport: null, levels: { mic: 0, system: 0 } });
          return;
        }
        try {
          const audioReport = await audio.start({
            micEnabled: prefs.micEnabled,
            micDeviceId: device.micDeviceId,
            systemEnabled: prefs.systemAudioEnabled,
            noiseSuppression: prefs.noiseSuppression,
            micVolume: prefs.micVolume,
            systemVolume: prefs.systemVolume,
          });
          set({ audioReport });
        } catch (e) {
          const err = toAppError(e);
          if (err.code !== "recording_active") set({ error: err });
        }
      };
      audioQueue = audioQueue.then(run, run);
      return audioQueue;
    },

    setMicEnabled(on) {
      updatePrefs({ micEnabled: on });
      void get().applyAudio();
    },

    setSystemAudioEnabled(on) {
      updatePrefs({ systemAudioEnabled: on });
      void get().applyAudio();
    },

    setMicDevice(id) {
      const name = get().audioDevices?.inputs.find((d) => d.id === id)?.name ?? null;
      void updateDevice({ micDeviceId: id, micDeviceName: id ? name : null });
      void get().applyAudio();
    },

    setMix(patch) {
      updatePrefs(patch);
      const { prefs } = get();
      // ভলিউম আর নয়েজ কমানো রেকর্ডিং চলার সময়ও সাথে সাথে বদলায়
      void audio.setMix(prefs.micVolume, prefs.systemVolume, prefs.noiseSuppression);
    },

    // ------------------------------------------------------------ লগইন ও সিঙ্ক

    async signIn() {
      if (get().authPhase === "signingIn") return;
      set({ authPhase: "signingIn", error: null });
      let gotTokens = false;
      try {
        const tokens = await auth.signIn();
        gotTokens = true;
        const account = await firebaseSignIn(tokens);
        await adoptAccount(account);
        set({ authPhase: "signedIn", cloud: "syncing", phase: "loading" });
        // নতুন কম্পিউটারে: মেশিন টেস্ট আর অডিওর আগেই অ্যাকাউন্টের সেটিংস নিয়ে আসা
        await get().syncNow();
        void get().refreshFeedbackUnread();
        await boot();
      } catch (e) {
        const err = toAppError(e);
        // Google লগইন হয়েছিল কিন্তু Firebase হয়নি: অর্ধেক লগইন রেখে দেওয়া যাবে না
        if (gotTokens) {
          cloudUid = null;
          await Promise.allSettled([auth.signOut(), firebaseSignOut()]);
        }
        set({ authPhase: "signedOut", error: err.code === "auth_cancelled" ? null : err });
      }
    },

    cancelSignIn() {
      void auth.cancel();
    },

    async signOut() {
      if (isBusy(get().phase)) return;
      // শেষ বদলটা ক্লাউডে পাঠিয়ে তারপর বের হওয়া
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
        await get().syncNow();
      }
      await endSession(null);
    },

    async deleteAccount() {
      if (isBusy(get().phase) || get().deletingAccount) return;
      const sure = await ask(t.account.deleteConfirm, {
        title: t.account.deleteTitle,
        kind: "warning",
        okLabel: t.account.deleteOk,
        cancelLabel: t.account.cancel,
      });
      if (!sure) return;

      set({ deletingAccount: true, error: null });
      let reauthed = false;
      try {
        if (!cloudUid) await connectCloud();
        const uid = cloudUid;
        if (!uid) throw get().cloudError ?? { code: "offline", detail: "cloud not connected" };
        // মোছার মাঝে আর কোনো সিঙ্ক যেন ডেটা আবার না বানায়
        cloudUid = null;
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = null;
        await syncRunning;

        await deleteMyFeedback(uid);
        await deleteCloudData(uid);
        try {
          await firebaseDeleteUser();
        } catch (e) {
          if (toAppError(e).code !== "requires_recent_login") throw e;
          // অনেক আগে লগইন করা: নিরাপত্তার জন্য Google আবার লগইন চায়
          const tokens = await auth.signIn();
          reauthed = true;
          await firebaseDeleteUser(tokens);
        }
        await endSession(null);
      } catch (e) {
        const err = toAppError(e);
        // আবার লগইনে অন্য অ্যাকাউন্ট বেছে নিলে তার token থেকে যায়; চুপচাপ অ্যাকাউন্ট বদলে যাওয়ার
        // চেয়ে পুরো logout ভালো
        if (reauthed) {
          await endSession(err);
          return;
        }
        if (get().account && !cloudUid) void connectCloud();
        if (err.code !== "auth_cancelled") set({ error: err });
      } finally {
        set({ deletingAccount: false });
      }
    },

    syncNow() {
      if (syncRunning) {
        // একটা চলছে; সেটা শেষ হলে আরেকবার, যাতে মাঝের বদলও যায়
        syncPending = true;
        return syncRunning;
      }
      const run = async () => {
        const uid = cloudUid;
        if (!uid || get().account?.uid !== uid) return;
        // রেকর্ডিং সবসময় আগে: নেটওয়ার্ক বা অডিও বদল রেকর্ডিং শেষে
        if (isBusy(get().phase)) {
          syncPending = true;
          return;
        }
        syncPending = false;
        set({ cloud: "syncing", cloudError: null });
        try {
          const local = { value: get().prefs, updatedAt: get().prefsUpdatedAt };
          const merged = await syncPrefs(uid, local);
          // সিঙ্ক চলার মাঝে ব্যবহারকারী কিছু বদলালে সেটাই নতুন; ক্লাউডেরটা বসানো যাবে না
          if (merged && get().prefsUpdatedAt === local.updatedAt && cloudUid === uid) {
            const before = get().prefs;
            set({ prefs: merged.value, prefsUpdatedAt: merged.updatedAt });
            await savePrefs(merged.value, merged.updatedAt);
            if (AUDIO_KEYS.some((k) => before[k] !== merged.value[k])) void get().applyAudio();
          } else if (merged) {
            syncPending = true;
          }
          if (cloudUid === uid) await pushDevice(uid, deviceId, computerName, get().device);
          if (cloudUid === uid) {
            const before = get().customBgs;
            const bgs = await syncBackgrounds(uid, before);
            // মাঝে ব্যবহারকারী যোগ/মুছে থাকলে পরের সিঙ্কে মিলবে
            if (cloudUid === uid && get().customBgs === before && bgs.length !== before.length) {
              set({ customBgs: bgs });
              await saveCustomBackgrounds(bgs);
            }
          }
          lastSyncAt = Date.now();
          set({ cloud: "synced" });
        } catch (e) {
          const err = toAppError(e);
          set({ cloud: err.code === "offline" ? "offline" : "error", cloudError: err });
        }
      };
      syncRunning = run().finally(() => {
        syncRunning = null;
        if (syncPending && !isBusy(get().phase)) void get().syncNow();
      });
      return syncRunning;
    },
  };
});

// রেকর্ডিং শেষ হলে বাকি থাকা সিঙ্ক চালানো
useApp.subscribe((state, prev) => {
  if (isBusy(prev.phase) && !isBusy(state.phase) && syncPending) void state.syncNow();
});

/** বাবল এখন ক্যামেরা আলাদা ফাইলে রেকর্ড করছে (শেষ পাঠানো সেটিং অনুযায়ী) */
let cameraRecordingOn = false;

/** ক্যামেরার আলাদা রেকর্ডিং থামলে শেষ টুকরো পৌঁছানো পর্যন্ত অপেক্ষা (সর্বোচ্চ ৫ সেকেন্ড) */
function cameraRecordingFlushed(): Promise<void> {
  if (!cameraRecordingOn) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const off = camera.onRecDone(() => finish());
    const finish = () => {
      if (done) return;
      done = true;
      void off.then((un) => un());
      resolve();
    };
    setTimeout(finish, 5000);
  });
}

/** বাবলে পাঠানোর সেটিং; একই হলে আবার পাঠানো হয় না (force = বাবল নতুন খুলেছে) */
function pushCameraConfig(force = false) {
  const { prefs, device, phase, customBgs, cameraStatus } = useApp.getState();
  const bgImage = backgroundImageUrl(prefs.cameraBg, customBgs);
  const config: CameraConfig = {
    deviceId: device.cameraDeviceId,
    shape: prefs.cameraShape,
    size: prefs.cameraSize,
    mirror: prefs.cameraMirror,
    recording: phase === "recording" || phase === "testing",
    bg: prefs.cameraBg,
    bgImage,
    light: prefs.cameraLight,
    record:
      phase === "recording" &&
      prefs.captureMode === "window" &&
      prefs.cameraEnabled &&
      cameraStatus.state === "live",
  };
  // ছবির data URL বড় (~২৭০ KB); প্রতিটা state বদলে পুরোটা তুলনা না করে শুধু দৈর্ঘ্য আর শেষের অংশ
  const key = JSON.stringify({ ...config, bgImage: bgImage && `${bgImage.length}:${bgImage.slice(-64)}` });
  if (!force && key === lastCameraConfig) return;
  lastCameraConfig = key;
  cameraRecordingOn = config.record;
  void camera.sendConfig(config).catch(() => {});
}

/**
 * ক্যামেরা বাবল দেখানো/লুকানো: লগইন করা, ক্যামেরা চালু, আর Home/রেকর্ডিং/টেস্ট স্ক্রিনে থাকলে দেখায়।
 * লুকালে উইন্ডো বন্ধ হয়, তাই ক্যামেরার আলোও নিভে যায়।
 */
function syncCameraWindow() {
  const s = useApp.getState();
  const show = s.authPhase === "signedIn" && s.prefs.cameraEnabled && CAMERA_PHASES.includes(s.phase);
  const key = show ? String(BUBBLE_PX[s.prefs.cameraSize]) : null;
  if (key === cameraShown) {
    if (show) pushCameraConfig();
    return;
  }
  cameraShown = key;
  if (show) {
    void camera
      .show(BUBBLE_PX[s.prefs.cameraSize], s.device.cameraPosition)
      .then(() => pushCameraConfig(true))
      .catch((e) => useApp.setState({ error: toAppError(e) }));
  } else {
    lastCameraConfig = "";
    void camera.hide().catch(() => {});
    if (s.cameraStatus.state !== "off") useApp.setState({ cameraStatus: { state: "off" }, cameraEffect: "off" });
  }
}

useApp.subscribe(syncCameraWindow);

/** রেকর্ডিংয়ের সময় বেছে নেওয়া অংশের চারপাশে ফ্রেম (ভিডিওতে আসে না) */
let frameShown: string | null = null;
function syncAreaFrame() {
  const s = useApp.getState();
  const area = s.device.captureArea;
  const show =
    (s.phase === "recording" || s.phase === "testing") && s.prefs.captureMode === "area" && !!area;
  const key = show ? JSON.stringify(area) : null;
  if (key === frameShown) return;
  frameShown = key;
  if (show) void targets.showFrame(area!).catch(() => {});
  else void targets.hideFrame().catch(() => {});
}
useApp.subscribe(syncAreaFrame);

/** অ্যাপ পেছনে বা minimize করা থাকলে সামনে আনা (হটকিতে শুরু করে সতর্কবার্তা এলে) */
async function showMainWindow() {
  const w = getCurrentWindow();
  await w.unminimize().catch(() => {});
  await w.show().catch(() => {});
  await w.setFocus().catch(() => {});
}

// ---------------------------------------------------------------- হটকি
function onHotkey(role: HotkeyRole) {
  const s = useApp.getState();
  switch (role) {
    case "start":
      if (s.phase === "ready") {
        startedByHotkey = true;
        void s.start();
      } else if (s.phase === "countdown") s.cancelCountdown();
      else if (s.phase === "recording") void s.stop();
      break;
    case "stop":
      if (s.phase === "countdown") s.cancelCountdown();
      else if (s.phase === "recording") void s.stop();
      break;
    case "pause":
      if (s.phase === "recording") void s.togglePause();
      break;
    case "draw":
      if (s.phase === "recording") void s.toggleAnnotate();
      break;
    case "camera":
      s.toggleCameraHidden();
      break;
  }
}

const hotkeys = createHotkeys(onHotkey, (failed) => {
  if (useApp.getState().hotkeyFailed.join() !== failed.join()) useApp.setState({ hotkeyFailed: failed });
});

/** এখন কোন হটকিগুলো চালু থাকবে: Ctrl+Shift-এরগুলো শুধু রেকর্ডিংয়ের সময় */
function syncHotkeys() {
  const s = useApp.getState();
  const roles: HotkeyRole[] = [];
  if (s.authPhase === "signedIn") {
    const recording = s.phase === "recording";
    if (s.phase === "ready" || s.phase === "countdown" || recording) roles.push("start");
    if (s.phase === "countdown" || recording) roles.push("stop");
    if (recording) {
      roles.push("pause");
      // উইন্ডো রেকর্ডিংয়ে আঁকা ভিডিওতে আসে না, আর ক্যামেরা আলাদা রেকর্ড হয়
      if (s.prefs.captureMode !== "window") {
        roles.push("draw");
        if (s.prefs.cameraEnabled) roles.push("camera");
      }
    }
  }
  hotkeys.set(roles);
}
useApp.subscribe(syncHotkeys);

/** রেকর্ডিংয়ের মাঝে বাবল লুকানো/দেখানো; রেকর্ডিং শেষ হলে আবার স্বাভাবিক */
let cameraHiddenApplied = false;
useApp.subscribe((s) => {
  if (s.cameraHidden && s.phase !== "recording") {
    useApp.setState({ cameraHidden: false });
    return;
  }
  if (s.cameraHidden === cameraHiddenApplied) return;
  cameraHiddenApplied = s.cameraHidden;
  void camera.setVisible(!s.cameraHidden).catch(() => {});
});

// রেকর্ডিং শেষ হলে আঁকাও শেষ (পরের রেকর্ডিংয়ে পুরনো আঁকা যেন না থাকে)
useApp.subscribe((state, prev) => {
  if (state.annotating && prev.phase === "recording" && state.phase !== "recording") {
    void annotate.close().catch(() => {});
    useApp.setState({ annotating: false });
  }
});
