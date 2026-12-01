import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  deleteUser,
  inMemoryPersistence,
  initializeAuth,
  reauthenticateWithCredential,
  signInWithCredential,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
// lite: শুধু REST দিয়ে পড়া-লেখা, পুরো SDK-র প্রায় তিন ভাগের এক ভাগ সাইজ।
// offline cache আমাদের নিজেদের (লোকাল settings.json), তাই পুরো SDK লাগে না।
import { getFirestore, type Firestore } from "firebase/firestore/lite";
import type { Account, AppError, GoogleTokens } from "./types";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

let services: { auth: Auth; db: Firestore } | null = null;

function firebase() {
  if (!config.apiKey || !config.projectId || !config.appId) {
    throw { code: "auth_not_configured", detail: "VITE_FIREBASE_* .env-এ নেই (.env.example দেখুন)" };
  }
  if (!services) {
    const app = initializeApp(config);
    services = {
      // Firebase-এর session শুধু memory-তে; স্থায়ী লগইন থাকে Rust-এর Credential Manager-এ।
      // popupRedirectResolver না দেওয়ায় Google-এর কোনো iframe/script লোড হয় না।
      auth: initializeAuth(app, { persistence: inMemoryPersistence }),
      db: getFirestore(app),
    };
  }
  return services;
}

export const db = () => firebase().db;

function credential(tokens: GoogleTokens) {
  return GoogleAuthProvider.credential(tokens.idToken, tokens.accessToken);
}

function toAccount(user: User): Account {
  return {
    uid: user.uid,
    name: user.displayName ?? user.email ?? "",
    email: user.email ?? "",
    photoUrl: user.photoURL,
  };
}

/** Google token দিয়ে Firebase-এ লগইন। প্রথমবার হলে Firebase নিজে থেকেই অ্যাকাউন্ট বানায়। */
export async function firebaseSignIn(tokens: GoogleTokens): Promise<Account> {
  try {
    const { user } = await signInWithCredential(firebase().auth, credential(tokens));
    return toAccount(user);
  } catch (e) {
    throw toCloudError(e);
  }
}

export async function firebaseSignOut() {
  if (services) await signOut(services.auth).catch(() => {});
}

/** অ্যাকাউন্ট মুছে ফেলা। অনেকক্ষণ আগে লগইন করা হলে `requires_recent_login`। */
export async function firebaseDeleteUser(reauthWith?: GoogleTokens) {
  const user = services?.auth.currentUser;
  if (!user) throw { code: "offline", detail: "not signed in to Firebase" };
  try {
    if (reauthWith) await reauthenticateWithCredential(user, credential(reauthWith));
    await deleteUser(user);
  } catch (e) {
    throw toCloudError(e);
  }
}

/** Firebase/Firestore-এর error থেকে অ্যাপের error code */
export function toCloudError(e: unknown): AppError {
  const raw = (e as { code?: unknown } | null)?.code;
  const code = typeof raw === "string" ? raw : "";
  const detail = e instanceof Error ? e.message : JSON.stringify(e);
  // আগে থেকেই অ্যাপের error (যেমন auth_not_configured)
  if (code && !code.includes("/") && e && typeof e === "object" && "detail" in e) {
    return e as AppError;
  }
  switch (code) {
    case "auth/network-request-failed":
    case "unavailable":
    case "deadline-exceeded":
      return { code: "offline", detail };
    case "auth/requires-recent-login":
      return { code: "requires_recent_login", detail };
    case "auth/user-disabled":
      return { code: "auth_user_disabled", detail };
    // Firebase-এ Google লগইন চালু নেই, বা API key ভুল
    case "auth/operation-not-allowed":
    case "auth/invalid-api-key":
    case "auth/api-key-not-valid.-please-pass-a-valid-api-key.":
    case "auth/configuration-not-found":
      return { code: "auth_not_configured", detail: `${code}: ${detail}` };
    case "permission-denied":
    case "unauthenticated":
      return { code: "cloud_permission", detail };
  }
  if (code.startsWith("auth/")) return { code: "auth_failed", detail: `${code}: ${detail}` };
  return { code: "cloud_failed", detail: code ? `${code}: ${detail}` : detail };
}
