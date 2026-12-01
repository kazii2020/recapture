import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import type { Problem } from "../lib/types";
import { AlertIcon } from "./Icons";

/** Start চাপার পর সমস্যা পেলে: কী সমস্যা, "ঠিক করুন" বাটন, আর শুধু সতর্কবার্তা হলে "তবুও রেকর্ড করুন" */
export function PreflightDialog() {
  const report = useApp((s) => s.preflight);
  const fixing = useApp((s) => s.fixing);
  const fixProblem = useApp((s) => s.fixProblem);
  const startAnyway = useApp((s) => s.startAnyway);
  const close = useApp((s) => s.closePreflight);

  if (!report || report.problems.length === 0) return null;
  const blocked = report.problems.some((p) => p.level === "error");

  return (
    <div
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preflight-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <h2 id="preflight-title" className="text-lg font-semibold">
          {t.preflight.title}
        </h2>
        <p className="mt-1 text-sm text-slate-400">{t.preflight.subtitle}</p>

        <ul className="mt-4 flex flex-col gap-2">
          {report.problems.map((p) => (
            <li
              key={p.code + p.detail}
              className={`flex items-start gap-2.5 rounded-xl border p-3 ${
                p.level === "error"
                  ? "border-rose-900 bg-rose-950/50 text-rose-100"
                  : "border-amber-900/70 bg-amber-950/40 text-amber-100"
              }`}
            >
              <AlertIcon
                className={`mt-0.5 h-4 w-4 shrink-0 ${p.level === "error" ? "text-rose-400" : "text-amber-400"}`}
              />
              <p className="flex-1 text-sm leading-snug">{message(p)}</p>
              {p.fix && (
                <button
                  onClick={() => void fixProblem(p)}
                  disabled={!!fixing}
                  className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-900 hover:bg-white disabled:opacity-60"
                >
                  {fixing === p.code ? t.preflight.fixing : t.preflight.fixes[p.fix]}
                </button>
              )}
            </li>
          ))}
        </ul>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={close}
            className="rounded-xl px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
          >
            {t.preflight.cancel}
          </button>
          {!blocked && (
            <button
              onClick={() => void startAnyway()}
              disabled={!!fixing}
              className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold hover:bg-rose-500 disabled:opacity-60"
            >
              {t.preflight.anyway}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function message(p: Problem): string {
  const text = t.preflight.codes[p.code] ?? t.errors.codes[p.code] ?? t.errors.codes.internal;
  return text.replace("{minutes}", num(p.minutes ?? 0));
}
