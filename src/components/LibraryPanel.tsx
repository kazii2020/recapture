import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { formatBytes, formatDate, formatDuration, num } from "../lib/format";
import { recorder, toAppError } from "../lib/recorder";
import {
  createInfoLoader,
  library,
  type RecordingFile,
  type RecordingInfo,
} from "../lib/library";
import type { AppError } from "../lib/types";
import {
  BackIcon,
  CloseIcon,
  FilmIcon,
  FolderIcon,
  PlayIcon,
  TrashIcon,
} from "./Icons";
import { Spinner } from "./Spinner";

type View = { kind: "list" } | { kind: "item"; path: string };

/** হেডারের বাটন: আগের রেকর্ডিংগুলো */
export function LibraryButton() {
  const open = useApp((s) => s.setLibraryOpen);
  const account = useApp((s) => s.account);
  const phase = useApp((s) => s.phase);
  const busy = phase !== "ready" && phase !== "done" && phase !== "review";
  if (!account) return null;

  return (
    <button
      onClick={() => open(true)}
      disabled={busy}
      title={busy ? t.library.busy : t.library.title}
      className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
    >
      <FilmIcon className="h-4 w-4" />
      {t.library.button}
    </button>
  );
}

/**
 * লাইব্রেরি: সেভ ফোল্ডারের সব রেকর্ডিং। তালিকা সাথে সাথে আসে (ভিডিও পড়া হয় না);
 * থাম্বনেইল আর দৈর্ঘ্য পেছনে একটা একটা করে আসে আর ডিস্কে জমা থাকে।
 */
