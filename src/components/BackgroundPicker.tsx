import { useEffect, useRef } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import {
  BLURS,
  COLORS,
  IMAGES,
  MAX_CUSTOM_BACKGROUNDS,
  swatchCss,
  type Background,
  type CameraBg,
} from "../lib/backgrounds";
import { AlertIcon, CloseIcon, PlusIcon } from "./Icons";

/** ক্যামেরার ব্যাকগ্রাউন্ড বেছে নেওয়া। বাবলেই সাথে সাথে দেখা যায়, তাই আলাদা প্রিভিউ নেই। */
export function BackgroundPicker({ onClose }: { onClose: () => void }) {
  const prefs = useApp((s) => s.prefs);
  const customBgs = useApp((s) => s.customBgs);
  const effect = useApp((s) => s.cameraEffect);
  const setBg = useApp((s) => s.setCameraBg);
  const setLight = useApp((s) => s.setCameraLight);
  const addCustom = useApp((s) => s.addCustomBg);
  const removeCustom = useApp((s) => s.removeCustomBg);
  const file = useRef<HTMLInputElement>(null);
  const current = prefs.cameraBg;

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const effectLabel: Record<string, string> = {
    "blur-light": t.camera.bg.blurLight,
    "blur-strong": t.camera.bg.blurStrong,
    remove: t.camera.bg.remove,
  };

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bg-title"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center border-b border-slate-800 px-4 py-3">
          <h2 id="bg-title" className="font-semibold">
            {t.camera.bg.title}
          </h2>
          <button
            onClick={onClose}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.feedback.close}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="space-y-4 px-4 py-4">
          <Group title={t.camera.bg.effects}>
            <Tile id="none" current={current} label={t.camera.bg.none} onPick={setBg}>
              <NoneGlyph />
            </Tile>
            {BLURS.map((b) => (
              <Tile key={b.id} id={b.id} current={current} label={effectLabel[b.id]} onPick={setBg}>
                {b.kind === "remove" ? <RemoveGlyph /> : <BlurGlyph strong={b.id === "blur-strong"} />}
              </Tile>
            ))}
          </Group>

          <Group title={t.camera.bg.colors}>
            {COLORS.map((b) => (
              <Tile key={b.id} id={b.id} current={current} label={t.camera.bg.colors} onPick={setBg} fill={swatch(b)} />
            ))}
          </Group>

          <Group title={t.camera.bg.images}>
            {IMAGES.map((b) => (
              <Tile key={b.id} id={b.id} current={current} label={t.camera.bg.images} onPick={setBg} fill={swatch(b)} />
            ))}
            {customBgs.map((b) => (
              <div key={b.id} className="group relative">
                <Tile id={b.id} current={current} label={t.camera.bg.images} onPick={setBg} fill={{ backgroundImage: `url(${b.data})` }} />
                <button
                  onClick={() => removeCustom(b.id)}
                  title={t.camera.bg.delete}
                  aria-label={t.camera.bg.delete}
                  className="absolute -top-1.5 -right-1.5 hidden h-5 w-5 items-center justify-center rounded-full bg-slate-950 text-slate-300 ring-1 ring-slate-700 group-hover:flex hover:text-white"
                >
                  <CloseIcon className="h-3 w-3" />
                </button>
              </div>
            ))}
            {customBgs.length < MAX_CUSTOM_BACKGROUNDS && (
              <button
                onClick={() => file.current?.click()}
                title={t.camera.bg.add}
                aria-label={t.camera.bg.add}
                className="flex aspect-square items-center justify-center rounded-xl border-2 border-dashed border-slate-700 text-slate-400 transition hover:border-slate-500 hover:text-white"
              >
                <PlusIcon />
              </button>
            )}
            <input
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void addCustom(f);
              }}
            />
          </Group>

          <label className="flex cursor-pointer items-center gap-3 rounded-xl bg-slate-950/60 px-3 py-2.5">
            <span className="flex-1">
              <span className="block text-sm font-medium">{t.camera.bg.light}</span>
              <span className="block text-xs text-slate-500">{t.camera.bg.lightHint}</span>
            </span>
            <Switch on={prefs.cameraLight} onChange={setLight} label={t.camera.bg.light} />
          </label>

          <EffectNote state={effect} hasEffect={current !== "none"} onTurnOff={() => setBg("none")} />
        </div>

        <div className="flex items-center gap-3 border-t border-slate-800 px-4 py-3">
          <p className="flex-1 text-xs leading-snug text-slate-500">{t.camera.bg.privacy}</p>
          <button onClick={onClose} className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold hover:bg-rose-500">
            {t.camera.bg.done}
          </button>
        </div>
      </div>
    </div>
  );
}

