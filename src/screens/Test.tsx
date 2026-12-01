import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import type { TestStatus } from "../lib/testReport";
import { LevelMeter } from "../components/LevelMeter";
import {
  AlertIcon,
  CheckIcon,
  MicIcon,
  MinusCircleIcon,
  PlayIcon,
  SpeakerIcon,
  TestIcon,
} from "../components/Icons";

/** টেস্ট চলার সময়: উল্টো গোনা আর লাইভ লেভেল মিটার */
export function TestRun() {
  const endsAt = useApp((s) => s.testEndsAt);
  const levels = useApp((s) => s.levels);
  const prefs = useApp((s) => s.prefs);
  const report = useApp((s) => s.audioReport);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);

  const left = endsAt ? Math.max(0, Math.ceil((endsAt - now) / 1000)) : 5;

  return (
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      <div className="flex items-center gap-2 rounded-full bg-sky-500/15 px-4 py-1.5 text-sm text-sky-300">
        <TestIcon className="h-4 w-4" />
        {t.test.title}
      </div>
      <div className="font-mono text-7xl font-light tabular-nums">{num(left)}</div>
      <p className="text-sm leading-relaxed text-slate-400">{t.test.hint}</p>

      <div className="flex w-full flex-col gap-3 rounded-xl bg-slate-900 p-4">
        {prefs.micEnabled && (
          <MeterRow icon={<MicIcon className="h-4 w-4" />} label={t.audio.mic}>
            <LevelMeter peak={levels.mic} active={!!report?.mic.running} />
          </MeterRow>
        )}
        {prefs.systemAudioEnabled && (
          <MeterRow icon={<SpeakerIcon className="h-4 w-4" />} label={t.audio.system}>
            <LevelMeter peak={levels.system} active={!!report?.system.running} />
          </MeterRow>
        )}
      </div>
    </div>
  );
}

function MeterRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex w-5 justify-center text-slate-400" title={label}>
        {icon}
      </span>
      <span className="w-36 truncate text-left text-xs text-slate-400">{label}</span>
      <div className="flex-1">{children}</div>
    </div>
  );
}

const STATUS_STYLE: Record<TestStatus, { icon: ReactNode; text: string }> = {
  ok: { icon: <CheckIcon className="h-4 w-4 text-emerald-400" />, text: "text-slate-200" },
  warn: { icon: <AlertIcon className="h-4 w-4 text-amber-400" />, text: "text-amber-100" },
  error: { icon: <AlertIcon className="h-4 w-4 text-rose-400" />, text: "text-rose-100" },
  off: { icon: <MinusCircleIcon className="h-4 w-4 text-slate-500" />, text: "text-slate-400" },
};

/** টেস্টের ফল: প্রতিটা জিনিস ঠিক আছে কিনা, সমাধানের বাটন, টেস্ট ভিডিও দেখা */
export function TestResult() {
  const report = useApp((s) => s.testReport);
  const fixing = useApp((s) => s.fixing);
  const fixTestItem = useApp((s) => s.fixTestItem);
  const closeTest = useApp((s) => s.closeTest);
  const runTest = useApp((s) => s.runTest);
  const openTestVideo = useApp((s) => s.openTestVideo);
  if (!report) return null;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col px-5 py-5">
      <div className="flex items-center gap-3">
        <div
          className={`flex h-11 w-11 items-center justify-center rounded-full ${
            report.ok ? "bg-emerald-500/15 text-emerald-400" : "bg-amber-500/15 text-amber-400"
          }`}
        >
          {report.ok ? <CheckIcon className="h-6 w-6" /> : <AlertIcon className="h-6 w-6" />}
        </div>
        <h2 className="text-lg font-semibold">
          {report.ok ? t.test.resultOk : t.test.resultProblems}
        </h2>
      </div>

      <ul className="mt-4 flex flex-col divide-y divide-slate-800 rounded-xl bg-slate-900">
        {report.items.map((item) => {
          const style = STATUS_STYLE[item.status];
          const fixed = item.fix && report.fixed.includes(item.fix);
          return (
            <li key={item.id} className="flex items-start gap-2.5 px-3 py-2.5">
              <span className="mt-0.5 shrink-0">{style.icon}</span>
              <p className={`flex-1 text-sm leading-snug ${style.text}`}>{t.test.items[item.id]}</p>
              {item.fix &&
                (fixed ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-400">
                    <CheckIcon className="h-3.5 w-3.5" /> {t.test.fixed}
                  </span>
                ) : (
                  <button
                    onClick={() => void fixTestItem(item.fix!)}
                    disabled={!!fixing}
                    className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-900 hover:bg-white disabled:opacity-60"
                  >
                    {t.test.fixes[item.fix]}
                  </button>
                ))}
            </li>
          );
        })}
      </ul>

      <div className="mt-auto flex flex-col gap-2 pt-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => void openTestVideo()}
            className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-3 font-medium transition hover:bg-slate-700"
          >
            <PlayIcon /> {t.test.play}
          </button>
          <button
            onClick={() => {
              closeTest();
              void runTest();
            }}
            className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-3 font-medium transition hover:bg-slate-700"
          >
            <TestIcon /> {t.test.again}
          </button>
        </div>
        <button
          onClick={closeTest}
          className="rounded-2xl bg-rose-600 py-3 font-semibold transition hover:bg-rose-500"
        >
          {t.test.done}
        </button>
      </div>
    </div>
  );
}
