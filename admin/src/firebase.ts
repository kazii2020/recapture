// Admin portal-এর Firebase: Google popup লগইন, আর live Firestore (onSnapshot)।
// কে কী পড়তে/লিখতে পারবে, তার আসল পাহারা firestore.rules — এখানের চেক শুধু UI-র জন্য।

import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  increment,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import { OWNER_EMAIL } from "./config";
import {
  cachedAttachment,
  toRef,
  type AttachmentRef,
  type PendingAttachment,
} from "../../src/lib/attachments";

const app = initializeApp({
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
});
const auth = getAuth(app);
const db = getFirestore(app);

// ---------------------------------------------------------------- types

export type Role = "owner" | "admin";

export interface Me {
  uid: string;
  email: string;
  name: string;
  photoUrl: string | null;
  role: Role;
}

export type FeedbackCategory = "bug" | "idea" | "question" | "other";
export type FeedbackStatus = "open" | "answered" | "closed";

export interface Feedback {
  id: string;
  uid: string;
  email: string;
  name: string;
  photoUrl: string | null;
  category: FeedbackCategory;
  message: string;
  status: FeedbackStatus;
  createdAt: number;
  updatedAt: number;
  lastFrom: "user" | "admin";
  adminUnread: boolean;
  userUnread: boolean;
  messageCount: number;
  appVersion?: string;
  computerName?: string;
  platform?: string;
}

export interface Message {
  id: string;
  from: "user" | "admin";
  text: string;
  authorName: string;
  authorEmail?: string;
  createdAt: number;
  attachments?: AttachmentRef[];
}

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
  language?: string;
  createdAt?: number;
  lastLoginAt?: number;
}

export interface Blocked {
  uid: string;
  email: string;
  reason: string;
  blockedBy: string;
  blockedAt: number;
}

export interface Device {
  id: string;
  computerName: string;
  lastUsedAt: number;
  config: {
    outputDir?: string | null;
    machine?: { encoderLabel?: string; capture?: string; ffmpegVersion?: string } | null;
    micDeviceName?: string | null;
  };
}

export interface AdminEntry {
  email: string;
  name: string;
  role: Role;
  addedBy?: string;
  addedAt?: number;
  updatedAt?: number;
}

// ---------------------------------------------------------------- auth

export const isOwnerEmail = (email: string) => email.toLowerCase() === OWNER_EMAIL.toLowerCase();

/** লগইন অবস্থা: null = লগইন নেই, "denied" = লগইন আছে কিন্তু admin নয় */
export function watchMe(cb: (me: Me | null | "denied", user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) return cb(null, null);
    const email = (user.email ?? "").toLowerCase();
    const base = {
      uid: user.uid,
      email,
      name: user.displayName ?? email,
      photoUrl: user.photoURL,
    };
    if (user.emailVerified && isOwnerEmail(email)) return cb({ ...base, role: "owner" }, user);
    try {
      // admin না হলে rules পড়তেই দেয় না (permission-denied)
      const snap = await getDoc(doc(db, "admins", email));
      cb(snap.exists() ? { ...base, role: "admin" } : "denied", user);
    } catch {
      cb("denied", user);
    }
  });
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  await signInWithPopup(auth, provider);
}

export const signOutAdmin = () => signOut(auth);

// ---------------------------------------------------------------- helpers

function rows<T>(docs: { id: string; data: () => DocumentData }[], key = "id"): T[] {
  return docs.map((d) => ({ [key]: d.id, ...d.data() }) as T);
}

// ---------------------------------------------------------------- feedback

export function watchFeedback(cb: (items: Feedback[]) => void, onError: (e: unknown) => void) {
  return onSnapshot(
    query(collection(db, "feedback"), orderBy("updatedAt", "desc")),
    (snap) => cb(rows<Feedback>(snap.docs)),
    onError,
  );
}

export function watchMessages(id: string, cb: (items: Message[]) => void, onError: (e: unknown) => void) {
  return onSnapshot(
    query(collection(db, "feedback", id, "messages"), orderBy("createdAt", "asc")),
    (snap) => cb(rows<Message>(snap.docs)),
    onError,
  );
}

/** admin-এর উত্তর: ব্যবহারকারীর অ্যাপে "নতুন উত্তর" হিসেবে দেখাবে */
export async function replyAsAdmin(me: Me, feedbackId: string, text: string, images: PendingAttachment[] = []) {
  const now = Date.now();
  const ref = doc(db, "feedback", feedbackId);
  // বার্তা আর ছবি একসাথে, যাতে অর্ধেক পাঠানো না হয়
  const batch = writeBatch(db);
  batch.set(doc(collection(ref, "messages")), {
    from: "admin",
    text,
    authorName: me.name,
    authorEmail: me.email,
    createdAt: now,
    ...(images.length ? { attachments: images.map(toRef) } : {}),
  });
  for (const a of images) {
    batch.set(doc(ref, "attachments", a.id), { data: a.data, name: a.name, w: a.w, h: a.h, from: "admin", createdAt: now });
  }
  await batch.commit();
  await updateDoc(ref, {
    status: "answered",
    updatedAt: now,
    lastFrom: "admin",
    userUnread: true,
    adminUnread: false,
    messageCount: increment(1),
  });
}

