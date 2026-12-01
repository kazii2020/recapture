import { useEffect, type ReactNode } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import type { CardItem, CardStatus, Grade } from "../lib/reportCard";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  GaugeIcon,
  MinusCircleIcon,
  TestIcon,
} from "./Icons";

const STATUS_STYLE: Record<CardStatus, { icon: ReactNode; text: string }> = {
  ok: { icon: <CheckIcon className="h-4 w-4 text-emerald-400" />, text: "text-slate-200" },
  warn: { icon: <AlertIcon className="h-4 w-4 text-amber-400" />, text: "text-amber-100" },
  error: { icon: <AlertIcon className="h-4 w-4 text-rose-400" />, text: "text-rose-100" },
  off: { icon: <MinusCircleIcon className="h-4 w-4 text-slate-500" />, text: "text-slate-400" },
};

const GRADE_STYLE: Record<Grade, { ring: string; dot: string; icon: ReactNode }> = {
  good: {
    ring: "border-emerald-800 bg-emerald-950/40 hover:bg-emerald-950/70",
    dot: "text-emerald-400",
    icon: <CheckIcon className="h-4 w-4" />,
  },
  fair: {
    ring: "border-amber-800 bg-amber-950/40 hover:bg-amber-950/70",
    dot: "text-amber-300",
    icon: <AlertIcon className="h-4 w-4" />,
  },
  bad: {
    ring: "border-rose-900 bg-rose-950/40 hover:bg-rose-950/70",
    dot: "text-rose-300",
    icon: <AlertIcon className="h-4 w-4" />,
  },
};

/** "{0}" ধরনের জায়গায় সংখ্যা বসানো (বাংলায় বাংলা অঙ্কে) */
function fill(text: string, values?: (string | number)[]): string {
  if (!values?.length) return text;
  return text.replace(/\{(\d)\}/g, (whole, i: string) => {
    const v = values[Number(i)];
    return v === undefined ? whole : num(v);
  });
}

const itemText = (item: CardItem) => fill(t.report.items[item.id] ?? item.id, item.values);

/**
 * Review আর Result স্ক্রিনে এক লাইনের রিপোর্ট: রেকর্ডিংটা কেমন হলো।
 * চাপলে বিস্তারিত প্যানেল খোলে, তাই মূল স্ক্রিন ছোট থাকে (স্ক্রল লাগে না)।
 */
export function ReportBadge() {
  const card = useApp((s) => s.reportCard);
  const setOpen = useApp((s) => s.setReportOpen);
  if (!card) return null;

  const style = GRADE_STYLE[card.grade];
  const issues = card.items.filter((i) => i.status === "warn" || i.status === "error");
  const summary =
    issues.length === 0
      ? t.report.allGood
      : issues.length === 1
        ? itemText(issues[0])
        : t.report.issues(num(issues.length));

  return (
    <button
      onClick={() => setOpen(true)}
      className={`mt-3 flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${style.ring}`}
    >
      <span className={`shrink-0 ${style.dot}`}>{style.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-100">
          {t.report.grades[card.grade]}
        </span>
        <span className="block truncate text-xs text-slate-400">{summary}</span>
      </span>
      <span className="shrink-0 text-xs font-medium text-slate-300">{t.report.details}</span>
    </button>
  );
}

/** রিপোর্ট কার্ডের বিস্তারিত: কী ঠিক ছিল, কী হয়নি, আর কী করলে ঠিক হবে */
export function ReportPanel() {
  const open = useApp((s) => s.reportOpen);
  const card = useApp((s) => s.reportCard);
  const fixing = useApp((s) => s.fixing);
  const setOpen = useApp((s) => s.setReportOpen);
  const fixReportItem = useApp((s) => s.fixReportItem);
  const setDiagnoseOpen = useApp((s) => s.setDiagnoseOpen);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, setOpen]);

  if (!open || !card) return null;
  const facts = card.facts;

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-title"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div className="flex max-h-full w-full max-w-lg flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <GaugeIcon className="h-4 w-4 text-slate-400" />
          <h2 id="report-title" className="font-semibold">
            {t.report.title}
          </h2>
          <button
            onClick={() => setOpen(false)}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.report.close}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-slate-800 px-4 py-2.5 text-xs text-slate-400">
          {facts.encoder && (
            <span>
              {t.report.facts.encoder}: <span className="text-slate-200">{facts.encoder}</span>
            </span>
          )}
          {facts.fps !== null && (
            <span>
              {t.report.facts.fps}: <span className="text-slate-200">{num(facts.fps)}</span>
            </span>
          )}
          {facts.resolution && (
            <span>
              {t.report.facts.resolution}:{" "}
              <span className="text-slate-200">{num(facts.resolution)}</span>
            </span>
          )}
          <span>
            {t.report.facts.perMinute}: <span className="text-slate-200">{num(facts.size)}</span>
          </span>
        </div>

        <ul className="flex min-h-0 flex-col divide-y divide-slate-800 overflow-y-auto">
          {card.items.map((item) => {
            const style = STATUS_STYLE[item.status];
            const fixed = item.fix && card.fixed.includes(item.fix);
            return (
              <li key={item.id} className="flex items-start gap-2.5 px-4 py-2.5">
                <span className="mt-0.5 shrink-0">{style.icon}</span>
                <p className={`flex-1 text-sm leading-snug ${style.text}`}>{itemText(item)}</p>
                {item.fix &&
                  (fixed ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-400">
                      <CheckIcon className="h-3.5 w-3.5" /> {t.report.fixed}
                    </span>
                  ) : (
                    <button
                      onClick={() => void fixReportItem(item.fix!)}
                      disabled={!!fixing}
                      className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-900 hover:bg-white disabled:opacity-60"
                    >
                      {t.report.fixes[item.fix]}
                    </button>
                  ))}
              </li>
            );
          })}
        </ul>

        <div className="flex items-center gap-2 border-t border-slate-800 px-4 py-3">
          <p className="min-w-0 flex-1 text-xs leading-snug text-slate-500">{t.report.hint}</p>
          {card.grade !== "good" && (
            <button
              onClick={() => {
                setOpen(false);
                setDiagnoseOpen(true);
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
            >
              <TestIcon className="h-3.5 w-3.5" /> {t.diagnose.button}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
