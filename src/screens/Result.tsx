import { useApp } from "../store/app";
import { t } from "../locales";
import { fileName, formatBytes, formatDuration } from "../lib/format";
import { recorder, toAppError } from "../lib/recorder";
import {
  AlertIcon,
  CheckIcon,
  CropIcon,
  FolderIcon,
  GaugeIcon,
  PlayIcon,
} from "../components/Icons";
import { speedText, stopNotice } from "./Review";
import { ReportBadge } from "../components/ReportCard";

export function Result() {
  const result = useApp((s) => s.result);
  const savedSpeed = useApp((s) => s.savedSpeed);
  const savedReels = useApp((s) => s.saveAspect === "reels");
  const notice = useApp(stopNotice);
  const newRecording = useApp((s) => s.newRecording);
  if (!result) return null;

  const run = (fn: () => Promise<void>) => () =>
    fn().catch((e) => useApp.setState({ error: toAppError(e) }));

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col px-5 py-6">
      <div className="flex flex-col items-center text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
          <CheckIcon className="h-7 w-7" />
        </div>
        <h2 className="mt-3 text-xl font-semibold">{t.result.saved}</h2>
        <p className="mt-1.5 max-w-full truncate text-sm text-slate-400" title={result.path}>
          {fileName(result.path)}
        </p>
        {(savedSpeed !== 1 || savedReels) && (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
            {savedReels && (
              <span className="flex items-center gap-1.5 rounded-full bg-rose-500/15 px-3 py-1 text-xs font-medium text-rose-300">
                <CropIcon className="h-3.5 w-3.5" /> {t.result.savedReels}
              </span>
            )}
            {savedSpeed !== 1 && (
              <span className="flex items-center gap-1.5 rounded-full bg-rose-500/15 px-3 py-1 text-xs font-medium text-rose-300">
                <GaugeIcon className="h-3.5 w-3.5" /> {t.result.savedAt(speedText(savedSpeed))}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2 text-center">
        <div className="rounded-xl bg-slate-900 py-3">
          <div className="text-lg font-semibold">{formatDuration(result.durationMs)}</div>
          <div className="text-xs text-slate-500">{t.result.duration}</div>
        </div>
        <div className="rounded-xl bg-slate-900 py-3">
          <div className="text-lg font-semibold">{formatBytes(result.sizeBytes)}</div>
          <div className="text-xs text-slate-500">{t.result.size}</div>
        </div>
      </div>

      {notice && (
        <p className="mt-4 flex gap-2 rounded-xl border border-amber-800 bg-amber-950/50 p-3 text-sm leading-relaxed text-amber-200">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </p>
      )}

      <ReportBadge />

      <div className="mt-auto flex flex-col gap-2 pt-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={run(() => recorder.open(result.path))}
            className="flex items-center justify-center gap-2 rounded-2xl bg-rose-600 py-3 font-semibold transition hover:bg-rose-500"
          >
            <PlayIcon /> {t.result.play}
          </button>
          <button
            onClick={run(() => recorder.reveal(result.path))}
            className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-3 font-medium transition hover:bg-slate-700"
          >
            <FolderIcon className="h-4 w-4" /> {t.result.reveal}
          </button>
        </div>
        <button
          onClick={newRecording}
          className="py-2.5 text-sm text-slate-400 transition hover:text-white"
        >
          {t.result.again}
        </button>
      </div>
    </div>
  );
}