export const markAdminRead = (id: string) =>
  updateDoc(doc(db, "feedback", id), { adminUnread: false });

export const setFeedbackStatus = (id: string, status: FeedbackStatus) =>
  updateDoc(doc(db, "feedback", id), { status, updatedAt: Date.now() });

/** একটা ছবি নামানো (একবার নামালে মনে থাকে) */
export function loadAttachment(feedbackId: string, ref: AttachmentRef): Promise<string> {
  return cachedAttachment(`${feedbackId}/${ref.id}`, async () => {
    const data = (await getDoc(doc(db, "feedback", feedbackId, "attachments", ref.id))).data()?.data;
    if (typeof data !== "string") throw new Error("attachment_missing");
    return data;
  });
}

export async function deleteFeedback(id: string) {
  const batch = writeBatch(db);
  const [msgs, files] = await Promise.all([
    getDocs(collection(db, "feedback", id, "messages")),
    getDocs(collection(db, "feedback", id, "attachments")),
  ]);
  [...msgs.docs, ...files.docs].forEach((m) => batch.delete(m.ref));
  batch.delete(doc(db, "feedback", id));
  await batch.commit();
}

// ---------------------------------------------------------------- users

export function watchUsers(cb: (items: UserProfile[]) => void, onError: (e: unknown) => void) {
  return onSnapshot(collection(db, "users"), (snap) => cb(rows<UserProfile>(snap.docs, "uid")), onError);
}

export function watchBlocked(cb: (items: Blocked[]) => void, onError: (e: unknown) => void) {
  return onSnapshot(collection(db, "blocked"), (snap) => cb(rows<Blocked>(snap.docs, "uid")), onError);
}

export async function userDetails(uid: string) {
  const [devices, prefs, feedback] = await Promise.all([
    getDocs(collection(db, "users", uid, "devices")),
    getDoc(doc(db, "users", uid, "preferences", "main")),
    getDocs(query(collection(db, "feedback"), where("uid", "==", uid))),
  ]);
  return {
    devices: rows<Device>(devices.docs).sort((a, b) => b.lastUsedAt - a.lastUsedAt),
    prefs: (prefs.data()?.prefs ?? null) as Record<string, unknown> | null,
    prefsUpdatedAt: (prefs.data()?.updatedAt ?? null) as number | null,
    feedbackCount: feedback.size,
  };
}

export const blockUser = (me: Me, user: Pick<UserProfile, "uid" | "email">, reason: string) =>
  setDoc(doc(db, "blocked", user.uid), {
    uid: user.uid,
    email: user.email,
    reason,
    blockedBy: me.email,
    blockedAt: Date.now(),
  });

export const unblockUser = (uid: string) => deleteDoc(doc(db, "blocked", uid));

/** অ্যাপের sync.ts-এর SUBCOLLECTIONS-এর সাথে মিলিয়ে রাখতে হবে */
const USER_SUBCOLLECTIONS = ["preferences", "devices", "backgrounds", "recordings"];

/**
 * ব্যবহারকারীর সব ক্লাউড ডেটা মুছে block করা (Google লগইন অ্যাকাউন্ট থেকে যায়,
 * কিন্তু block থাকায় অ্যাপে আর ঢুকতে পারবে না)। আগে block, যাতে মাঝপথে অ্যাপ আবার ডেটা না লেখে।
 */
export async function deleteUserData(me: Me, user: UserProfile) {
  await blockUser(me, user, "deleted");
  for (const name of USER_SUBCOLLECTIONS) {
    const docs = (await getDocs(collection(db, "users", user.uid, name))).docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  const feedback = await getDocs(query(collection(db, "feedback"), where("uid", "==", user.uid)));
  for (const f of feedback.docs) await deleteFeedback(f.id);
  await deleteDoc(doc(db, "users", user.uid));
}

// ---------------------------------------------------------------- admins

export function watchAdmins(cb: (items: AdminEntry[]) => void, onError: (e: unknown) => void) {
  return onSnapshot(
    collection(db, "admins"),
    (snap) => cb(rows<AdminEntry>(snap.docs, "email")),
    onError,
  );
}

export async function saveAdmin(me: Me, email: string, name: string, existing?: AdminEntry) {
  const id = email.trim().toLowerCase();
  const now = Date.now();
  await setDoc(doc(db, "admins", id), {
    email: id,
    name: name.trim(),
    role: "admin",
    addedBy: existing?.addedBy ?? me.email,
    addedAt: existing?.addedAt ?? now,
    updatedAt: now,
  });
}

export const removeAdmin = (email: string) => deleteDoc(doc(db, "admins", email));

/** Firebase-এর error থেকে পড়ার মতো বার্তা */
export function errorText(e: unknown): string {
  const code = (e as { code?: string } | null)?.code ?? "";
  if (code === "permission-denied") return "You don't have permission to do that.";
  if (code === "unavailable") return "You're offline. Check your internet connection.";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return "";
  if (code === "auth/popup-blocked") return "The sign-in popup was blocked. Allow popups for this site.";
  return e instanceof Error ? e.message : String(e);
}
