import { useCallback, useEffect, useState } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { targets, type WindowInfo } from "../lib/targets";
import { CloseIcon, RefreshIcon, WindowIcon } from "./Icons";

/** কোন উইন্ডো রেকর্ড হবে: Alt+Tab-এ যেগুলো দেখা যায় */
export function WindowPicker() {
  const close = useApp((s) => s.setWindowPickerOpen);
  const choose = useApp((s) => s.chooseWindow);
  const current = useApp((s) => s.captureWindow);
  const [list, setList] = useState<WindowInfo[] | null>(null);

  const load = useCallback(async () => {
    setList(await targets.listWindows().catch(() => []));
  }, []);

  useEffect(() => {
    void load();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    // অন্য অ্যাপ থেকে ফিরে এলে তালিকা নতুন করে (মাঝে কোনো উইন্ডো খোলা/বন্ধ হতে পারে)
    const focus = () => void load();
    document.addEventListener("keydown", esc);
    window.addEventListener("focus", focus);
    return () => {
      document.removeEventListener("keydown", esc);
      window.removeEventListener("focus", focus);
    };
  }, [load, close]);

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="win-title"
      onMouseDown={(e) => e.target === e.currentTarget && close(false)}
    >
      <div className="flex max-h-full w-full max-w-lg flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="win-title" className="font-semibold">
              {t.windows.title}
            </h2>
            <p className="text-xs text-slate-500">{t.windows.hint}</p>
          </div>
          <button
            onClick={() => void load()}
            title={t.windows.refresh}
            aria-label={t.windows.refresh}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <RefreshIcon className="h-4 w-4" />
          </button>
          <button
            onClick={() => close(false)}
            aria-label={t.windows.cancel}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <CloseIcon />
          </button>
        </div>

        {/* অনেক উইন্ডো খোলা থাকলে শুধু এই তালিকাটা স্ক্রল হয় */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {list === null ? null : list.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-500">{t.windows.empty}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {list.map((w) => {
                const on = current?.hwnd === w.hwnd;
                return (
                  <li key={w.hwnd}>
                    <button
                      onClick={() => choose(w)}
                      title={w.minimized ? t.windows.minimizedHint : w.title}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
                        on ? "bg-rose-500/15 ring-1 ring-rose-500/60" : "hover:bg-slate-800"
                      }`}
                    >
                      <WindowIcon className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-slate-100">{w.title}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {w.app}
                          {w.minimized ? ` · ${t.windows.minimized}` : ` · ${w.width} × ${w.height}`}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