function swatch(b: Background): React.CSSProperties {
  if (b.kind === "image" && b.url) return { backgroundImage: `url(${b.url})` };
  return { background: swatchCss(b) };
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold tracking-wide text-slate-400 uppercase">{title}</p>
      <div className="grid grid-cols-6 gap-2">{children}</div>
    </div>
  );
}

function Tile({
  id,
  current,
  label,
  onPick,
  fill,
  children,
}: {
  id: CameraBg;
  current: CameraBg;
  label: string;
  onPick: (id: CameraBg) => void;
  fill?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  const on = id === current;
  return (
    <button
      onClick={() => onPick(id)}
      title={label}
      aria-label={label}
      aria-pressed={on}
      style={fill ? { ...fill, backgroundSize: "cover", backgroundPosition: "center" } : undefined}
      className={`flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-xl text-slate-300 transition ${
        fill ? "" : "bg-slate-800 hover:bg-slate-700"
      } ${on ? "ring-2 ring-rose-500 ring-offset-2 ring-offset-slate-900" : "hover:opacity-90"}`}
    >
      {children}
      {children && <span className="px-0.5 text-[10px] leading-tight">{label}</span>}
    </button>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={(e) => {
        e.preventDefault();
        onChange(!on);
      }}
      className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? "bg-rose-600" : "bg-slate-700"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

function EffectNote({ state, hasEffect, onTurnOff }: { state: string; hasEffect: boolean; onTurnOff: () => void }) {
  if (!hasEffect) return null;
  if (state === "loading") return <p className="text-xs text-slate-400">{t.camera.bg.loading}</p>;
  if (state !== "slow" && state !== "failed") return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-900/70 bg-amber-950/40 p-2.5 text-xs leading-snug text-amber-200">
      <AlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">{state === "slow" ? t.camera.bg.slow : t.camera.bg.failed}</span>
      <button onClick={onTurnOff} className="shrink-0 rounded-lg bg-amber-900/60 px-2 py-1 font-medium hover:bg-amber-800/70">
        {t.camera.bg.turnOff}
      </button>
    </div>
  );
}

// ছোট চিহ্নগুলো: রেখা-আঁকা, অ্যাপের বাকি আইকনের মতো

function NoneGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.75}>
      <circle cx="12" cy="12" r="8" />
      <path d="m6.5 17.5 11-11" />
    </svg>
  );
}

function BlurGlyph({ strong }: { strong: boolean }) {
  const r = strong ? [1.6, 2.2, 1.6] : [1, 1.4, 1];
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
      {[6, 12, 18].map((x, i) => (
        <g key={x} opacity={strong ? 0.9 : 0.7}>
          <circle cx={x} cy={7} r={r[i]} />
          <circle cx={x} cy={12} r={r[(i + 1) % 3]} />
          <circle cx={x} cy={17} r={r[i]} />
        </g>
      ))}
    </svg>
  );
}

function RemoveGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round">
      <circle cx="12" cy="9" r="3.5" />
      <path d="M5.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M3 3h3M18 3h3M3 3v3M21 3v3" strokeDasharray="0" />
    </svg>
  );
}
