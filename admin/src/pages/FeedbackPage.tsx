import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SendIcon, TrashIcon } from "../../../src/components/Icons";
import { AttachButton, MessageImages, PendingStrip, usePendingAttachments } from "../../../src/components/Attachments";
import { imagesFromPaste, MAX_ATTACHMENTS, prepareAttachment, type AttachmentRef } from "../../../src/lib/attachments";
import {
  deleteFeedback,
  errorText,
  loadAttachment,
  markAdminRead,
  replyAsAdmin,
  setFeedbackStatus,
  watchMessages,
  type Feedback,
  type FeedbackStatus,
  type Me,
  type Message,
} from "../firebase";
import { SearchIcon } from "../icons";
import { ago, Avatar, Badge, Button, dateTime, Empty, ErrorNote, Input, useConfirm } from "../ui";

type Filter = "all" | "unread" | FeedbackStatus;

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "open", label: "Open" },
  { key: "answered", label: "Replied" },
  { key: "closed", label: "Closed" },
];

const CATEGORY: Record<string, { label: string; tone: "rose" | "violet" | "sky" | "slate" }> = {
  bug: { label: "Bug", tone: "rose" },
  idea: { label: "Idea", tone: "violet" },
  question: { label: "Question", tone: "sky" },
  other: { label: "Other", tone: "slate" },
};

export function StatusBadge({ status }: { status: FeedbackStatus }) {
  if (status === "answered") return <Badge tone="emerald">Replied</Badge>;
  if (status === "closed") return <Badge>Closed</Badge>;
  return <Badge tone="amber">Open</Badge>;
}

