import { useState } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { AlertIcon } from "./Icons";

/** কম জায়গা নেয়: বার্তা, "বিস্তারিত" আর বন্ধ করার বাটন এক লাইনে */
export function ErrorBanner() {
  const error = useApp((s) => s.error);
  const clearError = useApp((s) => s.clearError);
  const [showDetail, setShowDetail] = useState(false);

  if (!error) return null;
  const message = t.errors.codes[error.code] ?? t.errors.codes.internal;

  return (
    <div className="mx-5 mt-3 rounded-xl border border-rose-900 bg-rose-950/60 px-3 py-2 text-sm">
      <div className="flex items-start gap-2">
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
        <p className="flex-1 leading-snug text-rose-100">
          {message}
          {error.detail && (
            <button
              onClick={() => setShowDetail((v) => !v)}
              className="ml-2 text-xs text-rose-300 underline hover:text-white"
            >
              {t.errors.showDetail}
            </button>
          )}
        </p>
        <button
          onClick={() => {
            clearError();
            setShowDetail(false);
          }}
          className="shrink-0 rounded px-1 text-rose-300 hover:text-white"
          aria-label={t.errors.close}
        >
          ✕
        </button>
      </div>
      {showDetail && error.detail && (
        <pre className="mt-2 ml-6 max-h-24 overflow-auto rounded bg-black/40 p-2 text-[11px] whitespace-pre-wrap text-rose-200 select-text">
          {error.detail}
        </pre>
      )}
    </div>
  );
}
