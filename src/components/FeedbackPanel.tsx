import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useApp } from "../store/app";
import { LOCALE, t } from "../locales";
import { auth, toAppError } from "../lib/recorder";
import {
  MAX_FEEDBACK_LENGTH,
  loadAttachment,
  markRead,
  myFeedback,
  replyFeedback,
  sendFeedback,
  threadMessages,
  type FeedbackCategory,
  type FeedbackMessage,
  type FeedbackThread,
} from "../lib/feedback";
import type { AppError } from "../lib/types";
import { BackIcon, CloseIcon, MessageIcon, PlusIcon, SendIcon } from "./Icons";
import { imagesFromPaste, MAX_ATTACHMENTS, prepareAttachment, type AttachmentRef } from "../lib/attachments";
import { AttachButton, MessageImages, PendingStrip, usePendingAttachments } from "./Attachments";

/** বেছে নেওয়া বা পেস্ট করা ছবি ছোট করে রাখা; ভুল হলে প্যানেলের উপরে দেখায় */
function useImages(onError: (e: AppError | null) => void) {
  return usePendingAttachments(
    (f) => prepareAttachment(f, f.name),
    MAX_ATTACHMENTS,
    (code) => onError({ code, detail: "" }),
  );
}

/** textarea-য় Ctrl+V: ছবি থাকলে সেটা যোগ হয়, লেখা থাকলে স্বাভাবিক পেস্ট */
function pasteImages(e: React.ClipboardEvent, add: (files: File[]) => Promise<void>) {
  const files = imagesFromPaste(e);
  if (!files.length) return;
  e.preventDefault();
  void add(files);
}

const CATEGORIES: FeedbackCategory[] = ["bug", "idea", "question", "other"];

/** হেডারের বাটন: admin নতুন উত্তর দিলে লাল বিন্দু */
export function FeedbackButton() {
  const account = useApp((s) => s.account);
  const unread = useApp((s) => s.feedbackUnread);
  const setOpen = useApp((s) => s.setFeedbackOpen);
  if (!account) return null;

  return (
    <button
      onClick={() => setOpen(true)}
      className="relative flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-300 transition hover:bg-slate-800 hover:text-white"
      title={unread > 0 ? t.feedback.newReply : t.feedback.button}
    >
      <MessageIcon className="h-4 w-4" />
      {t.feedback.button}
      {unread > 0 && (
        <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-slate-950" />
      )}
    </button>
  );
}

type View = { kind: "list" } | { kind: "new" } | { kind: "thread"; thread: FeedbackThread };

/** Feedback পাঠানো, আগের feedback আর admin-এর উত্তর দেখা */
export function FeedbackPanel() {
  const open = useApp((s) => s.feedbackOpen);
  const setOpen = useApp((s) => s.setFeedbackOpen);
  const account = useApp((s) => s.account);
  const [view, setView] = useState<View>({ kind: "list" });
  const [threads, setThreads] = useState<FeedbackThread[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  const load = useCallback(async () => {
    if (!account) return;
    setError(null);
    try {
      setThreads(await myFeedback(account.uid));
    } catch (e) {
      setError(toAppError(e));
      setThreads((prev) => prev ?? []);
    }
  }, [account]);

  useEffect(() => {
    if (!open) return;
    setView({ kind: "list" });
    void load();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, load, setOpen]);

  if (!open || !account) return null;

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feedback-title"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div className="flex h-full max-h-[520px] w-full max-w-xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          {view.kind !== "list" && (
            <button
              onClick={() => {
                setView({ kind: "list" });
                void load();
              }}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label={t.feedback.back}
            >
              <BackIcon />
            </button>
          )}
          <h2 id="feedback-title" className="font-semibold">
            {view.kind === "new" ? t.feedback.newTitle : t.feedback.title}
          </h2>
          <button
            onClick={() => setOpen(false)}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.feedback.close}
          >
            <CloseIcon />
          </button>
        </div>

        {error && (
          <p className="mx-4 mt-3 rounded-xl border border-rose-900 bg-rose-950/50 p-2.5 text-sm text-rose-200">
            {feedbackError(error)}
          </p>
        )}

        {view.kind === "list" && (
          <ThreadList
            threads={threads}
            onNew={() => {
              setError(null);
              setView({ kind: "new" });
            }}
            onOpen={(thread) => {
              setError(null);
              setView({ kind: "thread", thread });
            }}
          />
        )}
        {view.kind === "new" && (
          <NewFeedback
            onSent={async () => {
              await load();
              setView({ kind: "list" });
            }}
            onError={setError}
          />
        )}
        {view.kind === "thread" && <Thread thread={view.thread} onError={setError} />}
      </div>
    </div>
  );
}

