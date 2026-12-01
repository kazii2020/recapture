// লাইব্রেরি (ধাপ ১০): আগের রেকর্ডিংগুলোর তালিকা, থাম্বনেইল, প্রিভিউ, নাম বদলানো, মুছে ফেলা।
// Rust দিক: src-tauri/src/library.rs

import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface RecordingFile {
  path: string;
  /** extension ছাড়া নাম */
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedMs: number;
}

export interface RecordingInfo {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  /** ছোট ছবি (data URL) */
  thumb: string | null;
}

export const library = {
  list: (dir: string) => invoke<RecordingFile[]>("list_recordings", { dir }),
  /** দৈর্ঘ্য + থাম্বনেইল; দ্বিতীয়বার ডিস্কের cache থেকেই আসে */
  info: (path: string) => invoke<RecordingInfo>("recording_info", { path }),
  rename: (path: string, name: string) => invoke<string>("rename_recording", { path, name }),
  /** Recycle Bin-এ পাঠানো (ফিরিয়ে আনা যায়) */
  delete: (path: string) => invoke<void>("delete_recording", { path }),

  /** অ্যাপের ভেতরে চালানোর জন্য ঠিকানা; আগে এই ফাইলটার অনুমতি নেওয়া হয় */
  async previewUrl(path: string): Promise<string> {
    await invoke<void>("allow_preview", { path });
    return convertFileSrc(path);
  },
};

/**
 * থাম্বনেইল আর দৈর্ঘ্য একটার পর একটা আনা হয়, একসাথে নয় — তাতে FFmpeg অনেকগুলো
 * চালু হয়ে কম্পিউটার ধীর হতো। এই সেশনে একবার আনা তথ্য আর আনা হয় না।
 */
export function createInfoLoader(onInfo: (path: string, info: RecordingInfo) => void) {
  const cache = new Map<string, RecordingInfo>();
  const queue: string[] = [];
  let running = false;
  let cancelled = false;

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length && !cancelled) {
      const path = queue.shift()!;
      if (cache.has(path)) continue;
      try {
        const info = await library.info(path);
        cache.set(path, info);
        if (!cancelled) onInfo(path, info);
      } catch {
        // ফাইলটা মুছে গেছে বা নষ্ট: থাম্বনেইল ছাড়াই তালিকায় থাকবে
        cache.set(path, { durationMs: null, width: null, height: null, thumb: null });
      }
    }
    running = false;
  }

  return {
    /** তালিকার ক্রমে চাওয়া; আগে যা জানা আছে তা সাথে সাথেই ফেরত */
    request(paths: string[]) {
      for (const p of paths) {
        const known = cache.get(p);
        if (known) onInfo(p, known);
        else if (!queue.includes(p)) queue.push(p);
      }
      void pump();
    },
    /** প্যানেল বন্ধ হলে বাকি কাজ থামানো */
    stop() {
      cancelled = true;
      queue.length = 0;
    },
  };
}
