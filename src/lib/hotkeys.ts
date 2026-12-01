import { register, unregister } from "@tauri-apps/plugin-global-shortcut";

/**
 * অ্যাপ পেছনে থাকলেও কাজ করা হটকি।
 *
 * Ctrl+Shift-এর কী-গুলো শুধু রেকর্ডিং চলার সময় চালু থাকে: সারাক্ষণ ধরে রাখলে অন্য অ্যাপে
 * (যেমন VS Code-এর Ctrl+Shift+P, ব্রাউজারের Ctrl+Shift+R) সেগুলো কাজ করত না।
 * রেকর্ড শুরুর জন্য Ctrl+Alt+R, যেটা সাধারণ অ্যাপে ব্যবহার হয় না।
 */
export const HOTKEYS = {
  /** রেকর্ড শুরু (রেকর্ডিং চলার সময় থামানো) */
  start: "Ctrl+Alt+R",
  stop: "Ctrl+Shift+R",
  pause: "Ctrl+Shift+P",
  draw: "Ctrl+Shift+D",
  camera: "Ctrl+Shift+C",
} as const;

export type HotkeyRole = keyof typeof HOTKEYS;

/** একই কী খুব দ্রুত দুবার এলে দ্বিতীয়টা বাদ (দুর্ঘটনায় দুবার চাপা) */
const DEBOUNCE_MS = 400;

/**
 * যেগুলো এখন চালু থাকা উচিত সেগুলো চালু রাখে, বাকিগুলো ছেড়ে দেয়। কাজগুলো একটার পর একটা চলে
 * (register/unregister async; একসাথে চললে একই কী দুবার register হওয়ার চেষ্টা হতো)।
 */
export function createHotkeys(onPress: (role: HotkeyRole) => void, onFailed: (roles: HotkeyRole[]) => void) {
  const active = new Set<HotkeyRole>();
  const failed = new Set<HotkeyRole>();
  const lastPress = new Map<HotkeyRole, number>();
  let wantedKey = "";
  let queue: Promise<void> = Promise.resolve();

  const press = (role: HotkeyRole) => {
    const now = Date.now();
    if (now - (lastPress.get(role) ?? 0) < DEBOUNCE_MS) return;
    lastPress.set(role, now);
    onPress(role);
  };

  const apply = async (wanted: Set<HotkeyRole>) => {
    for (const role of [...active]) {
      if (wanted.has(role)) continue;
      await unregister(HOTKEYS[role]).catch(() => {});
      active.delete(role);
    }
    failed.forEach((r) => !wanted.has(r) && failed.delete(r));
    for (const role of wanted) {
      if (active.has(role) || failed.has(role)) continue;
      try {
        await register(HOTKEYS[role], (e) => {
          if (e.state === "Pressed") press(role);
        });
        active.add(role);
      } catch {
        // অন্য কোনো অ্যাপ এই কী আগে থেকে ধরে রেখেছে
        failed.add(role);
      }
    }
    onFailed([...failed]);
  };

  return {
    /** একই সেট আবার এলে কিছু করে না, তাই প্রতিটা store বদলে ডাকা যায় */
    set(wanted: HotkeyRole[]) {
      const key = [...wanted].sort().join(",");
      if (key === wantedKey) return;
      wantedKey = key;
      const set = new Set(wanted);
      queue = queue.then(() => apply(set));
    },
  };
}
