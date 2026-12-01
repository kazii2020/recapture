// Feedback-এর ছবি দেখানোর অংশ, অ্যাপ আর admin portal দুটোতেই একই।
// এখানে অ্যাপের store বা ভাষার ফাইল আনা যাবে না (portal আলাদা অ্যাপ), তাই লেখাগুলো props-এ আসে।

import { useEffect, useRef, useState } from "react";
import type { AttachmentRef, PendingAttachment } from "../lib/attachments";
import { CloseIcon, PaperclipIcon } from "./Icons";

/** ফাইল বেছে নেওয়ার বোতাম */
export function AttachButton({
  onFiles,
  disabled,
  label,
  className = "",
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={disabled}
        title={label}
        aria-label={label}
        className={`flex shrink-0 items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-800 hover:text-white disabled:opacity-40 ${className}`}
      >
        <PaperclipIcon className="h-[18px] w-[18px]" />
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}

/** পাঠানোর আগের ছবিগুলো, প্রতিটায় সরানোর বোতাম */
export function PendingStrip({
  items,
  busy,
  onRemove,
  removeLabel,
}: {
  items: PendingAttachment[];
  busy: boolean;
  onRemove: (id: string) => void;
  removeLabel: string;
}) {
  if (!items.length && !busy) return null;
  return (
    <div className="flex items-center gap-2">
      {items.map((a) => (
        <div key={a.id} className="group relative">
          <img src={a.data} alt={a.name} className="h-14 w-14 rounded-lg border border-slate-700 object-cover" />
          <button
            type="button"
            onClick={() => onRemove(a.id)}
            title={removeLabel}
            aria-label={removeLabel}
            className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-950 text-slate-300 ring-1 ring-slate-700 hover:text-white"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </div>
      ))}
      {busy && <div className="h-14 w-14 animate-pulse rounded-lg bg-slate-800" />}
    </div>
  );
}

/** বার্তার ছবিগুলো: দরকার হলে তখনই নামানো হয়; চাপলে বড় করে দেখা যায় */
export function MessageImages({
  refs,
  load,
  alignEnd,
  failedLabel,
  closeLabel,
}: {
  refs: AttachmentRef[] | undefined;
  load: (ref: AttachmentRef) => Promise<string>;
  alignEnd: boolean;
  failedLabel: string;
  closeLabel: string;
}) {
  const [open, setOpen] = useState<{ src: string; name: string } | null>(null);
  if (!refs?.length) return null;
  return (
    <div className={`mt-1.5 flex flex-wrap gap-1.5 ${alignEnd ? "justify-end" : ""}`}>
      {refs.map((r) => (
        <Thumb key={r.id} ref_={r} load={load} failedLabel={failedLabel} onOpen={(src) => setOpen({ src, name: r.name })} />
      ))}
      {open && <Lightbox src={open.src} name={open.name} onClose={() => setOpen(null)} closeLabel={closeLabel} />}
    </div>
  );
}

function Thumb({
  ref_,
  load,
  failedLabel,
  onOpen,
}: {
  ref_: AttachmentRef;
  load: (ref: AttachmentRef) => Promise<string>;
  failedLabel: string;
  onOpen: (src: string) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    load(ref_)
      .then((s) => alive && setSrc(s))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [ref_, load]);

  // আসল অনুপাত রেখে, উচ্চতা ১১২px
  const width = Math.round(Math.min(220, Math.max(64, (112 * ref_.w) / Math.max(1, ref_.h))));
  if (failed) {
    return (
      <div style={{ width }} className="flex h-28 items-center justify-center rounded-xl border border-slate-700 px-2 text-center text-xs text-slate-500">
        {failedLabel}
      </div>
    );
  }
  if (!src) return <div style={{ width }} className="h-28 animate-pulse rounded-xl bg-slate-800" />;
  return (
    <button type="button" onClick={() => onOpen(src)} title={ref_.name} className="overflow-hidden rounded-xl border border-slate-700 transition hover:border-slate-500">
      <img src={src} alt={ref_.name} style={{ width }} className="h-28 object-cover" />
    </button>
  );
}

/** ছবি পুরো মাপে (জানালার ভেতরে যতটা আঁটে) */
export function Lightbox({ src, name, onClose, closeLabel }: { src: string; name: string; onClose: () => void; closeLabel: string }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    // capture: পেছনের প্যানেলও Escape-এ বন্ধ না হয়ে যায়
    document.addEventListener("keydown", esc, true);
    return () => document.removeEventListener("keydown", esc, true);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={name}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <img src={src} alt={name} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
      <button
        type="button"
        onClick={onClose}
        title={closeLabel}
        aria-label={closeLabel}
        className="absolute top-4 right-4 rounded-full bg-slate-900/80 p-2 text-slate-200 hover:bg-slate-800 hover:text-white"
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/** ছবি যোগ করার state: বেছে নেওয়া/পেস্ট করা ফাইল ছোট করে তালিকায় রাখা */
export function usePendingAttachments(
  prepare: (file: File) => Promise<PendingAttachment>,
  max: number,
  onError: (code: string) => void,
) {
  const [items, setItems] = useState<PendingAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const add = async (files: File[]) => {
    const room = max - items.length;
    if (room <= 0) return onError("attachment_limit");
    if (files.length > room) onError("attachment_limit");
    setBusy(true);
    try {
      for (const f of files.slice(0, room)) {
        try {
          const a = await prepare(f);
          setItems((prev) => (prev.length < max ? [...prev, a] : prev));
        } catch (e) {
          onError((e as { code?: string }).code ?? "attachment_failed");
        }
      }
    } finally {
      setBusy(false);
    }
  };
  return {
    items,
    busy,
    add,
    remove: (id: string) => setItems((prev) => prev.filter((a) => a.id !== id)),
    clear: () => setItems([]),
  };
}
