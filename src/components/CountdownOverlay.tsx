import { useEffect } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";

/**
 * রেকর্ড শুরুর ঠিক আগের ৩-২-১। পুরো পর্দা ঢেকে বড় করে সংখ্যা দেখায় (ভিডিওতে আসে না,
 * কারণ FFmpeg এর পরেই চালু হয়)। Esc বা বাতিল বোতামে থেমে যায়।
 */
export function CountdownOverlay() {
  const phase = useApp((s) => s.phase);
  const countdown = useApp((s) => s.countdown);
  const cancelCountdown = useApp((s) => s.cancelCountdown);

  useEffect(() => {
    if (phase !== "countdown") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelCountdown();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, cancelCountdown]);

  if (phase !== "countdown" || countdown === null) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-8 bg-slate-950/80 backdrop-blur-sm">
      <p className="text-sm font-medium tracking-wide text-slate-300">{t.countdown.hint}</p>
      <div className="relative flex h-44 w-44 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full border-2 border-red-500/50" />
        <span className="absolute inset-0 rounded-full border border-slate-700" />
        {/* key দিলে প্রতিবার সংখ্যা বদলালে অ্যানিমেশন নতুন করে চলে */}
        <span
          key={countdown}
          className="animate-[countpop_0.8s_ease-out] text-8xl font-bold tabular-nums text-white"
        >
          {countdown}
        </span>
      </div>
      <button
        type="button"
        onClick={cancelCountdown}
        className="rounded-md px-4 py-1.5 text-sm text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
      >
        {t.countdown.cancel} <span className="text-slate-600">(Esc)</span>
      </button>
    </div>
  );
}
