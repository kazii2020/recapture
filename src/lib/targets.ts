// কী রেকর্ড হবে: পুরো স্ক্রিন, একটা অংশ, না একটা উইন্ডো (src-tauri/src/targets.rs)

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type CaptureMode = "screen" | "window" | "area";

/** স্ক্রিনের অংশ, physical pixel (virtual desktop) */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowInfo {
  hwnd: number;
  title: string;
  /** প্রোগ্রামের নাম, যেমন "chrome" */
  app: string;
  width: number;
  height: number;
  minimized: boolean;
}

/** Rust-এর `presets::Target` */
export type Target =
  | { kind: "screen" }
  | ({ kind: "area" } & Rect)
  | { kind: "window"; hwnd: number };

export const targets = {
  listWindows: () => invoke<WindowInfo[]>("list_windows"),
  windowInfo: (hwnd: number) => invoke<WindowInfo | null>("window_info", { hwnd }),
  /** মাউস যে মনিটরে, তার উপরে অংশ বাছাইয়ের পর্দা */
  selectArea: () => invoke<void>("area_select_open"),
  onAreaSelected: (cb: (r: Rect) => void) => listen<Rect>("area://selected", (e) => cb(e.payload)),
  showFrame: (area: Rect) => invoke<void>("area_frame_show", { area }),
  hideFrame: () => invoke<void>("area_frame_hide"),
};

/** অংশ বাছাইয়ের পর্দা থেকে (CSS px) */
export const picker = {
  done: (rect: Rect) => invoke<Rect>("area_select_done", { rect }),
  cancel: () => invoke<void>("area_select_cancel"),
};
