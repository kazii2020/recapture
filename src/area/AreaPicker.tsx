import { useEffect, useRef, useState } from "react";
import { picker, type Rect } from "../lib/targets";
import { t } from "../locales";

/** physical pixel-এ সবচেয়ে ছোট অংশ (Rust-এর MIN_SIDE) */
const MIN_PX = 64;

type Drag =
  | { kind: "new"; x0: number; y0: number }
  | { kind: "move"; dx: number; dy: number }
  | { kind: "corner"; ax: number; ay: number }; // ax/ay: বিপরীত কোণ (স্থির থাকে)

/**
 * মনিটরের উপরে স্বচ্ছ পর্দা: টেনে অংশ আঁকা, ভেতরে ধরে সরানো, কোণ ধরে মাপ বদলানো।
 * Enter = এই অংশ রেকর্ড, Esc = বাদ।
 */
export function AreaPicker() {
  const [rect, setRect] = useState<Rect | null>(null);
  const [error, setError] = useState(false);
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  const dpr = window.devicePixelRatio || 1;
  const big = !!rect && rect.width * dpr >= MIN_PX && rect.height * dpr >= MIN_PX;

  const confirm = async () => {
    if (!rect || !big) return;
    try {
      await picker.done(rect);
    } catch {
      setError(true);
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") void picker.cancel();
      if (e.key === "Enter") void confirm();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const handle = (e.target as HTMLElement).dataset.corner;
    if (rect && handle) {
      // টেনে ধরা কোণের বিপরীত কোণ স্থির
      const ax = handle.includes("l") ? rect.x + rect.width : rect.x;
      const ay = handle.includes("t") ? rect.y + rect.height : rect.y;
      drag.current = { kind: "corner", ax, ay };
    } else if (rect && inside(rect, e.clientX, e.clientY)) {
      drag.current = { kind: "move", dx: e.clientX - rect.x, dy: e.clientY - rect.y };
    } else {
      drag.current = { kind: "new", x0: e.clientX, y0: e.clientY };
      setRect({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
    }
    setError(false);
    setDragging(true);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const x = clamp(e.clientX, 0, W);
    const y = clamp(e.clientY, 0, H);
    if (d.kind === "new") setRect(fromCorners(d.x0, d.y0, x, y));
    else if (d.kind === "corner") setRect(fromCorners(d.ax, d.ay, x, y));
    else if (rect) {
      setRect({
        ...rect,
        x: clamp(e.clientX - d.dx, 0, W - rect.width),
        y: clamp(e.clientY - d.dy, 0, H - rect.height),
      });
    }
  };

  const onUp = () => {
    drag.current = null;
    setDragging(false);
  };

  const physical = rect && {
    w: Math.round(rect.width * dpr) & ~1,
    h: Math.round(rect.height * dpr) & ~1,
  };
  // বোতামগুলো অংশের নিচে; জায়গা না থাকলে ভেতরে উপরে
  const barBelow = rect && rect.y + rect.height + 56 < window.innerHeight;

  return (
    <div
      className="fixed inset-0 cursor-crosshair"
      style={{ background: rect ? "transparent" : "rgba(2,6,23,0.45)" }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onDoubleClick={() => void confirm()}
    >
      {!rect && (
        <div className="pointer-events-none absolute top-10 left-1/2 -translate-x-1/2 rounded-2xl bg-slate-950/90 px-5 py-3 text-center text-white shadow-2xl">
          <p className="text-sm font-semibold">{t.area.drag}</p>
          <p className="mt-0.5 text-xs text-slate-400">{t.area.keys}</p>
        </div>
      )}

      {rect && (
        <>
          {/* বাছাই করা অংশ স্বচ্ছ, বাকিটা অন্ধকার */}
          <div
            className="absolute cursor-move border-2 border-rose-500"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              boxShadow: "0 0 0 100vmax rgba(2,6,23,0.55)",
            }}
          >
            {big &&
              ["tl", "tr", "bl", "br"].map((c) => (
                <span
                  key={c}
                  data-corner={c}
                  className={`absolute h-3.5 w-3.5 rounded-full border-2 border-white bg-rose-500 ${
                    c === "tl" ? "-top-2 -left-2 cursor-nwse-resize" : ""
                  }${c === "tr" ? "-top-2 -right-2 cursor-nesw-resize" : ""}${
                    c === "bl" ? "-bottom-2 -left-2 cursor-nesw-resize" : ""
                  }${c === "br" ? "-right-2 -bottom-2 cursor-nwse-resize" : ""}`}
                />
              ))}
            {physical && (
              <span className="pointer-events-none absolute top-1.5 left-1.5 rounded-md bg-slate-950/85 px-2 py-0.5 font-mono text-xs text-white">
                {physical.w} × {physical.h}
              </span>
            )}
          </div>

          {!dragging && (
            <div
              className="absolute flex items-center gap-1.5 rounded-xl bg-slate-950/95 p-1.5 text-sm text-white shadow-2xl"
              style={{
                left: clamp(rect.x, 8, window.innerWidth - 330),
                top: barBelow ? rect.y + rect.height + 10 : rect.y + 10,
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {error || !big ? (
                <span className="px-2 text-amber-300">{t.area.tooSmall}</span>
              ) : (
                <button
                  onClick={() => void confirm()}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold hover:bg-rose-500"
                >
                  {t.area.record}
                </button>
              )}
              <button onClick={() => setRect(null)} className="rounded-lg px-3 py-1.5 hover:bg-slate-800">
                {t.area.redraw}
              </button>
              <button onClick={() => void picker.cancel()} className="rounded-lg px-3 py-1.5 text-slate-300 hover:bg-slate-800">
                {t.area.cancel}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** রেকর্ডিংয়ের সময় অংশের চারপাশে ফ্রেম (উইন্ডোটা অংশের চেয়ে প্রতি দিকে ৩px বড়) */
export function AreaFrame() {
  return <div className="fixed inset-0 border-[3px] border-rose-500/90" />;
}

function inside(r: Rect, x: number, y: number) {
  return x >= r.x && y >= r.y && x <= r.x + r.width && y <= r.y + r.height;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function fromCorners(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}