export function LibraryPanel() {
  const open = useApp((s) => s.libraryOpen);
  const setOpen = useApp((s) => s.setLibraryOpen);
  const outputDir = useApp((s) => s.device.outputDir);
  const resultPath = useApp((s) => s.result?.path);
  const [files, setFiles] = useState<RecordingFile[] | null>(null);
  const [infos, setInfos] = useState<Record<string, RecordingInfo>>({});
  const [view, setView] = useState<View>({ kind: "list" });
  const [error, setError] = useState<AppError | null>(null);

  const load = useCallback(async () => {
    if (!outputDir) return;
    setError(null);
    try {
      setFiles(await library.list(outputDir));
    } catch (e) {
      setError(toAppError(e));
      setFiles((prev) => prev ?? []);
    }
  }, [outputDir]);

  // প্যানেল খোলা থাকলেই থাম্বনেইল আনা হয়; বন্ধ করলে বাকিটা থেমে যায়
  const loader = useMemo(
    () => createInfoLoader((path, info) => setInfos((prev) => ({ ...prev, [path]: info }))),
    [],
  );
  useEffect(() => () => loader.stop(), [loader]);

  useEffect(() => {
    if (!open) return;
    setView({ kind: "list" });
    void load();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, load, setOpen]);

  useEffect(() => {
    if (open && files?.length) loader.request(files.map((f) => f.path));
  }, [open, files, loader]);

  if (!open) return null;

  const current = view.kind === "item" ? files?.find((f) => f.path === view.path) : undefined;

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="library-title"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div className="flex h-full max-h-[520px] w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          {current && (
            <button
              onClick={() => setView({ kind: "list" })}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label={t.library.back}
            >
              <BackIcon />
            </button>
          )}
          <h2 id="library-title" className="min-w-0 truncate font-semibold">
            {current ? current.name : t.library.title}
          </h2>
          {!current && files && (
            <span className="shrink-0 text-xs text-slate-500">{num(files.length)}</span>
          )}
          <button
            onClick={() => setOpen(false)}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.library.close}
          >
            <CloseIcon />
          </button>
        </div>

        {error && (
          <p className="mx-4 mt-3 rounded-xl border border-rose-900 bg-rose-950/50 p-2.5 text-sm text-rose-200">
            {t.errors.codes[error.code] ?? t.library.failed}
          </p>
        )}

        {current ? (
          <Detail
            file={current}
            info={infos[current.path]}
            onError={setError}
            onChanged={async (nextPath) => {
              await load();
              if (nextPath) {
                setView({ kind: "item", path: nextPath });
                loader.request([nextPath]);
              } else {
                setView({ kind: "list" });
              }
            }}
          />
        ) : (
          <List
            files={files}
            infos={infos}
            latest={resultPath}
            onOpen={(path) => setView({ kind: "item", path })}
          />
        )}

        {!current && (
          <div className="flex items-center gap-2 border-t border-slate-800 px-4 py-2.5">
            <FolderIcon className="h-4 w-4 shrink-0 text-slate-500" />
            <span className="min-w-0 flex-1 truncate text-xs text-slate-500" title={outputDir ?? ""}>
              {outputDir}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function List({
  files,
  infos,
  latest,
  onOpen,
}: {
  files: RecordingFile[] | null;
  infos: Record<string, RecordingInfo>;
  latest?: string;
  onOpen: (path: string) => void;
}) {
  if (!files) {
    return <p className="p-6 text-center text-sm text-slate-500">{t.library.loading}</p>;
  }
  if (!files.length) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <FilmIcon className="h-8 w-8 text-slate-700" />
        <p className="text-sm text-slate-400">{t.library.empty}</p>
        <p className="text-xs text-slate-600">{t.library.emptyHint}</p>
      </div>
    );
  }
  return (
    <ul className="flex min-h-0 flex-1 flex-col divide-y divide-slate-800 overflow-y-auto">
      {files.map((f) => {
        const info = infos[f.path];
        return (
          <li key={f.path}>
            <button
              onClick={() => onOpen(f.path)}
              className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-slate-800/60"
            >
              <Thumb src={info?.thumb ?? null} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="min-w-0 truncate text-sm font-medium text-slate-100">
                    {f.name}
                  </span>
                  {f.path === latest && (
                    <span className="shrink-0 rounded-full bg-rose-500/20 px-1.5 py-px text-[10px] font-medium text-rose-300">
                      {t.library.justNow}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block truncate text-xs text-slate-500">
                  {info?.durationMs ? `${formatDuration(info.durationMs)} · ` : ""}
                  {formatBytes(f.sizeBytes)} · {formatDate(f.modifiedMs)}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** থাম্বনেইল; এখনো তৈরি না হলে ফিল্মের আইকন */
function Thumb({ src }: { src: string | null }) {
  return (
    <span className="flex h-[45px] w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-950">
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : (
        <FilmIcon className="h-4 w-4 text-slate-700" />
      )}
    </span>
  );
}

/** একটা রেকর্ডিং: অ্যাপের ভেতরেই চালিয়ে দেখা, নাম বদলানো, ফোল্ডার খোলা, মুছে ফেলা */
function Detail({
  file,
  info,
  onError,
  onChanged,
}: {
  file: RecordingFile;
  info?: RecordingInfo;
  onError: (e: AppError | null) => void;
  onChanged: (nextPath: string | null) => Promise<void>;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [name, setName] = useState(file.name);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    setName(file.name);
    setConfirming(false);
    let alive = true;
    setSrc(null);
    library
      .previewUrl(file.path)
      .then((url) => alive && setSrc(url))
      .catch((e) => alive && onError(toAppError(e)));
    return () => {
      alive = false;
    };
  }, [file.path, file.name, onError]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    onError(null);
    try {
      await fn();
    } catch (e) {
      onError(toAppError(e));
    } finally {
      setBusy(false);
    }
  };

  const rename = () =>
    run(async () => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === file.name) return;
      const next = await library.rename(file.path, trimmed);
      await onChanged(next);
    });

  const remove = () =>
    run(async () => {
      // চালানো থামানো দরকার, নইলে ফাইলটা অ্যাপের হাতে আটকে থাকে
      videoRef.current?.pause();
      setSrc(null);
      await library.delete(file.path);
      await onChanged(null);
    });

  const changed = name.trim() !== file.name && !!name.trim();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex aspect-video max-h-[240px] items-center justify-center overflow-hidden rounded-xl bg-black">
        {src ? (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video ref={videoRef} src={src} controls className="h-full w-full" />
        ) : (
          <span className="text-xs text-slate-600">{t.library.loading}</span>
        )}
      </div>

      <div className="flex items-center gap-2 text-xs text-slate-500">
        {info?.durationMs ? <span>{formatDuration(info.durationMs)}</span> : null}
        <span>{formatBytes(file.sizeBytes)}</span>
        {info?.width && info?.height && <span>{num(`${info.width}×${info.height}`)}</span>}
        <span>{formatDate(file.modifiedMs)}</span>
      </div>

      <div className="flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && changed && void rename()}
          disabled={busy}
          aria-label={t.library.name}
          className="min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-slate-600"
        />
        <button
          onClick={() => void rename()}
          disabled={!changed || busy}
          className="shrink-0 rounded-xl bg-slate-800 px-3 py-2 text-sm font-medium transition hover:bg-slate-700 disabled:opacity-50"
        >
          {t.library.rename}
        </button>
      </div>

      <div className="mt-auto grid grid-cols-3 gap-2 pt-1">
        <button
          onClick={() => void run(() => recorder.open(file.path))}
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 py-2.5 text-sm font-medium transition hover:bg-slate-700 disabled:opacity-50"
        >
          <PlayIcon /> {t.library.openPlayer}
        </button>
        <button
          onClick={() => void run(() => recorder.reveal(file.path))}
          disabled={busy}
          className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 py-2.5 text-sm font-medium transition hover:bg-slate-700 disabled:opacity-50"
        >
          <FolderIcon className="h-4 w-4" /> {t.library.reveal}
        </button>
        {confirming ? (
          <button
            onClick={() => void remove()}
            disabled={busy}
            className="flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold transition hover:bg-rose-500 disabled:opacity-50"
          >
            {busy ? <Spinner className="h-4 w-4 border-2" /> : <TrashIcon />} {t.library.deleteSure}
          </button>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            disabled={busy}
            className="flex items-center justify-center gap-2 rounded-xl bg-slate-800 py-2.5 text-sm font-medium text-slate-300 transition hover:bg-rose-950 hover:text-rose-200 disabled:opacity-50"
          >
            <TrashIcon /> {t.library.delete}
          </button>
        )}
      </div>
      <p className="text-[11px] leading-snug text-slate-600">
        {confirming ? t.library.deleteHint : t.library.recycleHint}
      </p>
    </div>
  );
}
