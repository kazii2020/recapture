// ক্যামেরা বাবল (আলাদা উইন্ডো, src/camera/) আর মূল উইন্ডোর মধ্যে যোগাযোগ।
// বাবল নিজে কিছু সেভ করে না: সব সেটিং মূল উইন্ডোর store-এ, বাবল শুধু দেখায় আর জানায়।

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { CameraBg } from "./backgrounds";
import type { EffectState } from "../camera/effects";

export type CameraShape = "circle" | "rounded";
export type CameraSize = "s" | "m" | "l";

/** বাবলের মাপ (logical px) */
export const BUBBLE_PX: Record<CameraSize, number> = { s: 160, m: 220, l: 300 };

export interface CameraConfig {
  deviceId: string | null;
  shape: CameraShape;
  size: CameraSize;
  mirror: boolean;
  /** রেকর্ডিং চলছে: বাবলের বোতামগুলো লুকানো থাকে, যাতে ভিডিওতে না আসে */
  recording: boolean;
  /** ব্যাকগ্রাউন্ড ইফেক্ট (lib/backgrounds.ts) */
  bg: CameraBg;
  /** ছবির ব্যাকগ্রাউন্ড হলে তার URL; ব্যবহারকারীর ছবি হলে data: URL */
  bgImage: string | null;
  /** আলো নিজে থেকে ঠিক করা */
  light: boolean;
  /** উইন্ডো রেকর্ডিং: ক্যামেরা আলাদা ফাইলে রেকর্ড করা (পেছনে ভিডিওতে বসে) */
  record: boolean;
}

/** ইফেক্টের অবস্থা: বাবল থেকে মূল উইন্ডোতে */
export type { EffectState } from "../camera/effects";

export interface CameraDevice {
  id: string;
  label: string;
}

export type CameraErrorCode = "camera_denied" | "camera_not_found" | "camera_busy" | "camera_lost" | "camera_failed";

export type CameraStatus =
  | { state: "off" }
  | { state: "starting" }
  | { state: "live"; devices: CameraDevice[]; activeId: string; activeLabel: string; fellBack: boolean }
  | { state: "error"; error: CameraErrorCode; detail: string };

export type CameraAction = "size" | "shape" | "mirror" | "close";

export interface BubblePosition {
  x: number;
  y: number;
}

const E = {
  config: "camera://config",
  hello: "camera://hello",
  status: "camera://status",
  action: "camera://action",
  moved: "camera://moved",
  effect: "camera://effect",
  recDone: "camera://rec-done",
};

/** মূল উইন্ডো থেকে */
export const camera = {
  show: (size: number, position: BubblePosition | null) => invoke<void>("camera_show", { size, position }),
  hide: () => invoke<void>("camera_hide"),
  /** রেকর্ডিংয়ের মাঝে লুকানো/দেখানো (উইন্ডো খোলা থাকে, ক্যামেরা চলতে থাকে) */
  setVisible: (visible: boolean) => invoke<void>("camera_set_visible", { visible }),
  sendConfig: (config: CameraConfig) => emitTo("camera", E.config, config),
  onHello: (cb: () => void) => listen(E.hello, () => cb()),
  onStatus: (cb: (s: CameraStatus) => void) => listen<CameraStatus>(E.status, (e) => cb(e.payload)),
  onAction: (cb: (a: CameraAction) => void) => listen<CameraAction>(E.action, (e) => cb(e.payload)),
  onMoved: (cb: (p: BubblePosition) => void) => listen<BubblePosition>(E.moved, (e) => cb(e.payload)),
  onEffect: (cb: (s: EffectState) => void) => listen<EffectState>(E.effect, (e) => cb(e.payload)),
  /** বাবল ক্যামেরা রেকর্ডিংয়ের শেষ টুকরোও পাঠিয়ে দিয়েছে */
  onRecDone: (cb: () => void) => listen(E.recDone, () => cb()),
};

/** বাবল উইন্ডো থেকে */
export const bubble = {
  hello: () => emitTo("main", E.hello),
  status: (s: CameraStatus) => emitTo("main", E.status, s),
  action: (a: CameraAction) => emitTo("main", E.action, a),
  effect: (s: EffectState) => emitTo("main", E.effect, s),
  recDone: () => emitTo("main", E.recDone),
  /** ক্যামেরা রেকর্ডিংয়ের একটা টুকরো Rust-এ (raw bytes, তাই JSON-এর চেয়ে অনেক দ্রুত) */
  sendChunk: (bytes: Uint8Array, startedMs: number) =>
    invoke<void>("camera_chunk", bytes, { headers: { "x-camera-start": String(startedMs) } }),
  onConfig: (cb: (c: CameraConfig) => void) => listen<CameraConfig>(E.config, (e) => cb(e.payload)),
};