export function FeedbackPage({ me, items }: { me: Me; items: Feedback[] | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (items ?? []).filter((f) => {
      if (filter === "unread" && !f.adminUnread) return false;
      if (filter !== "all" && filter !== "unread" && f.status !== filter) return false;
      if (!q) return true;
      return [f.name, f.email, f.message].some((s) => s?.toLowerCase().includes(q));
    });
  }, [items, filter, search]);

  const selected = items?.find((f) => f.id === selectedId) ?? null;

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex w-96 shrink-0 flex-col border-r border-slate-900">
        <div className="space-y-3 border-b border-slate-900 p-4">
          <h1 className="text-lg font-semibold">Feedback</h1>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email or message"
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  filter === f.key ? "bg-slate-700 text-white" : "text-slate-400 hover:bg-slate-900 hover:text-white"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {items === null ? (
            <Empty title="Loading…" />
          ) : visible.length === 0 ? (
            <Empty title="No feedback here" hint="New feedback from the app shows up instantly." />
          ) : (
            <ul>
              {visible.map((f) => (
                <li key={f.id}>
                  <button
                    onClick={() => setSelectedId(f.id)}
                    className={`flex w-full gap-3 border-b border-slate-900 px-4 py-3 text-left transition ${
                      selectedId === f.id ? "bg-slate-800/70" : "hover:bg-slate-900"
                    }`}
                  >
                    <Avatar name={f.name} photoUrl={f.photoUrl} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`truncate text-sm ${f.adminUnread ? "font-semibold text-white" : "text-slate-200"}`}>
                          {f.name || f.email}
                        </span>
                        <span className="ml-auto shrink-0 text-xs text-slate-500">{ago(f.updatedAt)}</span>
                      </div>
                      <p className={`mt-0.5 truncate text-sm ${f.adminUnread ? "text-slate-200" : "text-slate-500"}`}>
                        {f.message}
                      </p>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Badge tone={CATEGORY[f.category]?.tone}>{CATEGORY[f.category]?.label ?? f.category}</Badge>
                        <StatusBadge status={f.status} />
                        {f.adminUnread && <span className="ml-auto h-2 w-2 rounded-full bg-rose-500" />}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {selected ? (
        <Conversation key={selected.id} me={me} item={selected} onDeleted={() => setSelectedId(null)} />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <Empty title="Select a conversation" hint="Replies you send appear in the user's Recapture app." />
        </div>
      )}
    </div>
  );
}

function Conversation({ me, item, onDeleted }: { me: Me; item: Feedback; onDeleted: () => void }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // বার্তার তালিকাটাই শুধু স্ক্রল হবে। scrollIntoView() বাইরের overflow:hidden কন্টেইনারকেও
  // সরিয়ে দেয়, তাতে পুরো পাতা স্ক্রিনের বাইরে চলে গিয়ে ফাঁকা দেখায়
  const list = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();
  const images = usePendingAttachments((f) => prepareAttachment(f, f.name), MAX_ATTACHMENTS, (code) =>
    setError(ATTACHMENT_ERRORS[code] ?? "Couldn't attach that image."),
  );
  const loadImage = useCallback((r: AttachmentRef) => loadAttachment(item.id, r), [item.id]);

  useEffect(() => watchMessages(item.id, setMessages, (e) => setError(errorText(e))), [item.id]);
  useEffect(() => {
    if (item.adminUnread) void markAdminRead(item.id).catch(() => {});
  }, [item.id, item.adminUnread]);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async () => {
    const text = reply.trim();
    if ((!text && !images.items.length) || sending || images.busy) return;
    setSending(true);
    setError(null);
    try {
      await replyAsAdmin(me, item.id, text, images.items);
      setReply("");
      images.clear();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  const changeStatus = async (status: FeedbackStatus) => {
    try {
      await setFeedbackStatus(item.id, status);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <header className="flex items-start gap-3 border-b border-slate-900 px-5 py-4">
        <Avatar name={item.name} photoUrl={item.photoUrl} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{item.name || item.email}</span>
            <Badge tone={CATEGORY[item.category]?.tone}>{CATEGORY[item.category]?.label}</Badge>
            <StatusBadge status={item.status} />
          </div>
          <div className="mt-0.5 truncate text-sm text-slate-400">{item.email}</div>
          <div className="mt-1 text-xs text-slate-500">
            {dateTime(item.createdAt)}
            {item.appVersion && ` · v${item.appVersion}`}
            {item.computerName && ` · ${item.computerName}`}
            {item.platform && ` · ${item.platform}`}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {item.status === "closed" ? (
            <Button onClick={() => void changeStatus("open")}>Reopen</Button>
          ) : (
            <Button onClick={() => void changeStatus("closed")}>Close</Button>
          )}
          <Button
            kind="danger"
            aria-label="Delete conversation"
            onClick={() =>
              confirm.ask(
                "Delete this conversation?",
                <p>The feedback and all replies will be deleted for everyone, including the user. This can't be undone.</p>,
                "Delete",
                async () => {
                  await deleteFeedback(item.id);
                  onDeleted();
                },
              )
            }
          >
            <TrashIcon />
          </Button>
        </div>
      </header>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {messages === null ? (
          <Empty title="Loading…" />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            {messages.map((m) => (
              <div key={m.id} className={`flex flex-col ${m.from === "admin" ? "items-end" : "items-start"}`}>
                {m.text && (
                  <div
                    className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                      m.from === "admin"
                        ? "rounded-br-md bg-rose-600/90 text-white"
                        : "rounded-bl-md border border-slate-800 bg-slate-900 text-slate-100"
                    }`}
                  >
                    {m.text}
                  </div>
                )}
                <MessageImages
                  refs={m.attachments}
                  load={loadImage}
                  alignEnd={m.from === "admin"}
                  failedLabel="Image unavailable"
                  closeLabel="Close"
                />
                <span className="mt-1 px-1 text-xs text-slate-500">
                  {m.from === "admin" ? `${m.authorName} (team)` : m.authorName} · {dateTime(m.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-slate-900 p-4">
        <div className="mx-auto max-w-3xl space-y-2">
          <ErrorNote text={error} />
          <PendingStrip items={images.items} busy={images.busy} onRemove={images.remove} removeLabel="Remove image" />
          <div className="flex items-end gap-2">
            <AttachButton
              onFiles={(f) => void images.add(f)}
              disabled={sending || images.items.length >= MAX_ATTACHMENTS}
              label="Attach an image (or paste one with Ctrl+V)"
              className="h-11 w-11 border border-slate-800"
            />
            <textarea
              value={reply}
              rows={3}
              maxLength={4000}
              onChange={(e) => setReply(e.target.value)}
              onPaste={(e) => {
                const files = imagesFromPaste(e);
                if (!files.length) return;
                e.preventDefault();
                void images.add(files);
              }}
              onKeyDown={(e) => {
                // Enter = পাঠাও, Shift+Enter = নতুন লাইন (বাংলা IME-তে অক্ষর বসানোর সময় Enter বাদ)
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder="Write a reply… It appears in the user's app. (Enter to send, Shift+Enter for a new line)"
              className="flex-1 resize-none rounded-xl border border-slate-800 bg-slate-950 p-3 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-slate-600"
            />
            <Button kind="primary" className="h-11 px-4" disabled={(!reply.trim() && !images.items.length) || sending || images.busy}
              onClick={() => void send()}>
              <SendIcon /> {sending ? "Sending…" : "Reply"}
            </Button>
          </div>
        </div>
      </div>
      {confirm.dialog}
    </section>
  );
}

const ATTACHMENT_ERRORS: Record<string, string> = {
  attachment_not_image: "Only images can be attached.",
  attachment_too_large: "That image is too large to send. Try a smaller one.",
  attachment_limit: "You can attach up to 3 images per message.",
};
