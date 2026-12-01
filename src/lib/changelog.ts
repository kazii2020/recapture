// রিলিজ নোট: অ্যাপে কোনটা দেখানো হবে আর কোনটা আগে দেখা হয়েছে।
//
// দুই উৎস:
//   ১. changelogData.ts — অ্যাপের সাথে bundle হওয়া, ইনস্টল করা ভার্সন পর্যন্ত (অফলাইনেও চলে)
//   ২. latest.json-এর notes — এখনো ইনস্টল হয়নি এমন নতুন ভার্সনের জন্য (UpdateBanner)

import { LOCALE } from "../locales";
import { RELEASES, type ChangeItem, type ChangeType, type Release } from "./changelogData";

export type { ChangeItem, ChangeType, Release };
export { RELEASES };

/** ব্যবহারকারীর ভাষায় লেখা */
export const text = (v: { en: string; bn: string }): string => (LOCALE === "bn" ? v.bn : v.en);

export function releaseFor(version: string): Release | null {
  return RELEASES.find((r) => r.version === version) ?? null;
}

/** একটা রিলিজের আইটেম type অনুযায়ী ভাগ করা, খালি দলগুলো বাদ */
export function grouped(release: Release): { type: ChangeType; items: ChangeItem[] }[] {
  const order: ChangeType[] = ["new", "improved", "fixed"];
  return order
    .map((type) => ({ type, items: release.items.filter((i) => i.type === type) }))
    .filter((g) => g.items.length > 0);
}

const SEEN_KEY = "recapture.seenVersion";

/** আগে যে ভার্সনে অ্যাপ খোলা হয়েছিল; প্রথমবার হলে null */
export function lastSeenVersion(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

export function markVersionSeen(version: string): void {
  try {
    localStorage.setItem(SEEN_KEY, version);
  } catch {
    // localStorage না থাকলে শুধু পরের বারও দেখাবে — সমস্যা নয়
  }
}

/**
 * আপডেটের পর একবার "নতুন কী আছে" দেখানো হবে কিনা।
 * প্রথম ইনস্টলে দেখানো হয় না (তখন শুধু ভার্সনটা মনে রাখা হয়)।
 */
export function shouldShowWhatsNew(version: string): boolean {
  const last = lastSeenVersion();
  markVersionSeen(version);
  return last !== null && last !== version && releaseFor(version) !== null;
}

/**
 * latest.json-এর notes থেকে ব্যবহারকারীর ভাষার অংশ।
 * লেখাটা `<!--lang:en-->` / `<!--lang:bn-->` দিয়ে ভাগ করা থাকে; চিহ্ন না থাকলে পুরোটাই।
 */
export function notesForLocale(notes: string | null): string {
  if (!notes) return "";
  const marker = `<!--lang:${LOCALE}-->`;
  const start = notes.indexOf(marker);
  if (start === -1) return notes.replace(/<!--lang:\w+-->/g, "").trim();
  const rest = notes.slice(start + marker.length);
  const next = rest.search(/<!--lang:\w+-->/);
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}
