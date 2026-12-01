// ক্যামেরার ব্যাকগ্রাউন্ডের তালিকা: ব্লার, রঙ, অ্যাপের নিজের ছবি, ব্যবহারকারীর নিজের ছবি, আর সরিয়ে ফেলা।
//
// ব্যবহারকারীর ছবি: ৬৪০×৬৪০ WebP, ২০০ KB-এর কম। লোকালে থাকে, আর লগইন থাকলে
// `users/{uid}/backgrounds/{id}`-এ সিঙ্ক হয়, তাই অন্য কম্পিউটারেও পাওয়া যায়।

/** "none" | "blur-light" | "blur-strong" | "remove" | "color-…" | "image-…" | "custom-…" */
export type CameraBg = string;

export type Background =
  | { id: CameraBg; kind: "blur"; blur: number }
  | { id: CameraBg; kind: "remove" }
  | { id: CameraBg; kind: "color"; colors: [string] | [string, string] }
  | { id: CameraBg; kind: "image"; url: string | null };

export interface CustomBackground {
  id: string;
  /** data:image/webp;base64,… */
  data: string;
  addedAt: number;
}

export const MAX_CUSTOM_BACKGROUNDS = 6;
/** Firestore-এর এক ডকুমেন্টে ভালোভাবে আঁটে (base64-এ ~২৭০ KB) */
const MAX_BYTES = 200 * 1024;
const CUSTOM_PX = 640;

export const BLURS: Background[] = [
  { id: "blur-light", kind: "blur", blur: 6 },
  { id: "blur-strong", kind: "blur", blur: 14 },
  { id: "remove", kind: "remove" },
];

export const COLORS: Background[] = [
  { id: "color-slate", kind: "color", colors: ["#1e293b"] },
  { id: "color-light", kind: "color", colors: ["#e2e8f0", "#f8fafc"] },
  { id: "color-rose", kind: "color", colors: ["#e11d48", "#7c3aed"] },
  { id: "color-ocean", kind: "color", colors: ["#0ea5e9", "#1e3a8a"] },
  { id: "color-sunset", kind: "color", colors: ["#f97316", "#db2777"] },
  { id: "color-forest", kind: "color", colors: ["#10b981", "#064e3b"] },
];

export const IMAGES: Background[] = ["studio", "aurora", "bokeh", "dunes"].map((name) => ({
  id: `image-${name}`,
  kind: "image",
  url: `/backgrounds/${name}.svg`,
}));

const BUILT_IN = new Map([...BLURS, ...COLORS, ...IMAGES].map((b) => [b.id, b]));

/** id থেকে ব্যাকগ্রাউন্ড; "none" বা অচেনা id হলে null */
export function backgroundById(id: CameraBg): Background | null {
  if (id.startsWith("custom-")) return { id, kind: "image", url: null };
  return BUILT_IN.get(id) ?? null;
}

/** ছবির URL: অ্যাপের নিজের হলে ফাইল, ব্যবহারকারীর হলে data URL; না পেলে null */
export function backgroundImageUrl(id: CameraBg, custom: CustomBackground[]): string | null {
  if (id.startsWith("custom-")) return custom.find((c) => c.id === id)?.data ?? null;
  const bg = BUILT_IN.get(id);
  return bg?.kind === "image" ? bg.url : null;
}

/**
 * ব্যবহারকারীর বেছে নেওয়া ছবি থেকে ব্যাকগ্রাউন্ড: মাঝখান থেকে বর্গ কেটে ৬৪০px, WebP,
 * ২০০ KB-এর নিচে না আসা পর্যন্ত মান কমিয়ে।
 */
export async function makeCustomBackground(file: File): Promise<CustomBackground> {
  if (!file.type.startsWith("image/")) throw new Error("background_not_image");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("background_not_image");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(CUSTOM_PX, side);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = out;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  bitmap.close();

  for (const quality of [0.85, 0.75, 0.62, 0.5, 0.4]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", quality));
    if (blob && blob.size <= MAX_BYTES) {
      return { id: `custom-${crypto.randomUUID()}`, data: await toDataUrl(blob), addedAt: Date.now() };
    }
  }
  throw new Error("background_too_large");
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** তালিকার ছোট ছবির CSS (রঙ/গ্রেডিয়েন্ট) */
export function swatchCss(bg: Background): string | undefined {
  if (bg.kind !== "color") return undefined;
  const [a, b] = bg.colors;
  return b ? `linear-gradient(135deg, ${a}, ${b})` : a;
}
