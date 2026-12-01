// ব্যবহারকারীর feedback আর admin-এর উত্তর (Firestore)।
//
//   feedback/{id}                → একটা কথোপকথন: বিষয়, প্রথম বার্তা, অবস্থা, কে শেষে লিখেছে
//   feedback/{id}/messages/{mid} → প্রতিটা বার্তা (from: "user" | "admin")
//   feedback/{id}/attachments/{aid} → বার্তার ছবি (lib/attachments.ts)
//
// Admin portal (admin/) একই ডেটা পড়ে-লেখে। নিরাপত্তা: firestore.rules।

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore/lite";
import { db, toCloudError } from "./firebase";
import { cachedAttachment, toRef, type AttachmentRef, type PendingAttachment } from "./attachments";
import type { Account } from "./types";

export type FeedbackCategory = "bug" | "idea" | "question" | "other";
export type FeedbackStatus = "open" | "answered" | "closed";

export interface FeedbackThread {
  id: string;
  category: FeedbackCategory;
  message: string;
  status: FeedbackStatus;
  createdAt: number;
  updatedAt: number;
  lastFrom: "user" | "admin";
  /** admin উত্তর দিয়েছে, ব্যবহারকারী এখনো দেখেনি */
  userUnread: boolean;
}

export interface FeedbackMessage {
  id: string;
  from: "user" | "admin";
  text: string;
  authorName: string;
  createdAt: number;
  attachments?: AttachmentRef[];
}

export const MAX_FEEDBACK_LENGTH = 4000;

async function cloud<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw toCloudError(e);
  }
}

/** নিজের সব feedback, নতুনটা আগে */
export function myFeedback(uid: string): Promise<FeedbackThread[]> {
  return cloud(async () => {
    // শুধু uid দিয়ে খোঁজা (orderBy দিলে আলাদা index বানাতে হতো), সাজানো হয় এখানেই
    const snap = await getDocs(query(collection(db(), "feedback"), where("uid", "==", uid)));
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<FeedbackThread, "id">) }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  });
}

/**
 * admin-এর যে উত্তরগুলো এখনো দেখা হয়নি। শুধু equality শর্ত, তাই আলাদা index লাগে না।
 * কিছু না থাকলে Firestore মাত্র ১টা read গোনে, তাই ঘন ঘন খোঁজা সস্তা।
 */
export function unreadReplies(uid: string): Promise<FeedbackThread[]> {
  return cloud(async () => {
    const snap = await getDocs(
      query(collection(db(), "feedback"), where("uid", "==", uid), where("userUnread", "==", true)),
    );
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FeedbackThread, "id">) }));
  });
}

/** থ্রেডে admin-এর সবশেষ বার্তা (notification-এ দেখানোর জন্য) */
export async function lastAdminText(id: string): Promise<string | null> {
  const msgs = await threadMessages(id);
  return msgs.filter((m) => m.from === "admin").pop()?.text ?? null;
}

export interface NewFeedback {
  category: FeedbackCategory;
  message: string;
  appVersion: string;
  computerName: string;
}

/** নতুন feedback: থ্রেড আর তার প্রথম বার্তা একসাথে লেখা হয় */
export function sendFeedback(account: Account, input: NewFeedback, images: PendingAttachment[] = []): Promise<string> {
  return cloud(async () => {
    const now = Date.now();
    const firestore = db();
    const ref = doc(collection(firestore, "feedback"));
    const batch = writeBatch(firestore);
    batch.set(ref, {
      uid: account.uid,
      email: account.email,
      name: account.name,
      photoUrl: account.photoUrl,
      category: input.category,
      message: input.message,
      appVersion: input.appVersion,
      computerName: input.computerName,
      platform: navigator.userAgent.includes("Windows") ? "Windows" : navigator.platform,
      status: "open",
      createdAt: now,
      updatedAt: now,
      lastFrom: "user",
      userUnread: false,
      adminUnread: true,
      messageCount: 1,
    });
    batch.set(doc(collection(ref, "messages")), {
      from: "user",
      text: input.message,
      authorName: account.name,
      createdAt: now,
      ...(images.length ? { attachments: images.map(toRef) } : {}),
    });
    addImages(batch, ref.id, images, now);
    await batch.commit();
    return ref.id;
  });
}

export function threadMessages(id: string): Promise<FeedbackMessage[]> {
  return cloud(async () => {
    const snap = await getDocs(collection(db(), "feedback", id, "messages"));
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<FeedbackMessage, "id">) }))
      .sort((a, b) => a.createdAt - b.createdAt);
  });
}

/** ছবিগুলো batch-এ যোগ করা (বার্তার সাথেই লেখা হয়, তাই অর্ধেক পাঠানো হয় না) */
function addImages(batch: ReturnType<typeof writeBatch>, threadId: string, images: PendingAttachment[], now: number) {
  for (const a of images) {
    batch.set(doc(db(), "feedback", threadId, "attachments", a.id), {
      data: a.data,
      name: a.name,
      w: a.w,
      h: a.h,
      from: "user",
      createdAt: now,
    });
  }
}

/** একটা ছবি নামানো (একবার নামালে মনে থাকে) */
export function loadAttachment(threadId: string, ref: AttachmentRef): Promise<string> {
  return cachedAttachment(`${threadId}/${ref.id}`, () =>
    cloud(async () => {
      const snap = await getDoc(doc(db(), "feedback", threadId, "attachments", ref.id));
      const data = snap.data()?.data;
      if (typeof data !== "string") throw new Error("attachment_missing");
      return data;
    }),
  );
}

/** কথোপকথনে উত্তর। বন্ধ করা থ্রেডে লিখলে আবার খুলে যায়। */
export function replyFeedback(account: Account, thread: FeedbackThread, text: string, images: PendingAttachment[] = []) {
  return cloud(async () => {
    const now = Date.now();
    const firestore = db();
    const ref = doc(firestore, "feedback", thread.id);
    const batch = writeBatch(firestore);
    batch.set(doc(collection(ref, "messages")), {
      from: "user",
      text,
      authorName: account.name,
      createdAt: now,
      ...(images.length ? { attachments: images.map(toRef) } : {}),
    });
    addImages(batch, thread.id, images, now);
    await batch.commit();
    const current = await getDoc(ref);
    const count = (current.data()?.messageCount as number | undefined) ?? 1;
    await updateDoc(ref, {
      status: "open",
      updatedAt: now,
      lastFrom: "user",
      userUnread: false,
      adminUnread: true,
      messageCount: count + 1,
    });
  });
}

/** admin-এর উত্তর দেখা হয়ে গেছে */
export function markRead(id: string) {
  return cloud(() => updateDoc(doc(db(), "feedback", id), { userUnread: false }));
}

/** admin এই অ্যাকাউন্ট block করেছে কিনা */
export function isBlocked(uid: string): Promise<boolean> {
  return cloud(async () => (await getDoc(doc(db(), "blocked", uid))).exists());
}

/** অ্যাকাউন্ট মোছার সময় নিজের সব feedback-ও মোছা */
export function deleteMyFeedback(uid: string) {
  return cloud(async () => {
    const firestore = db();
    for (const thread of await myFeedback(uid)) {
      const [msgs, files] = await Promise.all([
        getDocs(collection(firestore, "feedback", thread.id, "messages")),
        getDocs(collection(firestore, "feedback", thread.id, "attachments")),
      ]);
      const batch = writeBatch(firestore);
      [...msgs.docs, ...files.docs].forEach((m) => batch.delete(m.ref));
      batch.delete(doc(firestore, "feedback", thread.id));
      await batch.commit();
    }
  });
}
