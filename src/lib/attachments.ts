// Feedback-এর ছবি (স্ক্রিনশট)। অ্যাপ আর admin portal দুটোই এটা ব্যবহার করে।
//
// Firebase Storage এখন শুধু পেইড প্ল্যানে চলে, তাই ছবি ছোট করে Firestore-এই রাখা হয়:
//   feedback/{id}/attachments/{aid} → { data: "data:image/webp;base64,…", name, w, h, from, createdAt }
// বার্তায় শুধু ছোট তথ্য (id, মাপ) থাকে, যাতে কথোপকথন লোড করতে ছবিগুলো না নামাতে হয়।

export const MAX_ATTACHMENTS = 3;
/** Firestore-এর এক ডকুমেন্টে (১ MiB) base64-সহ আঁটে */
export const MAX_ATTACHMENT_BYTES = 600 * 1024;
/** স্ক্রিনশটের লেখা পড়া যায় এমন মাপ */
const MAX_SIDE = 1920;

/** বার্তার ভেতরে ছবির তথ্য */
export interface AttachmentRef {
  id: string;
  name: string;
  w: number;
  h: number;
}

/** পাঠানোর আগে তৈরি ছবি */
export interface PendingAttachment extends AttachmentRef {
  data: string;
}

export type AttachmentError = "attachment_not_image" | "attachment_too_large" | "attachment_limit";

export class AttachmentProblem extends Error {
  constructor(public code: AttachmentError) {
    super(code);
  }
}

/** ছবি ছোট করে WebP: লম্বা দিক ১৯২০px পর্যন্ত, ৬০০ KB-এর নিচে না আসা পর্যন্ত মান আর মাপ কমিয়ে */
export async function prepareAttachment(file: Blob, name: string): Promise<PendingAttachment> {
  if (!file.type.startsWith("image/")) throw new AttachmentProblem("attachment_not_image");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AttachmentProblem("attachment_not_image");
  }
  try {
    let scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (let round = 0; round < 4; round++) {
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, w, h);
      for (const quality of [0.9, 0.8, 0.68]) {
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", quality));
        if (blob && blob.size <= MAX_ATTACHMENT_BYTES) {
          return { id: crypto.randomUUID(), name: name.slice(0, 120) || "image", w, h, data: await toDataUrl(blob) };
        }
      }
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new AttachmentProblem("attachment_too_large");
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** clipboard থেকে ছবি (Win+Shift+S দিয়ে তোলা স্ক্রিনশট পেস্ট) */
export function imagesFromPaste(e: ClipboardEvent | React.ClipboardEvent): File[] {
  return [...(e.clipboardData?.items ?? [])]
    .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
}

/** বার্তায় রাখার জন্য শুধু ছোট তথ্য */
export const toRef = ({ id, name, w, h }: PendingAttachment): AttachmentRef => ({ id, name, w, h });

/** একবার নামানো ছবি মনে রাখা (একই ছবি বারবার Firestore থেকে পড়া নয়) */
const cache = new Map<string, Promise<string>>();
export function cachedAttachment(key: string, load: () => Promise<string>): Promise<string> {
  let p = cache.get(key);
  if (!p) {
    p = load();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}
