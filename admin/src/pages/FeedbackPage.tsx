import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageIcon, SendIcon, TrashIcon } from "../../../src/components/Icons";
import {
  AttachButton,
  MessageImages,
  PendingStrip,
  usePendingAttachments,
} from "../../../src/components/Attachments";
import {
  imagesFromPaste,
  MAX_ATTACHMENTS,
  prepareAttachment,
  type AttachmentRef,
} from "../../../src/lib/attachments";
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
import {
  ago,
  Avatar,
  Badge,
  Button,
  dateTime,
  Empty,
  ErrorNote,
  Input,
  Segmented,
  useConfirm,
} from "../ui";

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
      <section className="flex w-96 shrink-0 flex-col border-r border-line bg-surface">
        <div className="space-y-3 border-b border-line p-4">
          <div className="flex items-baseline gap-2">
            <h1 className="text-base font-semibold">Feedback</h1>
            <span className="text-xs text-faint">{visible.length} shown</span>
          </div>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-faint" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email or message"
              className="pl-9"
            />
          </div>
          <Segmented value={filter} options={FILTERS} onChange={setFilter} className="flex-wrap" />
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
                    className={`flex w-full gap-3 border-b border-line px-4 py-3 text-left transition ${
                      selectedId === f.id
                        ? "bg-rose-600/10 dark:bg-rose-500/10"
                        : "hover:bg-raised"
                    }`}
                  >
                    <Avatar name={f.name} photoUrl={f.photoUrl} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`truncate text-sm ${f.adminUnread ? "font-semibold text-ink" : "text-ink"}`}
                        >
                          {f.name || f.email}
                        </span>
                        <span className="ml-auto shrink-0 text-xs text-faint">
                          {ago(f.updatedAt)}
                        </span>
                      </div>
                      <p
                        className={`mt-0.5 truncate text-sm ${f.adminUnread ? "text-muted" : "text-faint"}`}
                      >
                        {f.message}
                      </p>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Badge tone={CATEGORY[f.category]?.tone}>
                          {CATEGORY[f.category]?.label ?? f.category}
                        </Badge>
                        <StatusBadge status={f.status} />
                        {f.adminUnread && (
                          <span className="ml-auto h-2 w-2 rounded-full bg-rose-500" />
                        )}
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
        <div className="flex flex-1 items-center justify-center bg-bg">
          <Empty
            icon={<MessageIcon className="h-5 w-5" />}
            title="Select a conversation"
            hint="Replies you send appear straight away in the user's Recapture app."
          />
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

  const canSend = (!!reply.trim() || images.items.length > 0) && !sending && !images.busy;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await replyAsAdmin(me, item.id, reply.trim(), images.items);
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
    <section className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex items-start gap-3 border-b border-line bg-surface px-5 py-3.5">
        <Avatar name={item.name} photoUrl={item.photoUrl} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{item.name || item.email}</span>
            <Badge tone={CATEGORY[item.category]?.tone}>{CATEGORY[item.category]?.label}</Badge>
            <StatusBadge status={item.status} />
          </div>
          <div className="mt-0.5 truncate text-sm text-muted">{item.email}</div>
          <div className="mt-1 text-xs text-faint">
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
            title="Delete conversation"
            onClick={() =>
              confirm.ask(
                "Delete this conversation?",
                <p>
                  The feedback and all replies will be deleted for everyone, including the user.
                  This can't be undone.
                </p>,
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
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {messages.map((m) => {
              const mine = m.from === "admin";
              return (
                <div key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                  <span className="mb-1 px-1 text-xs font-medium text-faint">
                    {mine ? `${m.authorName} · team` : m.authorName}
                  </span>
                  {m.text && (
                    <div
                      className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                        mine
                          ? "rounded-br-md bg-rose-600 text-white"
                          : "rounded-bl-md border border-line bg-surface text-ink shadow-sm"
                      }`}
                    >
                      {m.text}
                    </div>
                  )}
                  <MessageImages
                    refs={m.attachments}
                    load={loadImage}
                    alignEnd={mine}
                    failedLabel="Image unavailable"
                    closeLabel="Close"
                  />
                  <span className="mt-1 px-1 text-xs text-faint">{dateTime(m.createdAt)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ReplyComposer
        value={reply}
        onChange={setReply}
        onSend={() => void send()}
        canSend={canSend}
        sending={sending}
        images={images}
        error={error}
        personName={item.name}
      />
      {confirm.dialog}
    </section>
  );
}

/**
 * উত্তর লেখার জায়গা। আগে এটা পেছনের রঙের সাথে মিশে যেত বলে বোঝাই যেত না যে এখানে লিখতে
 * হবে — তাই এখন একটা আলাদা কার্ড: নিজের পটভূমি, বর্ডার, আর focus করলে রঙিন রিং।
 * ছবি জোড়ার বোতাম আর "Reply" দুটোই বাক্সের ভেতরে, নিচে ছোট করে শর্টকাটের কথা লেখা।
 */
export function ReplyComposer({
  value,
  onChange,
  onSend,
  canSend,
  sending,
  images,
  error,
  personName,
}: {
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  canSend: boolean;
  sending: boolean;
  images: ReturnType<typeof usePendingAttachments>;
  error: string | null;
  personName?: string;
}) {
  return (
    <div className="border-t border-line bg-surface px-5 py-3">
      <div className="mx-auto max-w-3xl space-y-2">
        <ErrorNote text={error} />
        <PendingStrip
          items={images.items}
          busy={images.busy}
          onRemove={images.remove}
          removeLabel="Remove image"
        />
        <div className="rounded-2xl border border-line bg-bg transition focus-within:border-rose-500/60 focus-within:ring-2 focus-within:ring-rose-500/15">
          <label htmlFor="reply-box" className="sr-only">
            Write a reply
          </label>
          <textarea
            id="reply-box"
            value={value}
            rows={2}
            maxLength={4000}
            onChange={(e) => onChange(e.target.value)}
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
                onSend();
              }
            }}
            placeholder="Write a reply to this person…"
            className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-sm text-ink outline-none placeholder:text-faint"
          />
          <div className="flex items-center gap-2 px-2 pb-2">
            <AttachButton
              onFiles={(f) => void images.add(f)}
              disabled={sending || images.items.length >= MAX_ATTACHMENTS}
              label="Attach an image"
              className="h-9 w-9 rounded-lg text-muted hover:bg-raised hover:text-ink"
            />
            <p className="hidden text-xs text-faint sm:block">
              Enter to send · Shift+Enter for a new line · Ctrl+V to paste an image
            </p>
            <Button kind="primary" className="ml-auto h-9 px-4" disabled={!canSend} onClick={onSend}>
              <SendIcon /> {sending ? "Sending…" : "Reply"}
            </Button>
          </div>
        </div>
        <p className="text-center text-xs text-faint">
          Your reply appears in {personName || "this person"}'s Recapture app.
        </p>
      </div>
    </div>
  );
}

const ATTACHMENT_ERRORS: Record<string, string> = {
  attachment_not_image: "Only images can be attached.",
  attachment_too_large: "That image is too large to send. Try a smaller one.",
  attachment_limit: "You can attach up to 3 images per message.",
};
