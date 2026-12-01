import { useState } from "react";
import { useApp } from "../store/app";
import { LOCALE, t } from "../locales";
import { formatBytes } from "../lib/format";
import { RestoreIcon, TrashIcon } from "./Icons";

/**
 * অ্যাপ খোলার পর, আগের বার সেভ না হওয়া রেকর্ডিং পাওয়া গেলে (ক্র্যাশ, বিদ্যুৎ চলে যাওয়া):
 * ফিরিয়ে আনা, বাদ দেওয়া, বা পরে সিদ্ধান্ত নেওয়া।
 */
export function RecoveryDialog() {
  const recoverable = useApp((s) => s.recoverable);
  const phase = useApp((s) => s.phase);
  const preflight = useApp((s) => s.preflight);
  const recoverSession = useApp((s) => s.recoverSession);
  const discardSession = useApp((s) => s.discardSession);
  // "পরে" চাপলে এই সেশনে আর দেখানো হয় না; পরের বার অ্যাপ খুললে আবার জিজ্ঞেস করে
  const [later, setLater] = useState<string[]>([]);

  const item = recoverable.find((r) => !later.includes(r.id));
  if (!item || phase !== "ready" || preflight) return null;

  const when = item.startedAt
    ? new Date(item.startedAt).toLocaleString(LOCALE === "bn" ? "bn-BD" : "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : t.recovery.unknownTime;

  return (
    <div
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-300">
            <RestoreIcon className="h-5 w-5" />
          </div>
          <div>
            <h2 id="recovery-title" className="text-lg font-semibold">
              {t.recovery.title}
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-400">
              {t.recovery.body(when, formatBytes(item.sizeBytes))}
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center gap-2">
          <button
            onClick={() => void discardSession(item.id)}
            className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm text-slate-400 transition hover:bg-rose-950 hover:text-rose-200"
          >
            <TrashIcon /> {t.recovery.discard}
          </button>
          <div className="flex-1" />
          <button
            onClick={() => setLater([...later, item.id])}
            className="rounded-xl px-4 py-2 text-sm font-medium text-slate-300 transition hover:bg-slate-800"
          >
            {t.recovery.later}
          </button>
          <button
            onClick={() => void recoverSession(item.id)}
            className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold transition hover:bg-rose-500"
          >
            {t.recovery.recover}
          </button>
        </div>
      </div>
    </div>
  );
}