function ThreadList({
  threads,
  onNew,
  onOpen,
}: {
  threads: FeedbackThread[] | null;
  onNew: () => void;
  onOpen: (th: FeedbackThread) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {threads === null ? (
          <p className="py-10 text-center text-sm text-slate-500">{t.feedback.loading}</p>
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/15 text-rose-300">
              <MessageIcon className="h-6 w-6" />
            </div>
            <p className="mt-3 font-medium">{t.feedback.emptyTitle}</p>
            <p className="mt-1 text-sm leading-relaxed text-slate-400">{t.feedback.emptyHint}</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {threads.map((th) => (
              <li key={th.id}>
                <button
                  onClick={() => onOpen(th)}
                  className="flex w-full items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/40 p-3 text-left transition hover:border-slate-700 hover:bg-slate-800/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="rounded-md bg-slate-800 px-1.5 py-0.5 font-medium text-slate-300">
                        {t.feedback.categories[th.category]}
                      </span>
                      <StatusBadge thread={th} />
                      <span className="ml-auto text-slate-500">{when(th.updatedAt)}</span>
                    </div>
                    <p className="mt-1.5 truncate text-sm text-slate-200">{th.message}</p>
                  </div>
                  {th.userUnread && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-rose-500" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-slate-800 p-3">
        <button
          onClick={onNew}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 font-semibold transition hover:bg-rose-500"
        >
          <PlusIcon /> {t.feedback.new}
        </button>
      </div>
    </div>
  );
}

function StatusBadge({ thread }: { thread: FeedbackThread }) {
  const style =
    thread.status === "answered"
      ? "bg-emerald-500/15 text-emerald-300"
      : thread.status === "closed"
        ? "bg-slate-800 text-slate-400"
        : "bg-amber-500/15 text-amber-300";
  return <span className={`rounded-md px-1.5 py-0.5 ${style}`}>{t.feedback.status[thread.status]}</span>;
}

function NewFeedback({ onSent, onError }: { onSent: () => Promise<void>; onError: (e: AppError | null) => void }) {
  const account = useApp((s) => s.account);
  const [category, setCategory] = useState<FeedbackCategory>("idea");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const images = useImages(onError);
  const text = message.trim();

  const send = async () => {
    if (!account || !text || sending || images.busy) return;
    setSending(true);
    onError(null);
    try {
      const [appVersion, computerName] = await Promise.all([
        getVersion().catch(() => ""),
        auth.computerName().catch(() => ""),
      ]);
      await sendFeedback(account, { category, message: text, appVersion, computerName }, images.items);
      await onSent();
    } catch (e) {
      onError(toAppError(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
      <div>
        <p className="mb-1.5 text-xs font-semibold tracking-wide text-slate-400 uppercase">
          {t.feedback.about}
        </p>
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-950 p-1" role="radiogroup">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              role="radio"
              aria-checked={category === c}
              onClick={() => setCategory(c)}
              className={`rounded-lg py-1.5 text-sm font-medium transition ${
                category === c ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {t.feedback.categories[c]}
            </button>
          ))}
        </div>
      </div>
      <textarea
        autoFocus
        value={message}
        maxLength={MAX_FEEDBACK_LENGTH}
        onChange={(e) => setMessage(e.target.value)}
        onPaste={(e) => pasteImages(e, images.add)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
        }}
        placeholder={t.feedback.placeholder[category]}
        className="min-h-0 flex-1 resize-none rounded-xl border border-slate-800 bg-slate-950 p-3 text-sm leading-relaxed text-slate-100 outline-none placeholder:text-slate-600 focus:border-slate-600"
      />
      <PendingStrip items={images.items} busy={images.busy} onRemove={images.remove} removeLabel={t.feedback.removeImage} />
      <div className="flex items-center gap-3">
        <AttachButton
          onFiles={(f) => void images.add(f)}
          disabled={sending || images.items.length >= MAX_ATTACHMENTS}
          label={t.feedback.attach}
          className="h-10 w-10 border border-slate-800"
        />
        <p className="flex-1 text-xs leading-snug text-slate-500">{t.feedback.privacy}</p>
        <button
          onClick={() => void send()}
          disabled={!text || sending || images.busy}
          className="flex shrink-0 items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <SendIcon /> {sending ? t.feedback.sending : t.feedback.send}
        </button>
      </div>
    </div>
  );
}

function Thread({ thread, onError }: { thread: FeedbackThread; onError: (e: AppError | null) => void }) {
  const account = useApp((s) => s.account);
  const [messages, setMessages] = useState<FeedbackMessage[] | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const images = useImages(onError);
  const loadImage = useCallback((r: AttachmentRef) => loadAttachment(thread.id, r), [thread.id]);
  // বার্তার তালিকাটাই শুধু স্ক্রল হবে। scrollIntoView() বাইরের overflow:hidden কন্টেইনারকেও
  // সরিয়ে দেয়, তাতে পুরো পাতা স্ক্রিনের বাইরে চলে গিয়ে ফাঁকা দেখায়
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setMessages(await threadMessages(thread.id));
    } catch (e) {
      onError(toAppError(e));
    }
  }, [thread.id, onError]);

  useEffect(() => {
    void load();
    if (thread.userUnread) void markRead(thread.id).catch(() => {});
  }, [load, thread.id, thread.userUnread]);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async () => {
    const text = reply.trim();
    if (!account || (!text && !images.items.length) || sending || images.busy) return;
    setSending(true);
    onError(null);
    try {
      await replyFeedback(account, thread, text, images.items);
      setReply("");
      images.clear();
      await load();
    } catch (e) {
      onError(toAppError(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-4 pt-3 text-xs">
        <span className="rounded-md bg-slate-800 px-1.5 py-0.5 font-medium text-slate-300">
          {t.feedback.categories[thread.category]}
        </span>
        <StatusBadge thread={thread} />
        <span className="ml-auto text-slate-500">{when(thread.createdAt)}</span>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {messages === null ? (
          <p className="py-10 text-center text-sm text-slate-500">{t.feedback.loading}</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {messages.map((m) => (
              <div key={m.id} className={`flex flex-col ${m.from === "user" ? "items-end" : "items-start"}`}>
                {m.text && (
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                      m.from === "user"
                        ? "rounded-br-md bg-rose-600/90 text-white"
                        : "rounded-bl-md border border-slate-700 bg-slate-800 text-slate-100"
                    }`}
                  >
                    {m.text}
                  </div>
                )}
                <MessageImages
                  refs={m.attachments}
                  load={loadImage}
                  alignEnd={m.from === "user"}
                  failedLabel={t.feedback.imageFailed}
                  closeLabel={t.feedback.close}
                />
                <span className="mt-1 px-1 text-[11px] text-slate-500">
                  {m.from === "admin" ? t.feedback.team : t.feedback.you} · {when(m.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-2 border-t border-slate-800 p-3">
        <PendingStrip items={images.items} busy={images.busy} onRemove={images.remove} removeLabel={t.feedback.removeImage} />
      <div className="flex items-end gap-2">
        <AttachButton
          onFiles={(f) => void images.add(f)}
          disabled={sending || images.items.length >= MAX_ATTACHMENTS}
          label={t.feedback.attach}
          className="h-10 w-10"
        />
        <textarea
          value={reply}
          rows={2}
          maxLength={MAX_FEEDBACK_LENGTH}
          onChange={(e) => setReply(e.target.value)}
          onPaste={(e) => pasteImages(e, images.add)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t.feedback.replyPlaceholder}
          className="flex-1 resize-none rounded-xl border border-slate-800 bg-slate-950 p-2.5 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-slate-600"
        />
        <button
          onClick={() => void send()}
          disabled={(!reply.trim() && !images.items.length) || sending || images.busy}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 transition hover:bg-rose-500 disabled:opacity-50"
          aria-label={t.feedback.send}
        >
          <SendIcon />
        </button>
      </div>
      </div>
    </div>
  );
}

/** feedback-এর প্রসঙ্গে বোঝার মতো বার্তা ("সেটিংস" নয়) */
function feedbackError(e: AppError): string {
  if (e.code === "offline") return t.feedback.offline;
  if (e.code === "cloud_permission" || e.code === "cloud_failed") return t.feedback.unavailable;
  return t.errors.codes[e.code] ?? t.errors.codes.internal;
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(LOCALE === "bn" ? "bn-BD" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
