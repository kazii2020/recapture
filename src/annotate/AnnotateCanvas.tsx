import { useEffect, useRef, useState } from "react";
import { getStroke } from "perfect-freehand";
import { channel, SIZE_PX, type ToolState } from "../lib/annotate";

type Shape =
  | { kind: "stroke"; points: number[][]; color: string; width: number; highlighter: boolean }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: "rect"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: "text"; x: number; y: number; text: string; color: string; size: number };

/** undo কতদূর পর্যন্ত মনে থাকে */
const MAX_HISTORY = 100;

/**
 * রেকর্ড হওয়া মনিটরের উপরের স্বচ্ছ পর্দা। যা আঁকা হয় তা ভিডিওতে আসে।
 * Ctrl+Z = undo, Esc = আঁকা থামিয়ে মাউস মোড (আঁকা থেকে যায়)।
 */
export function AnnotateCanvas() {
  const [tool, setTool] = useState<ToolState>({ tool: "pen", color: "#ef4444", size: "m" });
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [typing, setTyping] = useState<{ x: number; y: number; text: string } | null>(null);
  const past = useRef<Shape[][]>([]);
  // লেখার ঘরের সর্বশেষ অবস্থা: blur আর নতুন ক্লিক একসাথে এলে যেন একবারই বসে
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const erasing = useRef(false);

  /** বদলের আগের অবস্থা মনে রাখা (undo-র জন্য) */
  const commit = (next: Shape[]) => {
    setShapes((prev) => {
      past.current = [...past.current.slice(-MAX_HISTORY + 1), prev];
      return next;
    });
  };

  // টুলবারকে জানানো: undo করা যাবে কিনা
  useEffect(() => {
    void channel.sendHistory({ canUndo: past.current.length > 0, count: shapes.length });
  }, [shapes]);

  const undo = () => {
    const prev = past.current.pop();
    if (prev) setShapes(prev);
  };

  /** সব মুছে ফেলা (Undo দিয়ে ফেরানো যায়) */
  const clear = () =>
    setShapes((prev) => {
      if (prev.length) past.current = [...past.current, prev];
      return [];
    });

  // টুলবার থেকে টুল আর কাজ
  useEffect(() => {
    const offs: Promise<() => void>[] = [
      channel.onTool(setTool),
      channel.onAction((a) => {
        if (a === "undo") undo();
        if (a === "clear") clear();
      }),
    ];
    void channel.hello();
    return () => offs.forEach((p) => void p.then((off) => off()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing) return;
      if (e.key.toLowerCase() === "x" && e.ctrlKey && e.shiftKey) {
        e.preventDefault();
        clear();
      } else if (e.key === "z" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        undo();
      } else if (e.key === "Escape") {
        void channel.setDrawing(false);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const width = tool.tool === "highlighter" ? SIZE_PX[tool.size] * 3 : SIZE_PX[tool.size];

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const { clientX: x, clientY: y } = e;
    if (tool.tool === "text") {
      // focus সরানো বন্ধ: আগের লেখা এখানেই বসানো হয়, blur থেকে আবার নয়
      e.preventDefault();
      finishText();
      // ক্লিকের জায়গায় নতুন লেখার ঘর; পরের ক্লিকে বা Enter-এ বসে যায়
      setTyping({ x, y, text: "" });
      return;
    }
    if (tool.tool === "eraser") {
      erasing.current = true;
      eraseAt(e.target);
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (tool.tool === "pen" || tool.tool === "highlighter") {
      setDraft({
        kind: "stroke",
        points: [[x, y, e.pressure || 0.5]],
        color: tool.color,
        width,
        highlighter: tool.tool === "highlighter",
      });
    } else if (tool.tool === "arrow" || tool.tool === "rect") {
      setDraft({ kind: tool.tool, x1: x, y1: y, x2: x, y2: y, color: tool.color, width: SIZE_PX[tool.size] });
    }
  };

  const onMove = (e: React.PointerEvent) => {
    if (erasing.current) {
      // pointer capture ছাড়া: যে আকৃতির উপর দিয়ে যায় সেটাই মোছে
      eraseAt(document.elementFromPoint(e.clientX, e.clientY));
      return;
    }
    if (!draft) return;
    const { clientX: x, clientY: y } = e;
    if (draft.kind === "stroke") {
      setDraft({ ...draft, points: [...draft.points, [x, y, e.pressure || 0.5]] });
    } else if (draft.kind === "arrow" || draft.kind === "rect") {
      setDraft({ ...draft, x2: x, y2: y });
    }
  };

  const onUp = () => {
    erasing.current = false;
    if (!draft) return;
    const tiny =
      (draft.kind === "arrow" || draft.kind === "rect") &&
      Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) < 6;
    if (!tiny) commit([...shapes, draft]);
    setDraft(null);
  };

  const eraseAt = (el: EventTarget | Element | null) => {
    const idx = (el as HTMLElement | null)?.dataset?.idx;
    if (idx === undefined) return;
    commit(shapes.filter((_, i) => i !== Number(idx)));
  };

  const finishText = () => {
    const t = typingRef.current;
    typingRef.current = null;
    if (t && t.text.trim()) {
      const text: Shape = { kind: "text", x: t.x, y: t.y, text: t.text, color: tool.color, size: 14 + SIZE_PX[tool.size] * 2 };
      setShapes((prev) => {
        past.current = [...past.current.slice(-MAX_HISTORY + 1), prev];
        return [...prev, text];
      });
    }
    setTyping(null);
  };

  const cursor = tool.tool === "text" ? "text" : tool.tool === "eraser" ? "cell" : "crosshair";

  return (
    <div
      className="fixed inset-0"
      style={{ cursor, background: "rgba(0,0,0,0.001)" /* পুরো স্বচ্ছ হলে Windows ক্লিক নেয় না */ }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={onUp}
    >
      <svg className="absolute inset-0 h-full w-full">
        {shapes.map((s, i) => (
          <ShapeView key={i} shape={s} idx={i} eraser={tool.tool === "eraser"} />
        ))}
        {draft && <ShapeView shape={draft} idx={-1} eraser={false} />}
      </svg>

      {typing && (
        <textarea
          key={`${typing.x},${typing.y}`}
          autoFocus
          value={typing.text}
          onChange={(e) => setTyping({ ...typing, text: e.target.value })}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={finishText}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              finishText();
            } else if (e.key === "Escape") {
              setTyping(null);
            }
          }}
          rows={1}
          className="absolute resize-none border-0 border-b-2 border-dashed bg-transparent p-0 font-semibold outline-none"
          style={{
            left: typing.x,
            top: typing.y - (14 + SIZE_PX[tool.size] * 2) * 0.8,
            color: tool.color,
            borderColor: tool.color,
            fontSize: 14 + SIZE_PX[tool.size] * 2,
            lineHeight: 1.2,
            minWidth: 160,
            width: Math.max(160, typing.text.length * (14 + SIZE_PX[tool.size] * 2) * 0.6),
            textShadow: "0 1px 3px rgba(0,0,0,0.6)",
          }}
        />
      )}
    </div>
  );
}

function ShapeView({ shape: s, idx, eraser }: { shape: Shape; idx: number; eraser: boolean }) {
  // মোছার মোডে আকৃতির উপর মাউস গেলে বোঝা যায় কোনটা মুছবে
  const hover = eraser ? "hover:opacity-40" : "";
  const common = { "data-idx": idx >= 0 ? idx : undefined, className: hover, style: { pointerEvents: eraser ? ("visiblePainted" as const) : ("none" as const) } };
  // সাদা লেখা/রেখাও সাদা পর্দার উপর যেন দেখা যায়
  const shadow = "drop-shadow(0 1px 2px rgba(0,0,0,0.45))";

  if (s.kind === "stroke") {
    const outline = getStroke(s.points, {
      size: s.width,
      // কম thinning: চাপের অনুমান করে রেখা যেন খুব সরু না হয়ে যায়
      thinning: s.highlighter ? 0 : 0.3,
      smoothing: 0.55,
      streamline: 0.5,
      simulatePressure: !s.highlighter,
      last: true,
    });
    return (
      <path
        {...common}
        d={svgPath(outline)}
        fill={s.color}
        opacity={s.highlighter ? 0.38 : 1}
        style={{ ...common.style, filter: s.highlighter ? undefined : shadow }}
      />
    );
  }
  if (s.kind === "rect") {
    return (
      <rect
        {...common}
        x={Math.min(s.x1, s.x2)}
        y={Math.min(s.y1, s.y2)}
        width={Math.abs(s.x2 - s.x1)}
        height={Math.abs(s.y2 - s.y1)}
        rx={4}
        fill="none"
        stroke={s.color}
        strokeWidth={s.width}
        style={{ ...common.style, filter: shadow, pointerEvents: eraser ? "visibleStroke" : "none" }}
      />
    );
  }
  if (s.kind === "arrow") {
    const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
    const head = Math.max(14, s.width * 3.2);
    const p = (a: number) => `${s.x2 - head * Math.cos(angle + a)},${s.y2 - head * Math.sin(angle + a)}`;
    // রেখাটা মাথার গোড়ায় শেষ, যাতে মোটা রেখা মাথা ছাড়িয়ে না যায়
    const ex = s.x2 - head * 0.6 * Math.cos(angle);
    const ey = s.y2 - head * 0.6 * Math.sin(angle);
    return (
      <g {...common} style={{ ...common.style, filter: shadow }}>
        <line data-idx={common["data-idx"]} x1={s.x1} y1={s.y1} x2={ex} y2={ey} stroke={s.color} strokeWidth={s.width} strokeLinecap="round" />
        <polygon data-idx={common["data-idx"]} points={`${s.x2},${s.y2} ${p(0.45)} ${p(-0.45)}`} fill={s.color} stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
      </g>
    );
  }
  return (
    <text
      {...common}
      x={s.x}
      y={s.y}
      fill={s.color}
      fontSize={s.size}
      fontWeight={600}
      fontFamily="Segoe UI, Nirmala UI, sans-serif"
      style={{ ...common.style, filter: shadow, whiteSpace: "pre" }}
    >
      {s.text.split("\n").map((line, i) => (
        <tspan key={i} x={s.x} dy={i === 0 ? 0 : s.size * 1.2}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

/** perfect-freehand-এর বিন্দুগুলো থেকে মসৃণ SVG path */
function svgPath(points: number[][]): string {
  if (points.length < 2) return "";
  const avg = (a: number, b: number) => (a + b) / 2;
  let d = `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)} Q`;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    d += ` ${x0.toFixed(1)} ${y0.toFixed(1)} ${avg(x0, x1).toFixed(1)} ${avg(y0, y1).toFixed(1)}`;
  }
  return d + " Z";
}
