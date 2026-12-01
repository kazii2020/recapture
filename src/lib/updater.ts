// অটো-আপডেট (ধাপ ১১): GitHub Releases থেকে নতুন ভার্সন খুঁজে, signature যাচাই করে ইনস্টল।
//
// নিরাপত্তা: আপডেট ফাইল আমাদের private key দিয়ে সই করা; অ্যাপে শুধু public key আছে
// (tauri.conf.json)। সই না মিললে Tauri আপডেট ইনস্টল করবেই না — তাই কেউ ভুয়া আপডেট
// গছিয়ে দিতে পারবে না।
//
// পারফরম্যান্স: চেক পেছনে চলে, ব্যর্থ হলে চুপচাপ (রিলিজ না থাকলে বা ইন্টারনেট না থাকলে
// অ্যাপ স্বাভাবিকভাবেই চলে)।

import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export interface UpdateInfo {
  version: string;
  notes: string | null;
  date: string | null;
}

export interface DownloadState {
  /** মোট কত বাইট (জানা থাকলে) */
  total: number | null;
  downloaded: number;
}

/** এই সেশনে ধরে রাখা Update অবজেক্ট (download/install-এর জন্য লাগে) */
let pending: Update | null = null;

/** নতুন ভার্সন আছে কিনা দেখা। না থাকলে বা ভুল হলে null (অ্যাপ আটকায় না)। */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    const update = await check();
    if (!update) {
      pending = null;
      return null;
    }
    pending = update;
    return { version: update.version, notes: update.body ?? null, date: update.date ?? null };
  } catch {
    // রিলিজ নেই / ইন্টারনেট নেই / এখনো latest.json আপলোড হয়নি — সমস্যা নয়
    pending = null;
    return null;
  }
}

/**
 * আপডেট নামিয়ে ইনস্টল করা, তারপর অ্যাপ রিস্টার্ট। সফল হলে ফেরত আসে না (অ্যাপ বন্ধ হয়ে
 * নতুন ভার্সনে খোলে)। আগে checkForUpdate() সফল হতে হবে।
 */
export async function installUpdate(onProgress?: (s: DownloadState) => void): Promise<void> {
  if (!pending) throw new Error("no pending update");
  let downloaded = 0;
  let total: number | null = null;
  await pending.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? null;
    } else if (event.event === "Progress") {
      downloaded += event.data.chunkLength;
      onProgress?.({ total, downloaded });
    }
  });
  // ইনস্টল শেষ; নতুন ভার্সনে রিস্টার্ট
  await relaunch();
}
