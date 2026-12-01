import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import { RefreshIcon } from "./Icons";
import { Spinner } from "./Spinner";

/**
 * নতুন ভার্সন এলে হেডারের নিচে পাতলা banner। "আপডেট করে রিস্টার্ট" চাপলে নামিয়ে ইনস্টল
 * করে অ্যাপ নতুন ভার্সনে খোলে। রেকর্ডিং চলার সময় দেখানো হয় না (store চেকই করে না)।
 */
export function UpdateBanner() {
  const update = useApp((s) => s.update);
  const state = useApp((s) => s.updateState);
  const progress = useApp((s) => s.updateProgress);
  const install = useApp((s) => s.installUpdate);
  const dismiss = useApp((s) => s.dismissUpdate);
  const setChangelogOpen = useApp((s) => s.setChangelogOpen);
  if (!update) return null;

  const downloading = state === "downloading";
  const percent = progress === null ? null : Math.round(progress * 100);

  return (
    <div className="flex items-center gap-3 border-b border-sky-900/60 bg-sky-950/50 px-5 py-2 text-sm">
      <RefreshIcon className="h-4 w-4 shrink-0 text-sky-300" />
      <span className="min-w-0 flex-1 truncate text-sky-100">
        {downloading
          ? percent === null
            ? t.update.installing
            : `${t.update.downloading} ${num(`${percent}%`)}`
          : t.update.available(num(update.version))}
      </span>
      {downloading ? (
        <Spinner className="h-4 w-4 border-2" />
      ) : (
        <>
          {update.notes && (
            <button
              onClick={() => setChangelogOpen(true)}
              className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-sky-200 underline-offset-2 transition hover:bg-sky-900/60 hover:text-white hover:underline"
            >
              {t.update.whatsNew}
            </button>
          )}
          <button
            onClick={() => void install()}
            className="shrink-0 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-sky-500"
          >
            {t.update.install}
          </button>
          <button
            onClick={dismiss}
            className="shrink-0 rounded-lg px-2 py-1 text-xs text-sky-300 transition hover:bg-sky-900/60 hover:text-white"
          >
            {t.update.later}
          </button>
        </>
      )}
    </div>
  );
}
