export function Spinner({ className = "h-10 w-10" }: { className?: string }) {
  return (
    <div
      className={`${className} animate-spin rounded-full border-4 border-slate-700 border-t-rose-500`}
      role="status"
    />
  );
}

export function CenterMessage({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-8 text-center">
      <Spinner />
      <div>
        <p className="text-lg font-semibold">{title}</p>
        {subtitle && <p className="mt-2 text-sm leading-relaxed text-slate-400">{subtitle}</p>}
      </div>
    </div>
  );
}
