/** peak (0-1) কে dB স্কেলে বার হিসেবে দেখানো: -60 dB = খালি, 0 dB = পূর্ণ */
export function LevelMeter({ peak, active = true }: { peak: number; active?: boolean }) {
  const db = 20 * Math.log10(Math.max(peak, 1e-5));
  const pct = active ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0;
  // 🟢 ঠিক আছে, 🟡 জোরে, 🔴 খুব জোরে (ফেটে যেতে পারে)
  const color = db > -3 ? "bg-rose-500" : db > -12 ? "bg-amber-400" : "bg-emerald-500";

  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
      <div
        className={`h-full rounded-full transition-[width] duration-75 ${color}`}
        style={{ width: `${pct * 100}%` }}
      />
    </div>
  );
}
