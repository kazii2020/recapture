import { useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, TrashIcon } from "../../../src/components/Icons";
import {
  blockUser,
  deleteUserData,
  errorText,
  isOwnerEmail,
  unblockUser,
  userDetails,
  type Blocked,
  type Feedback,
  type Me,
  type UserProfile,
} from "../firebase";
import { BanIcon, SearchIcon } from "../icons";
import { ago, Avatar, Badge, Button, dateTime, Empty, ErrorNote, Input, useConfirm } from "../ui";

type Filter = "all" | "active" | "blocked";

export function UsersPage({
  me,
  users,
  blocked,
  feedback,
}: {
  me: Me;
  users: UserProfile[] | null;
  blocked: Blocked[];
  feedback: Feedback[];
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const blockedMap = useMemo(() => new Map(blocked.map((b) => [b.uid, b])), [blocked]);

  const feedbackCount = useMemo(() => {
    const m = new Map<string, number>();
    feedback.forEach((f) => m.set(f.uid, (m.get(f.uid) ?? 0) + 1));
    return m;
  }, [feedback]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (users ?? [])
      .filter((u) => {
        const isBlocked = blockedMap.has(u.uid);
        if (filter === "active" && isBlocked) return false;
        if (filter === "blocked" && !isBlocked) return false;
        return !q || [u.name, u.email].some((s) => s?.toLowerCase().includes(q));
      })
      .sort((a, b) => (b.lastLoginAt ?? 0) - (a.lastLoginAt ?? 0));
  }, [users, search, filter, blockedMap]);

  // মুছে ফেলা (ডেটা নেই) কিন্তু block করা অ্যাকাউন্টও দেখানো, যাতে unblock করা যায়
  const orphanBlocked = blocked.filter((b) => !users?.some((u) => u.uid === b.uid));
  const selected =
    users?.find((u) => u.uid === selectedUid) ??
    (orphanBlocked.find((b) => b.uid === selectedUid)
      ? { uid: selectedUid!, email: blockedMap.get(selectedUid!)!.email, name: blockedMap.get(selectedUid!)!.email, photoUrl: null }
      : null);

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-900 p-4">
          <h1 className="text-lg font-semibold">Users</h1>
          <div className="flex gap-1">
            {(["all", "active", "blocked"] as Filter[]).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition ${
                  filter === f ? "bg-slate-700 text-white" : "text-slate-400 hover:bg-slate-900 hover:text-white"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-72">
            <SearchIcon className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or email" className="pl-9" />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {users === null ? (
            <Empty title="Loading…" />
          ) : visible.length === 0 && (filter !== "blocked" || orphanBlocked.length === 0) ? (
            <Empty title="No users found" />
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-950 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-2.5 font-medium">User</th>
                  <th className="px-4 py-2.5 font-medium">Joined</th>
                  <th className="px-4 py-2.5 font-medium">Last sign-in</th>
                  <th className="px-4 py-2.5 font-medium">Feedback</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((u) => (
                  <tr
                    key={u.uid}
                    onClick={() => setSelectedUid(u.uid)}
                    className={`cursor-pointer border-t border-slate-900 transition ${
                      selectedUid === u.uid ? "bg-slate-800/60" : "hover:bg-slate-900"
                    }`}
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <Avatar name={u.name} photoUrl={u.photoUrl} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-100">{u.name}</div>
                          <div className="truncate text-xs text-slate-500">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-400">{dateTime(u.createdAt)}</td>
                    <td className="px-4 py-2.5 text-slate-400">{ago(u.lastLoginAt)}</td>
                    <td className="px-4 py-2.5 text-slate-400 tabular-nums">{feedbackCount.get(u.uid) ?? 0}</td>
                    <td className="px-4 py-2.5">
                      {blockedMap.has(u.uid) ? <Badge tone="rose">Blocked</Badge> : <Badge tone="emerald">Active</Badge>}
                    </td>
                  </tr>
                ))}
                {filter !== "active" &&
                  orphanBlocked.map((b) => (
                    <tr
                      key={b.uid}
                      onClick={() => setSelectedUid(b.uid)}
                      className="cursor-pointer border-t border-slate-900 hover:bg-slate-900"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <Avatar name={b.email} />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-400">(data deleted)</div>
                            <div className="truncate text-xs text-slate-500">{b.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">—</td>
                      <td className="px-4 py-2.5 text-slate-500">—</td>
                      <td className="px-4 py-2.5 text-slate-500">—</td>
                      <td className="px-4 py-2.5">
                        <Badge tone="rose">Blocked</Badge>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {selected && (
        <UserDrawer
          key={selected.uid}
          me={me}
          user={selected}
          block={blockedMap.get(selected.uid) ?? null}
          hasData={!!users?.some((u) => u.uid === selected.uid)}
          onClose={() => setSelectedUid(null)}
        />
      )}
    </div>
  );
}

function UserDrawer({
  me,
  user,
  block,
  hasData,
  onClose,
}: {
  me: Me;
  user: UserProfile;
  block: Blocked | null;
  hasData: boolean;
  onClose: () => void;
}) {
  const [details, setDetails] = useState<Awaited<ReturnType<typeof userDetails>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  // dialog খোলার সময়ের মান আটকে না যেতে ref (dialog-এর ভেতরের লেখা পরে পড়া হয়)
  const reason = useRef("");
  const confirm = useConfirm();
  // নিজেকে বা owner-কে block করলে admin portal-এ ঢোকার পথই বন্ধ হয়ে যেতে পারে
  const protectedUser = user.uid === me.uid || isOwnerEmail(user.email);

  useEffect(() => {
    if (!hasData) return;
    userDetails(user.uid)
      .then(setDetails)
      .catch((e) => setError(errorText(e)));
  }, [user.uid, hasData]);

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-slate-900 bg-slate-950">
      <div className="flex items-center gap-3 border-b border-slate-900 p-4">
        <Avatar name={user.name} photoUrl={user.photoUrl} size={44} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{user.name}</div>
          <div className="truncate text-sm text-slate-400">{user.email}</div>
        </div>
        <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" aria-label="Close">
          <CloseIcon />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm">
        <ErrorNote text={error} />

        {block && (
          <div className="rounded-xl border border-rose-900 bg-rose-950/40 p-3 text-rose-100">
            <div className="font-medium">Blocked</div>
            <div className="mt-1 text-xs text-rose-200/80">
              {block.reason === "deleted" ? "Data deleted and account blocked" : block.reason || "No reason given"} · by{" "}
              {block.blockedBy} · {dateTime(block.blockedAt)}
            </div>
          </div>
        )}

        {hasData && (
          <dl className="grid grid-cols-2 gap-3">
            <Info label="Joined" value={dateTime(user.createdAt)} />
            <Info label="Last sign-in" value={dateTime(user.lastLoginAt)} />
            <Info label="Language" value={user.language ?? "—"} />
            <Info label="Feedback" value={details ? String(details.feedbackCount) : "…"} />
          </dl>
        )}

        {hasData && (
          <div>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Computers</h3>
            {!details ? (
              <p className="text-slate-500">Loading…</p>
            ) : details.devices.length === 0 ? (
              <p className="text-slate-500">No computers yet.</p>
            ) : (
              <ul className="space-y-2">
                {details.devices.map((d) => (
                  <li key={d.id} className="rounded-xl border border-slate-900 bg-slate-900/50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{d.computerName || "Unnamed PC"}</span>
                      <span className="text-xs text-slate-500">{ago(d.lastUsedAt)}</span>
                    </div>
                    <div className="mt-1 space-y-0.5 text-xs text-slate-400">
                      {d.config.machine?.encoderLabel && <div>Encoder: {d.config.machine.encoderLabel}</div>}
                      {d.config.machine?.capture && <div>Capture: {d.config.machine.capture}</div>}
                      {d.config.micDeviceName && <div className="truncate">Mic: {d.config.micDeviceName}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {details?.prefs && (
          <div>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Settings</h3>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl border border-slate-900 bg-slate-900/50 p-3 text-xs">
              {Object.entries(details.prefs).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="truncate text-slate-300">{String(v)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-slate-900 p-4">
        {protectedUser ? (
          <p className="text-xs text-slate-500">You can't block or delete your own account or the owner.</p>
        ) : block ? (
          <Button
            className="w-full"
            onClick={() =>
              confirm.ask(
                "Unblock this user?",
                <p>
                  <b>{user.email}</b> will be able to use Recapture again.
                </p>,
                "Unblock",
                () => unblockUser(user.uid),
              )
            }
          >
            Unblock
          </Button>
        ) : (
          <Button
            className="w-full"
            onClick={() => {
              reason.current = "";
              confirm.ask(
                "Block this user?",
                <>
                  <p>
                    <b>{user.email}</b> will be signed out of Recapture and can't sign in again until unblocked. Their
                    data is kept.
                  </p>
                  <Input
                    defaultValue=""
                    onChange={(e) => (reason.current = e.target.value)}
                    placeholder="Reason (optional)"
                  />
                </>,
                "Block",
                () => blockUser(me, user, reason.current.trim()),
              );
            }}
          >
            <BanIcon /> Block
          </Button>
        )}
        {!protectedUser && hasData && (
          <Button
            kind="danger"
            className="w-full"
            onClick={() =>
              confirm.ask(
                "Delete this user's data?",
                <p>
                  All cloud data for <b>{user.email}</b> (settings, computers and feedback) will be deleted and the
                  account will be blocked. Recordings on their computer are not touched. This can't be undone.
                </p>,
                "Delete data",
                async () => {
                  await deleteUserData(me, user);
                },
              )
            }
          >
            <TrashIcon /> Delete data
          </Button>
        )}
      </div>
      {confirm.dialog}
    </aside>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-900 bg-slate-900/50 p-2.5">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate text-slate-200">{value}</dd>
    </div>
  );
}
