import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp, type CloudStatus } from "../store/app";
import { LANGUAGES, LOCALE, setLanguage, t } from "../locales";

const CLOUD_DOT: Record<CloudStatus, string> = {
  idle: "bg-slate-500",
  syncing: "bg-sky-400 animate-pulse",
  synced: "bg-emerald-400",
  offline: "bg-amber-400",
  error: "bg-rose-500",
};

/** হেডারের ডান দিকে: ছবি, সিঙ্কের অবস্থা, logout, অ্যাকাউন্ট মোছা */
export function AccountMenu() {
  const account = useApp((s) => s.account);
  const cloud = useApp((s) => s.cloud);
  const cloudError = useApp((s) => s.cloudError);
  const phase = useApp((s) => s.phase);
  const deleting = useApp((s) => s.deletingAccount);
  const signOut = useApp((s) => s.signOut);
  const deleteAccount = useApp((s) => s.deleteAccount);
  const syncNow = useApp((s) => s.syncNow);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!account) return null;
  const busy = phase === "starting" || phase === "recording" || phase === "finalizing";

  return (
    <div ref={ref} className="relative ml-auto">
      <button
        onClick={() => setOpen((v) => !v)}
        className="relative block rounded-full ring-slate-700 hover:ring-2"
        aria-label={t.account.menu}
        aria-expanded={open}
      >
        <Avatar name={account.name} photoUrl={account.photoUrl} />
        <span
          className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-slate-950 ${CLOUD_DOT[cloud]}`}
        />
      </button>

      {open && (
        <div className="absolute top-10 right-0 z-20 w-72 rounded-2xl border border-slate-800 bg-slate-900 p-2 shadow-xl">
          <div className="flex items-center gap-3 px-2 py-2">
            <Avatar name={account.name} photoUrl={account.photoUrl} large />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{account.name}</div>
              <div className="truncate text-xs text-slate-400">{account.email}</div>
            </div>
          </div>

          <div className="mx-2 my-1 flex items-start gap-2 rounded-lg bg-slate-950/60 px-3 py-2 text-xs">
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${CLOUD_DOT[cloud]}`} />
            <div className="flex-1 leading-relaxed text-slate-300">
              {t.account.cloud[cloud]}
              {cloud === "error" && cloudError && (
                <div className="mt-0.5 text-slate-500">
                  {t.errors.codes[cloudError.code] ?? t.errors.codes.cloud_failed}
                </div>
              )}
            </div>
            {(cloud === "error" || cloud === "offline") && (
              <button onClick={() => void syncNow()} className="text-sky-300 hover:underline">
                {t.account.retry}
              </button>
            )}
          </div>

          <div className="my-1 h-px bg-slate-800" />
          <div className="flex items-center gap-2 px-3 py-1.5">
            <span className="flex-1 text-sm text-slate-200">{t.account.language}</span>
            <div className="flex gap-1 rounded-lg bg-slate-950 p-0.5" role="radiogroup" aria-label={t.account.language}>
              {LANGUAGES.map((lang) => (
                <button
                  key={lang.id}
                  role="radio"
                  aria-checked={LOCALE === lang.id}
                  disabled={busy}
                  onClick={() => setLanguage(lang.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    LOCALE === lang.id ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"
                  }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>

          <div className="my-1 h-px bg-slate-800" />
          <MenuButton
            onClick={() => {
              setOpen(false);
              void signOut();
            }}
            disabled={busy}
            title={busy ? t.account.busy : undefined}
          >
            {t.account.signOut}
          </MenuButton>
          <MenuButton
            onClick={() => void deleteAccount()}
            disabled={busy || deleting}
            title={busy ? t.account.busy : undefined}
            danger
          >
            {deleting ? t.account.deleting : t.account.deleteAccount}
          </MenuButton>
        </div>
      )}
    </div>
  );
}

function MenuButton({
  children,
  onClick,
  disabled,
  title,
  danger,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`block w-full rounded-lg px-3 py-2 text-left text-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? "text-rose-300" : "text-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

/** ছবি না এলে (যেমন ইন্টারনেট নেই) নামের প্রথম অক্ষর */
function Avatar({
  name,
  photoUrl,
  large,
}: {
  name: string;
  photoUrl: string | null;
  large?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const size = large ? "h-10 w-10 text-base" : "h-8 w-8 text-sm";
  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${size} rounded-full object-cover`}
      />
    );
  }
  return (
    <span
      className={`${size} flex items-center justify-center rounded-full bg-slate-700 font-semibold`}
    >
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
