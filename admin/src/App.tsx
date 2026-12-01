import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { AppLogo, LockIcon, MessageIcon } from "../../src/components/Icons";
import {
  errorText,
  signIn,
  signOutAdmin,
  watchBlocked,
  watchFeedback,
  watchMe,
  watchUsers,
  type Blocked,
  type Feedback,
  type Me,
  type UserProfile,
} from "./firebase";
import { Avatar, Badge, Button, ErrorNote, ThemeToggle } from "./ui";
import { FeedbackPage } from "./pages/FeedbackPage";
import { UsersPage } from "./pages/UsersPage";
import { AdminsPage } from "./pages/AdminsPage";
import { PeopleIcon, ShieldIcon } from "./icons";

type Page = "feedback" | "users" | "admins";

export default function App() {
  const [me, setMe] = useState<Me | null | "denied" | "loading">("loading");
  const [user, setUser] = useState<User | null>(null);

  useEffect(
    () =>
      watchMe((m, u) => {
        setMe(m);
        setUser(u);
      }),
    [],
  );

  if (me === "loading") {
    return <div className="flex h-full items-center justify-center text-faint">Loading…</div>;
  }
  if (me === null) return <SignIn />;
  if (me === "denied") return <NotAdmin email={user?.email ?? ""} />;
  return <Portal me={me} />;
}

function SignIn() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-8 text-center shadow-xl">
        <AppLogo className="mx-auto h-14 w-14" />
        <h1 className="mt-4 text-xl font-semibold">Recapture Admin</h1>
        <p className="mt-1.5 text-sm text-muted">Sign in with an admin Google account.</p>
        <Button
          kind="primary"
          className="mt-6 w-full py-2.5"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await signIn();
            } catch (e) {
              setError(errorText(e) || null);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Opening Google…" : "Continue with Google"}
        </Button>
        <div className="mt-4">
          <ErrorNote text={error} />
        </div>
      </div>
    </div>
  );
}

function NotAdmin({ email }: { email: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-8 text-center shadow-xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300">
          <LockIcon className="h-6 w-6" />
        </div>
        <h1 className="mt-4 text-lg font-semibold">No admin access</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          <span className="font-medium text-ink">{email}</span> is not an admin. Ask an existing
          admin to add you, then sign in again.
        </p>
        <Button className="mt-6 w-full" onClick={() => void signOutAdmin()}>
          Use another account
        </Button>
      </div>
    </div>
  );
}

function Portal({ me }: { me: Me }) {
  const [page, setPage] = useState<Page>("feedback");
  const [feedback, setFeedback] = useState<Feedback[] | null>(null);
  const [users, setUsers] = useState<UserProfile[] | null>(null);
  const [blocked, setBlocked] = useState<Blocked[]>([]);
  const [error, setError] = useState<string | null>(null);

  // live ডেটা: অন্য admin উত্তর দিলে বা নতুন feedback এলে সাথে সাথে দেখা যায়
  useEffect(() => {
    const fail = (e: unknown) => setError(errorText(e));
    const subs = [
      watchFeedback(setFeedback, fail),
      watchUsers(setUsers, fail),
      watchBlocked(setBlocked, fail),
    ];
    return () => subs.forEach((u) => u());
  }, []);

  const unread = feedback?.filter((f) => f.adminUnread).length ?? 0;
  const open = feedback?.filter((f) => f.status === "open").length ?? 0;

  const nav: { key: Page; label: string; icon: React.ReactNode; count?: number }[] = [
    {
      key: "feedback",
      label: "Feedback",
      icon: <MessageIcon className="h-4 w-4" />,
      count: unread || undefined,
    },
    { key: "users", label: "Users", icon: <PeopleIcon />, count: undefined },
    { key: "admins", label: "Admins", icon: <ShieldIcon />, count: undefined },
  ];

  return (
    <div className="flex h-full bg-bg">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-surface p-3">
        <div className="flex items-center gap-2.5 px-2 py-2">
          <AppLogo className="h-8 w-8" />
          <div>
            <div className="leading-tight font-semibold">Recapture</div>
            <div className="text-xs text-faint">Admin portal</div>
          </div>
        </div>

        <nav className="mt-5 flex flex-col gap-1">
          {nav.map((n) => (
            <button
              key={n.key}
              onClick={() => setPage(n.key)}
              aria-current={page === n.key ? "page" : undefined}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                page === n.key
                  ? "bg-rose-600/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-200"
                  : "text-muted hover:bg-raised hover:text-ink"
              }`}
            >
              {n.icon}
              {n.label}
              {n.count ? (
                <span className="ml-auto rounded-full bg-rose-600 px-1.5 text-xs font-semibold text-white">
                  {n.count}
                </span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="mt-6 grid grid-cols-2 gap-2">
          <Stat label="Users" value={users?.length} />
          <Stat label="Open" value={feedback ? open : undefined} />
        </div>

        <div className="mt-auto space-y-2">
          <ThemeToggle />
          <div className="flex items-center gap-2.5 rounded-xl border border-line p-2.5">
            <Avatar name={me.name} photoUrl={me.photoUrl} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{me.name}</div>
              <Badge tone={me.role === "owner" ? "violet" : "sky"}>
                {me.role === "owner" ? "Owner" : "Admin"}
              </Badge>
            </div>
            <button
              onClick={() => void signOutAdmin()}
              title="Sign out"
              className="rounded-lg px-2 py-1 text-xs text-muted transition hover:bg-raised hover:text-ink"
            >
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {error && (
          <div className="p-4 pb-0">
            <ErrorNote text={error} />
          </div>
        )}
        {page === "feedback" && <FeedbackPage me={me} items={feedback} />}
        {page === "users" && (
          <UsersPage me={me} users={users} blocked={blocked} feedback={feedback ?? []} />
        )}
        {page === "admins" && <AdminsPage me={me} />}
      </main>
    </div>
  );
}

function Stat({ label, value }: { label: string; value?: number }) {
  return (
    <div className="rounded-lg border border-line bg-bg px-2.5 py-2">
      <div className="text-lg font-semibold tabular-nums">{value ?? "—"}</div>
      <div className="text-xs text-faint">{label}</div>
    </div>
  );
}
