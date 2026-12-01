import { en, type Strings } from "./en";
import { bn } from "./bn";

export type Lang = "en" | "bn";

/** ভাষা বাছাইয়ের তালিকা (প্রতিটা নিজের ভাষাতেই লেখা, যাতে যে কেউ চিনতে পারে) */
export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "bn", label: "বাংলা" },
];

const KEY = "recapture.lang";

/**
 * ভাষা localStorage-এ রাখা হয় (সিঙ্ক নয়, কারণ ভাষা কম্পিউটার-ভেদে আলাদা হতে পারে)।
 * localStorage সিঙ্ক্রোনাস, তাই React render-এর আগেই `t` ঠিক ভাষায় বসানো যায় —
 * কোনো ঝলকানি (ভুল ভাষা এক মুহূর্ত দেখা) ছাড়াই।
 */
function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "bn") return saved;
  } catch {
    // localStorage না থাকলে (খুব বিরল) ইংরেজি
  }
  return "en";
}

export const LOCALE: Lang = initialLang();
export const t: Strings = LOCALE === "bn" ? bn : en;

/**
 * ভাষা বদলানো। `t` সব জায়গায় module-level const হিসেবে import হয়, তাই চলতি render-এ
 * বদলানো যায় না; নতুন ভাষা সেভ করে অ্যাপ একবার reload করা হয় (সব সেটিং আগেই ডিস্কে
 * সেভ থাকে, তাই কিছু হারায় না)। রেকর্ডিং চলার সময় UI ভাষা বদলানোর বোতাম দেখানো হয় না।
 */
export function setLanguage(lang: Lang): void {
  if (lang === LOCALE) return;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // সেভ না হলে reload-ও করা হয় না (নইলে বারবার একই ভাষায় ফিরবে)
    return;
  }
  location.reload();
}
