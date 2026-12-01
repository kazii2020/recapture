// Windows-এর নিজস্ব notification (স্ক্রিনের কোণে toast, পরে Action Center-এ থাকে)।
// অ্যাপ minimize বা পেছনে থাকলেও দেখা যায়।

import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

let allowed: boolean | null = null;

/** notification পাঠানো; Windows-এ বন্ধ করা থাকলে চুপচাপ কিছু হয় না */
export async function notify(title: string, body: string): Promise<void> {
  try {
    if (allowed === null) {
      allowed = await isPermissionGranted();
      if (!allowed) allowed = (await requestPermission()) === "granted";
    }
    if (allowed) sendNotification({ title, body });
  } catch {
    // notification না গেলেও অ্যাপের ভেতরের লাল বিন্দু তো আছেই
  }
}
