import { useEffect, useState, type ReactNode } from "react";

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

export function Avatar({ name, photoUrl, size = 32 }: { name: string; photoUrl?: string | null; size?: number }) {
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
      className="flex shrink-0 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold text-slate-200"
    >
      {(name || "?").trim().charAt(0).toUpperCase()}
    </span>
  );
}

const TONES = {
  slate: "bg-slate-800 text-slate-300",
  rose: "bg-rose-500/15 text-rose-300",
  amber: "bg-amber-500/15 text-amber-300",
  emerald: "bg-emerald-500/15 text-emerald-300",
  sky: "bg-sky-500/15 text-sky-300",
  violet: "bg-violet-500/15 text-violet-300",
};

export function Badge({ tone = "slate", children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

const BUTTONS = {
  primary: "bg-rose-600 text-white hover:bg-rose-500",
  secondary: "bg-slate-800 text-slate-100 hover:bg-slate-700",
  ghost: "text-slate-300 hover:bg-slate-800 hover:text-white",
  danger: "bg-rose-950 text-rose-200 hover:bg-rose-900",
};

export function Button({
  kind = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof BUTTONS }) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${BUTTONS[kind]} ${className}`}
    />
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-slate-600 ${props.className ?? ""}`}
    />
  );
}

export function ErrorNote({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p className="rounded-lg border border-rose-900 bg-rose-950/50 px-3 py-2 text-sm text-rose-200">{text}</p>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <p className="font-medium text-slate-300">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-sm text-slate-500">{hint}</p>}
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className={`w-full ${width} rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl`}>
        <h2 className="border-b border-slate-800 px-5 py-3.5 font-semibold">{title}</h2>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">{footer}</div>}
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
      <div className="space-y-3 text-sm leading-relaxed text-slate-300">
        {state.body}
        <ErrorNote text={error} />
      </div>
    </Modal>
  );

  return { ask, dialog };
}
