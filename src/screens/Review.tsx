import type { ReactNode } from "react";
import { useApp, type AppState } from "../store/app";
import { t } from "../locales";
import { fileName, formatBytes, formatDuration, num } from "../lib/format";
import { recorder, toAppError } from "../lib/recorder";
import {
  AlertIcon,
  CropIcon,
  FilmIcon,
  GaugeIcon,
  PlayIcon,
  TrashIcon,
} from "../components/Icons";
import { ReportBadge } from "../components/ReportCard";

/** সেভের আগে বেছে নেওয়ার মতো playback speed */
export const SPEEDS = [1, 1.25, 1.5, 1.75, 2] as const;

export const speedText = (speed: number) => num(`${speed}x`);

/** রেকর্ডিং নিজে থেকে থেমে থাকলে বা ক্র্যাশের পর ফিরিয়ে আনা হলে, কেন তা জানানো */
export function stopNotice(s: AppState): string | null {
  if (s.stopReason) return t.result.stopped[s.stopReason] ?? t.result.unexpected;
  return s.result?.unexpectedStop ? t.result.unexpected : null;
}

/**
 * রেকর্ডিং শেষে, সেভ করার আগে: কোন playback speed-এ সেভ হবে, চালিয়ে দেখা, বা বাদ দেওয়া।
 * ফাইলটা আসল গতিতে আগেই ডিস্কে আছে, তাই অ্যাপ বন্ধ হলেও কিছু হারায় না।
 */
export function Review() {
  const result = useApp((s) => s.result);
  const speed = useApp((s) => s.prefs.saveSpeed);
  const setSaveSpeed = useApp((s) => s.setSaveSpeed);
  const aspect = useApp((s) => s.saveAspect);
  const setSaveAspect = useApp((s) => s.setSaveAspect);
  const fit = useApp((s) => s.saveFit);
  const setSaveFit = useApp((s) => s.setSaveFit);
  const saveRecording = useApp((s) => s.saveRecording);
  const discardRecording = useApp((s) => s.discardRecording);
  const notice = useApp(stopNotice);
  if (!result) return null;

  const normal = speed === 1;
  const reels = aspect === "reels";
  const newDuration = result.durationMs / speed;
  const preview = () =>
    recorder.open(result.path).catch((e) => useApp.setState({ error: toAppError(e) }));

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col px-5 py-4">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-rose-300">
          <FilmIcon className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{t.review.title}</h2>
          <p className="truncate text-sm text-slate-400" title={result.path}>
            {fileName(result.path)} · {formatDuration(result.durationMs)} ·{" "}
            {formatBytes(result.sizeBytes)}
          </p>
        </div>
      </div>

      <section className="mt-3 rounded-xl bg-slate-900 p-4">
        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
          <GaugeIcon className="h-4 w-4" /> {t.review.speed}
        </h3>
        <div className="grid grid-cols-5 gap-1 rounded-xl bg-slate-950 p-1" role="radiogroup">
          {SPEEDS.map((s) => (
            <button
              key={s}
              role="radio"
              aria-checked={speed === s}
              onClick={() => setSaveSpeed(s)}
              className={`rounded-lg py-1.5 text-sm font-semibold tabular-nums transition ${
                speed === s ? "bg-rose-600 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {speedText(s)}
            </button>
          ))}
        </div>

        <div className="mt-2.5 flex items-center justify-between text-sm">
          <span className="text-slate-400">{t.review.length}</span>
          <span className="font-medium tabular-nums">
            {normal ? (
              formatDuration(result.durationMs)
            ) : (
              <>
                <span className="text-slate-500 line-through">
                  {formatDuration(result.durationMs)}
                </span>{" "}
                → <span className="text-emerald-400">{formatDuration(newDuration)}</span>
              </>
            )}
          </span>
        </div>

        <h3 className="mt-3 mb-2 flex items-center gap-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
          <CropIcon className="h-4 w-4" /> {t.review.shape}
        </h3>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-950 p-1" role="radiogroup">
          <Pill on={!reels} onClick={() => setSaveAspect("original")}>
            {t.review.shapeOriginal}
          </Pill>
          <Pill on={reels} onClick={() => setSaveAspect("reels")}>
            {t.review.shapeReels}
          </Pill>
        </div>
        {reels && (
          <div
            className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-950 p-1"
            role="radiogroup"
          >
            <Pill on={fit === "fit"} onClick={() => setSaveFit("fit")}>
              {t.review.fitWhole}
            </Pill>
            <Pill on={fit === "crop"} onClick={() => setSaveFit("crop")}>
              {t.review.fitFill}
            </Pill>
          </div>
        )}

        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          {reels
            ? `${fit === "fit" ? t.review.fitWholeHint : t.review.fitFillHint} ${t.review.reelsNote}`
            : normal
              ? t.review.normalHint
              : t.review.fastHint}
        </p>
      </section>

      {notice && (
        <p className="mt-3 flex gap-2 rounded-xl border border-amber-800 bg-amber-950/50 p-3 text-sm leading-relaxed text-amber-200">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </p>
      )}

      <ReportBadge />

      <div className="mt-auto flex flex-col gap-2 pt-3">
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => void preview()}
            className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-2.5 font-medium transition hover:bg-slate-700"
          >
            <PlayIcon /> {t.review.preview}
          </button>
          <button
            onClick={() => void discardRecording()}
            className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-2.5 font-medium text-slate-300 transition hover:bg-rose-950 hover:text-rose-200"
          >
            <TrashIcon /> {t.review.discard}
          </button>
        </div>
        <button
          onClick={() => void saveRecording()}
          className="rounded-2xl bg-rose-600 py-2.5 font-semibold shadow-lg shadow-rose-900/40 transition hover:bg-rose-500"
        >
          {reels
            ? `${t.review.saveReels}${normal ? "" : ` · ${speedText(speed)}`}`
            : normal
              ? t.review.save
              : t.review.saveAt(speedText(speed))}
        </button>
      </div>
    </div>
  );
}

/** radiogroup-এর ভেতরের একটা বোতাম (আকৃতি/ফিট বাছাই) */
function Pill({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`rounded-lg py-1.5 text-sm font-semibold transition ${
        on ? "bg-rose-600 text-white" : "text-slate-400 hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

/** নির্দিষ্ট speed-এ নতুন ফাইল তৈরি হচ্ছে */
export function Exporting() {
  const fraction = useApp((s) => s.exportFraction);
  const speed = useApp((s) => s.prefs.saveSpeed);
  const reels = useApp((s) => s.saveAspect === "reels");
  const cancelExport = useApp((s) => s.cancelExport);
  const percent = Math.round(fraction * 100);

  return (
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-5 px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-500/15 text-rose-300">
        <GaugeIcon className="h-7 w-7" />
      </div>
      <div>
        <h2 className="text-lg font-semibold">
          {reels ? t.review.exportingReels : t.review.exporting(speedText(speed))}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
          {reels ? t.review.exportingReelsHint : t.review.exportingHint}
        </p>
      </div>
      <div className="w-full">
        <div
          className="h-2 w-full overflow-hidden rounded-full bg-slate-800"
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-rose-500 transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="mt-2 text-sm font-medium tabular-nums text-slate-300">
          {num(`${percent}%`)}
        </div>
      </div>
      <button
        onClick={cancelExport}
        className="rounded-xl px-4 py-2 text-sm text-slate-400 transition hover:bg-slate-800 hover:text-white"
      >
        {t.review.cancel}
      </button>
    </div>
  );
}
