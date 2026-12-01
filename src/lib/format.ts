import { LOCALE } from "../locales";

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

/** বাংলা ভাষায় 0-9 কে বাংলা অঙ্কে রূপান্তর, ইংরেজিতে যেমন আছে তেমন */
export function num(value: string | number): string {
  if (LOCALE !== "bn") return String(value);
  return String(value).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
}

/** মিলিসেকেন্ড থেকে "০২:১৫" বা "১:০২:১৫" */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return num(h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return num(`${Math.max(1, Math.round(bytes / 1024))} KB`);
  if (bytes < 1024 ** 3) return num(`${(bytes / 1024 ** 2).toFixed(1)} MB`);
  return num(`${(bytes / 1024 ** 3).toFixed(2)} GB`);
}

/** "২৬ নভে, ১:২৪ AM" ধরনের সংক্ষিপ্ত তারিখ (লাইব্রেরির তালিকায়) */
export function formatDate(ms: number): string {
  if (!ms) return "";
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return num(
    new Intl.DateTimeFormat(LOCALE === "bn" ? "bn-BD" : "en-GB", {
      day: "numeric",
      month: "short",
      year: sameYear ? undefined : "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date),
  );
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
