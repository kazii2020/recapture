import { useEffect, useState, type ReactNode } from "react";
import { DisplayIcon, MoonIcon, SunIcon } from "./icons";
import { useTheme, type Theme } from "./theme";

// ---------------------------------------------------------------- formatting

export function dateTime(ms?: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** "5 min ago", "3 days ago" */
export function ago(ms?: number | null): string {
  if (!ms) return "—";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  const units: [number, string][] = [
    [60, "min"],
    [3600, "hour"],
    [86400, "day"],
    [2592000, "month"],
    [31536000, "year"],
  ];
  let label = "";
  for (let i = units.length - 1; i >= 0; i--) {
    const [size, name] = units[i];
    if (s >= size) {
      const n = Math.floor(s / size);
      label = `${n} ${name}${n > 1 ? "s" : ""} ago`;
      break;
    }
  }
  return label;
}

// ---------------------------------------------------------------- basics

export function Avatar({
  name,
  photoUrl,
  size = 32,
}: {
  name: string;
  photoUrl?: string | null;
  size?: number;
}) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size };
  if (photoUrl && !broken) {
    return (
      <img
        src={photoUrl}
        alt=""
        style={style}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      style={style}
      className="flex shrink-0 items-center justify-center rounded-full bg-raised text-xs font-semibold text-muted"
    >
      {(name || "?").trim().charAt(0).toUpperCase()}
    </span>
  );
}

const TONES = {
  slate: "bg-raised text-muted",
  rose: "bg-rose-500/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
  amber: "bg-amber-500/15 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  emerald: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  sky: "bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  violet: "bg-violet-500/10 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
};

export function Badge({
  tone = "slate",
  children,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

const BUTTONS = {
  primary: "bg-rose-600 text-white hover:bg-rose-500 shadow-sm shadow-rose-600/20",
  secondary: "border border-line bg-surface text-ink hover:bg-raised",
  ghost: "text-muted hover:bg-raised hover:text-ink",
  danger:
    "border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200 dark:hover:bg-rose-900/70",
};

export function Button({
  kind = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof BUTTONS }) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition focus-visible:ring-2 focus-visible:ring-rose-500/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${BUTTONS[kind]} ${className}`}
    />
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition placeholder:text-faint focus:border-rose-500/60 focus:ring-2 focus:ring-rose-500/15 ${props.className ?? ""}`}
    />
  );
}

export function ErrorNote({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
      {text}
    </p>
  );
}

export function Empty({ title, hint, icon }: { title: string; hint?: string; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {icon && (
        <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-raised text-faint">
          {icon}
        </span>
      )}
      <p className="font-medium text-ink">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-sm text-muted">{hint}</p>}
    </div>
  );
}

/** পাতার উপরের সারি: শিরোনাম, ব্যাখ্যা, আর ডানদিকে যা থাকবে */
export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-5 py-3.5">
      <div className="min-w-0">
        <h1 className="text-base font-semibold">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

/** একই ধরনের ছোট ফিল্টার বোতামের সারি */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className = "",
}: {
  value: T;
  options: { key: T; label: string }[];
  onChange: (key: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={`inline-flex gap-0.5 rounded-lg border border-line bg-bg p-0.5 ${className}`}
    >
      {options.map((o) => (
        <button
          key={o.key}
          role="tab"
          aria-selected={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
            value === o.key
              ? "bg-surface text-ink shadow-sm"
              : "text-muted hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const THEMES: { key: Theme; label: string; icon: ReactNode }[] = [
  { key: "light", label: "Light", icon: <SunIcon className="h-3.5 w-3.5" /> },
  { key: "dark", label: "Dark", icon: <MoonIcon className="h-3.5 w-3.5" /> },
  { key: "system", label: "System", icon: <DisplayIcon className="h-3.5 w-3.5" /> },
];

/** আলো / অন্ধকার / কম্পিউটারের সেটিং */
export function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="flex gap-0.5 rounded-lg border border-line bg-bg p-0.5"
    >
      {THEMES.map((o) => (
        <button
          key={o.key}
          role="radio"
          aria-checked={theme === o.key}
          title={o.label}
          onClick={() => setTheme(o.key)}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
            theme === o.key ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
          }`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- modal

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = "max-w-md",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px] dark:bg-black/60"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className={`w-full ${width} rounded-2xl border border-line bg-surface shadow-2xl`}>
        <h2 className="border-b border-line px-5 py-3.5 font-semibold">{title}</h2>
        <div className="px-5 py-4">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
        )}
      </div>
    </div>
  );
}

/** "আপনি নিশ্চিত?" — ভুল করে মুছে ফেলা ঠেকাতে */
export function useConfirm() {
  const [state, setState] = useState<{
    title: string;
    body: ReactNode;
    action: string;
    run: () => Promise<void>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = (title: string, body: ReactNode, action: string, run: () => Promise<void>) => {
    setError(null);
    setState({ title, body, action, run });
  };

  const dialog = state && (
    <Modal
      title={state.title}
      onClose={() => !busy && setState(null)}
      footer={
        <>
          <Button kind="ghost" onClick={() => setState(null)} disabled={busy}>
            Cancel
          </Button>
          <Button
            kind="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await state.run();
                setState(null);
              } catch (e) {
                setError(e instanceof Error ? e.message : String((e as { code?: string })?.code ?? e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Working…" : state.action}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm leading-relaxed text-muted">
        {state.body}
        <ErrorNote text={error} />
      </div>
    </Modal>
  );

  return { ask, dialog };
}
