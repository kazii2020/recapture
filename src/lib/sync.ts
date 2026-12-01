// Firestore সিঙ্ক। লোকাল settings.json আগে, ক্লাউড পরে:
// অ্যাপ সবসময় লোকাল থেকে চলে, আর ইন্টারনেট থাকলে এখানকার function দিয়ে ক্লাউডের সাথে মেলে।
//
//   users/{uid}                    → নাম, ইমেইল, ছবি, ভাষা, কবে তৈরি
//   users/{uid}/preferences/main   → অ্যাকাউন্টের সেটিংস (যেটা পরে বদলানো, সেটাই থাকে)
//   users/{uid}/devices/{deviceId} → প্রতিটা কম্পিউটারের কনফিগ (লোকালটাই আসল)
//   users/{uid}/backgrounds/{id}   → ব্যবহারকারীর নিজের ক্যামেরা ব্যাকগ্রাউন্ড ছবি

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  writeBatch,
} from "firebase/firestore/lite";
import { db, toCloudError } from "./firebase";
import { DEFAULT_PREFS, type DeviceConfig, type Prefs } from "./settings";
import type { CustomBackground } from "./backgrounds";
import type { Account } from "./types";

const SCHEMA = 1;
/** অ্যাকাউন্ট মুছলে এগুলোর সব ডকুমেন্টও মুছতে হবে (Firestore নিজে থেকে মোছে না) */
const SUBCOLLECTIONS = ["preferences", "devices", "backgrounds", "recordings"];

export interface Stamped<T> {
  value: T;
  updatedAt: number;
}

async function cloud<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw toCloudError(e);
  }
}

export function upsertProfile(account: Account, language: string) {
  return cloud(async () => {
    const ref = doc(db(), "users", account.uid);
    const exists = (await getDoc(ref)).exists();
    await setDoc(
      ref,
      {
        name: account.name,
        email: account.email,
        photoUrl: account.photoUrl,
        language,
        lastLoginAt: Date.now(),
        ...(exists ? {} : { createdAt: Date.now() }),
      },
      { merge: true },
    );
  });
}

/**
 * লোকাল আর ক্লাউডের prefs মেলানো। যেটা পরে বদলানো হয়েছে (`updatedAt`) সেটাই থাকে।
 * ফেরত দেয় লোকালে যা রাখতে হবে, অথবা null যদি লোকাল বদলানোর দরকার না থাকে।
 */
export function syncPrefs(uid: string, local: Stamped<Prefs>): Promise<Stamped<Prefs> | null> {
  return cloud(async () => {
    const ref = doc(db(), "users", uid, "preferences", "main");
    const snap = await getDoc(ref);
    const remote = snap.exists()
      ? (snap.data() as { prefs?: Partial<Prefs>; updatedAt?: unknown })
      : null;
    const remoteAt = typeof remote?.updatedAt === "number" ? remote.updatedAt : -1;

    if (remote && remoteAt > local.updatedAt) {
      // অন্য কম্পিউটারে পরে বদলানো হয়েছে, বা এই কম্পিউটারে প্রথমবার
      return { value: { ...DEFAULT_PREFS, ...remote.prefs }, updatedAt: remoteAt };
    }
    if (!remote || local.updatedAt > remoteAt) {
      const updatedAt = local.updatedAt || Date.now();
      await setDoc(ref, { prefs: local.value, updatedAt, schema: SCHEMA });
      return updatedAt === local.updatedAt ? null : { value: local.value, updatedAt };
    }
    return null; // দুই জায়গায় একই
  });
}

export function pushDevice(
  uid: string,
  deviceId: string,
  computerName: string,
  config: DeviceConfig,
) {
  return cloud(() =>
    setDoc(doc(db(), "users", uid, "devices", deviceId), {
      computerName,
      config,
      lastUsedAt: Date.now(),
      schema: SCHEMA,
    }),
  );
}

/** ব্যবহারকারীর সব ক্লাউড ডেটা মুছে ফেলা। কম্পিউটারের রেকর্ডিং ফাইল থেকে যায়। */
export function deleteCloudData(uid: string) {
  return cloud(async () => {
    const firestore = db();
    for (const name of SUBCOLLECTIONS) {
      const docs = (await getDocs(collection(firestore, "users", uid, name))).docs;
      // এক batch-এ সর্বোচ্চ ৫০০টা লেখা যায়
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(firestore);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
    await deleteDoc(doc(firestore, "users", uid));
  });
}

/**
 * নিজের ব্যাকগ্রাউন্ড ছবি মেলানো: দুই জায়গার সবগুলো মিলিয়ে এক তালিকা। শুধু লোকালে থাকা
 * (ইন্টারনেট ছাড়া যোগ করা) ছবি ক্লাউডে ওঠে, শুধু ক্লাউডে থাকা (অন্য কম্পিউটারে যোগ করা) নেমে আসে।
 */
export function syncBackgrounds(uid: string, local: CustomBackground[]): Promise<CustomBackground[]> {
  return cloud(async () => {
    const col = collection(db(), "users", uid, "backgrounds");
    const remote = (await getDocs(col)).docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CustomBackground, "id">) }));
    const remoteIds = new Set(remote.map((r) => r.id));
    for (const bg of local) {
      if (!remoteIds.has(bg.id)) await setDoc(doc(col, bg.id), { data: bg.data, addedAt: bg.addedAt });
    }
    const merged = new Map([...remote, ...local].map((b) => [b.id, b]));
    return [...merged.values()].sort((a, b) => a.addedAt - b.addedAt);
  });
}

export const pushBackground = (uid: string, bg: CustomBackground) =>
  cloud(() => setDoc(doc(db(), "users", uid, "backgrounds", bg.id), { data: bg.data, addedAt: bg.addedAt }));

export const removeBackground = (uid: string, id: string) =>
  cloud(() => deleteDoc(doc(db(), "users", uid, "backgrounds", id)));
