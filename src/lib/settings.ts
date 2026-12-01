import { load, type Store } from "@tauri-apps/plugin-store";
import type { Account, MachineProfile, Quality } from "./types";
import type { BubblePosition, CameraShape, CameraSize } from "./camera";
import type { CameraBg, CustomBackground } from "./backgrounds";
import type { CaptureMode, Rect } from "./targets";

/**
 * অ্যাকাউন্টের সেটিংস: সব কম্পিউটারে একই থাকে, Firestore-এ সিঙ্ক হয়
 * (`users/{uid}/preferences/main`)।
 */
export interface Prefs {
  quality: Quality;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
  noiseSuppression: boolean;
  /** 0 - 2 (১ = ১০০%) */
  micVolume: number;
  systemVolume: number;
  /** শেষবার যে playback speed-এ সেভ করা হয়েছিল (১ = আসল গতি) */
  saveSpeed: number;
  /** কী রেকর্ড হবে: পুরো স্ক্রিন, একটা উইন্ডো, না স্ক্রিনের অংশ */
  captureMode: CaptureMode;
  /** স্ক্রিনের সাথে ক্যামেরা বাবল */
  cameraEnabled: boolean;
  cameraShape: CameraShape;
  cameraSize: CameraSize;
  /** আয়নার মতো উল্টো (নিজেকে স্বাভাবিক দেখায়) */
  cameraMirror: boolean;
  /** ক্যামেরার ব্যাকগ্রাউন্ড ইফেক্ট ("none" = কিছু নয়) */
  cameraBg: CameraBg;
  /** আলো নিজে থেকে ঠিক করা */
  cameraLight: boolean;
}

/**
 * এই কম্পিউটারের কনফিগ: প্রতিটা কম্পিউটারের আলাদা। এখানে লোকালটাই আসল;
 * ক্লাউডে (`users/{uid}/devices/{deviceId}`) শুধু একটা কপি যায়।
 */
export interface DeviceConfig {
  outputDir: string | null;
  machine: MachineProfile | null;
  /** বেছে নেওয়া মাইক; null = Windows-এর ডিফল্ট মাইক */
  micDeviceId: string | null;
  /** ID বদলে গেলে নাম দিয়ে খোঁজার জন্য */
  micDeviceName: string | null;
  /** বেছে নেওয়া ক্যামেরা; null = Windows-এর ডিফল্ট */
  cameraDeviceId: string | null;
  cameraDeviceName: string | null;
  /** বাবল শেষবার কোথায় ছিল (প্রতিটা কম্পিউটারের মনিটর আলাদা, তাই এখানে) */
  cameraPosition: BubblePosition | null;
  /** শেষবার বেছে নেওয়া স্ক্রিনের অংশ (physical px; মনিটর প্রতিটা কম্পিউটারে আলাদা, তাই এখানে) */
  captureArea: Rect | null;
}

export const DEFAULT_PREFS: Prefs = {
  quality: "medium",
  micEnabled: true,
  systemAudioEnabled: true,
  noiseSuppression: true,
  micVolume: 1,
  systemVolume: 1,
  saveSpeed: 1,
  captureMode: "screen",
  cameraEnabled: false,
  cameraShape: "circle",
  cameraSize: "m",
  cameraMirror: true,
  cameraBg: "none",
  cameraLight: false,
};

export const DEFAULT_DEVICE: DeviceConfig = {
  outputDir: null,
  machine: null,
  micDeviceId: null,
  micDeviceName: null,
  cameraDeviceId: null,
  cameraDeviceName: null,
  cameraPosition: null,
  captureArea: null,
};

export interface LocalSettings {
  prefs: Prefs;
  /** prefs শেষ কবে বদলানো হয়েছে (ms)। ০ = কখনো বদলানো হয়নি, তাই ক্লাউডেরটা জিতবে। */
  prefsUpdatedAt: number;
  device: DeviceConfig;
  /** ইনস্টলের সময় বানানো র‍্যান্ডম ID। প্রাইভেসির জন্য hardware fingerprint নয়। */
  deviceId: string;
  /** লগইন করা ব্যবহারকারী; null = লগইন করা নেই */
  account: Account | null;
  /** শেষবার যে লগইন করেছিল। অন্য কেউ লগইন করলে লোকাল prefs তার নয়, তাই ক্লাউডেরটা জিতবে। */
  lastUid: string | null;
}

let storePromise: Promise<Store> | null = null;
// autoSave: কিছু বদলানোর ৩০০ms পর নিজে থেকে ডিস্কে সেভ হয়
const getStore = () => (storePromise ??= load("settings.json", { autoSave: 300, defaults: {} }));

export async function loadSettings(): Promise<LocalSettings> {
  const store = await getStore();
  const prefs = { ...DEFAULT_PREFS, ...((await store.get<Partial<Prefs>>("prefs")) ?? {}) };
  const device = {
    ...DEFAULT_DEVICE,
    ...((await store.get<Partial<DeviceConfig>>("device")) ?? {}),
  };
  let deviceId = await store.get<string>("deviceId");
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    await store.set("deviceId", deviceId);
    await store.save(); // এটা হারালে ক্লাউডে একই কম্পিউটার দুবার দেখাবে
  }
  return {
    prefs,
    prefsUpdatedAt: (await store.get<number>("prefsUpdatedAt")) ?? 0,
    device,
    deviceId,
    account: (await store.get<Account>("account")) ?? null,
    lastUid: (await store.get<string>("lastUid")) ?? null,
  };
}

export async function savePrefs(prefs: Prefs, updatedAt: number) {
  const store = await getStore();
  await store.set("prefs", prefs);
  await store.set("prefsUpdatedAt", updatedAt);
}

export async function saveDevice(device: DeviceConfig) {
  await (await getStore()).set("device", device);
}

export async function saveAccount(account: Account | null) {
  const store = await getStore();
  await store.set("account", account);
  if (account) await store.set("lastUid", account.uid);
  await store.save();
}

/** ব্যবহারকারীর নিজের ব্যাকগ্রাউন্ড ছবি (লোকাল কপি; লগইন থাকলে ক্লাউডেও) */
export async function loadCustomBackgrounds(): Promise<CustomBackground[]> {
  return (await (await getStore()).get<CustomBackground[]>("backgrounds")) ?? [];
}

export async function saveCustomBackgrounds(list: CustomBackground[]) {
  const store = await getStore();
  await store.set("backgrounds", list);
  await store.save();
}
