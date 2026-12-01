// স্ক্রিনে আঁকা: মূল উইন্ডো, আঁকার পর্দা (annotate) আর টুলবার (annotbar)-এর মধ্যে যোগাযোগ।
// টুলবার বেছে নেওয়া টুল/রঙ পাঠায়, পর্দা আঁকে আর undo করা যাবে কিনা জানায়।

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Rect } from "./targets";

export type Tool = "pointer" | "pen" | "highlighter" | "arrow" | "rect" | "text" | "eraser";
export type PenSize = "s" | "m" | "l";

export interface ToolState {
  tool: Tool;
  color: string;
  size: PenSize;
}

export type AnnotateAction = "undo" | "clear";

export interface History {
  canUndo: boolean;
  count: number;
}

/** লাল, হলুদ, সবুজ, নীল, সাদা: স্ক্রিনের প্রায় সব রঙের উপর চোখে পড়ে */
export const COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#ffffff"];

/** পেনের পুরুত্ব (CSS px); হাইলাইটার এর তিন গুণ */
export const SIZE_PX: Record<PenSize, number> = { s: 3, m: 6, l: 11 };

const E = {
  tool: "annotate://tool",
  action: "annotate://action",
  history: "annotate://history",
  hello: "annotate://hello",
  drawing: "annotate://drawing",
  closed: "annotate://closed",
};

/** মূল উইন্ডো থেকে */
export const annotate = {
  open: (area: Rect | null) => invoke<void>("annotate_open", { area }),
  close: () => invoke<void>("annotate_close"),
  onClosed: (cb: () => void) => listen(E.closed, () => cb()),
};

/** টুলবার আর পর্দা দুজনেরই */
export const channel = {
  setDrawing: (on: boolean) => invoke<void>("annotate_set_drawing", { on }),
  close: () => invoke<void>("annotate_close"),
  onDrawing: (cb: (on: boolean) => void) => listen<{ on: boolean }>(E.drawing, (e) => cb(e.payload.on)),

  // টুলবার → পর্দা
  sendTool: (s: ToolState) => emitTo("annotate", E.tool, s),
  sendAction: (a: AnnotateAction) => emitTo("annotate", E.action, a),
  onTool: (cb: (s: ToolState) => void) => listen<ToolState>(E.tool, (e) => cb(e.payload)),
  onAction: (cb: (a: AnnotateAction) => void) => listen<AnnotateAction>(E.action, (e) => cb(e.payload)),

  // পর্দা → টুলবার
  hello: () => emitTo("annotbar", E.hello),
  sendHistory: (h: History) => emitTo("annotbar", E.history, h),
  onHello: (cb: () => void) => listen(E.hello, () => cb()),
  onHistory: (cb: (h: History) => void) => listen<History>(E.history, (e) => cb(e.payload)),
};
