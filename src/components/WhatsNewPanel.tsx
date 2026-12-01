import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import {
  RELEASES,
  grouped,
  notesForLocale,
  releaseFor,
  shouldShowWhatsNew,
  text,
  type ChangeType,
  type Release,
} from "../lib/changelog";
import { CloseIcon, SparklesIcon } from "./Icons";

const DOT: Record<ChangeType, string> = {
  new: "bg-emerald-400",
  improved: "bg-sky-400",
  fixed: "bg-amber-400",
};

/**
 * "নতুন কী আছে": প্রতিটা ভার্সনে কী যোগ হয়েছে, কী উন্নত হয়েছে, কোন সমস্যা ঠিক হয়েছে।
 *
 * তিন জায়গা থেকে আসে —
 *   ১. আপডেটের পর অ্যাপ নতুন ভার্সনে খুললে নিজে থেকে একবার (প্রথম ইনস্টলে নয়),
 *   ২. আপডেট banner-এর "নতুন কী আছে" বোতাম (তখন উপরে আসছে-এমন ভার্সনের লেখা দেখায়),
 *   ৩. "সমস্যা খুঁজুন" পর্দার নিচের ভার্সন নম্বরে ক্লিক করে।
 */
export function WhatsNewPanel() {
  const open = useApp((s) => s.changelogOpen);
  const setOpen = useApp((s) => s.setChangelogOpen);
  const update = useApp((s) => s.update);
  const [version, setVersion] = useState("");

  // চালু হওয়ার সময় একবার: আগের বারের চেয়ে ভার্সন বদলে গেলে নিজে থেকেই দেখাও
  useEffect(() => {
    let cancelled = false;
    void getVersion()
      .then((v) => {
        if (cancelled) return;
        setVersion(v);
        if (shouldShowWhatsNew(v)) setOpen(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  // banner থেকে খোলা হলে: যে ভার্সনটা এখনো ইনস্টল হয়নি, তার লেখা latest.json থেকে
  const incoming =
    update && !releaseFor(update.version) ? notesForLocale(update.notes) : "";
  const installed = version ? releaseFor(version) : null;
  const earlier = RELEASES.filter((r) => r.version !== installed?.version);

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="whatsnew-title"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div className="flex max-h-full w-full max-w-lg flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <SparklesIcon className="h-4 w-4 text-rose-300" />
          <h2 id="whatsnew-title" className="font-semibold">
            {t.whatsNew.title}
          </h2>
          <button
            onClick={() => setOpen(false)}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.whatsNew.close}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {incoming && update && (
            <section className="mb-4 rounded-xl border border-sky-900/70 bg-sky-950/40 p-3">
              <h3 className="text-xs font-semibold tracking-wide text-sky-300 uppercase">
                {t.whatsNew.incoming(num(update.version))}
              </h3>
              <Notes markdown={incoming} />
            </section>
          )}

          {installed ? (
            <ReleaseBlock release={installed} current />
          ) : (
            !incoming && <p className="text-sm text-slate-400">{t.whatsNew.none}</p>
          )}

          {earlier.length > 0 && (
            <>
              <h3 className="mt-5 mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                {t.whatsNew.earlier}
              </h3>
              {earlier.map((r) => (
                <ReleaseBlock key={r.version} release={r} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ReleaseBlock({ release, current }: { release: Release; current?: boolean }) {
  return (
    <section className={current ? "" : "mt-4 border-t border-slate-800 pt-4"}>
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-slate-100">
          {t.whatsNew.version(num(release.version))}
        </h3>
        {current && (
          <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
            {t.whatsNew.installed}
          </span>
        )}
        <span className="ml-auto text-xs text-slate-500">{num(release.date)}</span>
      </div>
      {text(release.summary) && (
        <p className="mt-1 text-sm text-slate-400">{text(release.summary)}</p>
      )}

      {grouped(release).map((group) => (
        <div key={group.type} className="mt-3">
          <h4 className="flex items-center gap-2 text-xs font-semibold text-slate-300">
            <span className={`h-1.5 w-1.5 rounded-full ${DOT[group.type]}`} />
            {t.whatsNew.types[group.type]}
          </h4>
          <ul className="mt-1.5 space-y-1.5">
            {group.items.map((item, i) => (
              <li key={i} className="flex gap-2 text-sm leading-relaxed text-slate-300">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-600" />
                <span>{text(item)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** latest.json-এর ছোট markdown (### শিরোনাম আর - বুলেট) দেখানো */
function Notes({ markdown }: { markdown: string }) {
  const lines = markdown.split("\n").filter((l) => l.trim() !== "");
  return (
    <div className="mt-2 space-y-1.5">
      {lines.map((line, i) => {
        const heading = line.match(/^#{1,6}\s+(.*)$/);
        if (heading) {
          return (
            <h4 key={i} className="pt-1 text-xs font-semibold text-slate-200">
              {heading[1]}
            </h4>
          );
        }
        const bullet = line.match(/^[-*]\s+(.*)$/);
        return (
          <p
            key={i}
            className={`text-sm leading-relaxed text-slate-300 ${bullet ? "flex gap-2" : ""}`}
          >
            {bullet ? (
              <>
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-600" />
                <span>{bullet[1]}</span>
              </>
            ) : (
              line
            )}
          </p>
        );
      })}
    </div>
  );
}
