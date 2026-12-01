import { useEffect, useState, type ComponentType } from "react";
import { channel, COLORS, type PenSize, type Tool, type ToolState } from "../lib/annotate";
import { t } from "../locales";
import {
  ArrowIcon,
  CloseIcon,
  CursorIcon,
  EraserIcon,
  GripIcon,
  HighlighterIcon,
  PenIcon,
  SquareIcon,
  TextIcon,
  TrashIcon,
  UndoIcon,
} from "../components/Icons";

const TOOLS: { key: Tool; icon: ComponentType<{ className?: string }> }[] = [
  { key: "pointer", icon: CursorIcon },
  { key: "pen", icon: PenIcon },
  { key: "highlighter", icon: HighlighterIcon },
  { key: "arrow", icon: ArrowIcon },
  { key: "rect", icon: SquareIcon },
  { key: "text", icon: TextIcon },
  { key: "eraser", icon: EraserIcon },
];

const SIZES: PenSize[] = ["s", "m", "l"];

/**
 * আঁকার টুলবার। এটা ভিডিওতে আসে না (contentProtected)। বাঁয়ের হাতল ধরে সরানো যায়।
 * "মাউস" বেছে নিলে আঁকা থেমে যায়, নিচের অ্যাপ ব্যবহার করা যায়, আঁকা পর্দায় থেকে যায়।
 */
export function AnnotateBar() {
  const [state, setState] = useState<ToolState>({ tool: "pen", color: COLORS[0], size: "m" });
  const [drawing, setDrawing] = useState(true);
  const [canUndo, setCanUndo] = useState(false);
  const [count, setCount] = useState(0);

  useEffect(() => {
    const offs = [
      // পর্দা নতুন খুললে বা reload হলে বর্তমান টুল আবার পাঠানো
      channel.onHello(() => void channel.sendTool(state)),
      channel.onHistory((h) => {
        setCanUndo(h.canUndo);
        setCount(h.count);
      }),
      channel.onDrawing((on) => {
        setDrawing(on);
        // Esc দিয়ে আঁকা থামালে টুলবারেও "মাউস" দেখায়
        if (!on) setState((s) => (s.tool === "pointer" ? s : { ...s, tool: "pointer" }));
      }),
    ];
    return () => offs.forEach((p) => void p.then((off) => off()));
  }, [state]);

  // প্রথমবার পর্দাকে টুল জানানো
  useEffect(() => {
    void channel.sendTool(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (next: Partial<ToolState>) => {
    const s = { ...state, ...next };
    // রঙ বা মাপ বদলালে আর মাউস মোডে থাকার মানে নেই: শেষ আঁকার টুলে ফেরা
    if (!next.tool && s.tool === "pointer") s.tool = "pen";
    setState(s);
    void channel.sendTool(s);
    const wantDrawing = s.tool !== "pointer";
    if (wantDrawing !== drawing) void channel.setDrawing(wantDrawing);
  };

  return (
    <div className="flex h-full w-full items-center p-1">
      <div className="flex h-full w-full items-center gap-0.5 rounded-2xl border border-slate-700/80 bg-slate-950/95 px-1.5 text-slate-300 shadow-xl">
        <div data-tauri-drag-region className="flex h-full cursor-grab items-center px-1 text-slate-600" title={t.annotate.move}>
          <GripIcon className="pointer-events-none h-4 w-4" />
        </div>

        {TOOLS.map(({ key, icon: Icon }) => (
          <Btn key={key} label={t.annotate.tools[key]} on={state.tool === key} onClick={() => pick({ tool: key })}>
            <Icon className="h-[18px] w-[18px]" />
          </Btn>
        ))}

        <Sep />
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => pick({ color: c })}
            title={t.annotate.color}
            aria-label={t.annotate.color}
            aria-pressed={state.color === c}
            className={`mx-0.5 h-5 w-5 shrink-0 rounded-full ring-offset-2 ring-offset-slate-950 transition ${
              state.color === c ? "ring-2 ring-white" : "ring-1 ring-slate-600 hover:scale-110"
            }`}
            style={{ background: c }}
          />
        ))}
        <Btn
          label={t.annotate.size}
          onClick={() => pick({ size: SIZES[(SIZES.indexOf(state.size) + 1) % SIZES.length] })}
        >
          <span className="rounded-full bg-current" style={{ width: 4 + SIZES.indexOf(state.size) * 4, height: 4 + SIZES.indexOf(state.size) * 4 }} />
        </Btn>

        <Sep />
        <Btn label={t.annotate.undo} disabled={!canUndo} onClick={() => void channel.sendAction("undo")}>
          <UndoIcon className="h-[18px] w-[18px]" />
        </Btn>
        <Btn label={t.annotate.clear} disabled={count === 0} onClick={() => void channel.sendAction("clear")}>
          <TrashIcon className="h-[18px] w-[18px]" />
        </Btn>
        <Btn label={t.annotate.close} onClick={() => void channel.close()}>
          <CloseIcon className="h-[18px] w-[18px]" />
        </Btn>
      </div>
    </div>
  );
}

function Btn({
  label,
  on,
  disabled,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={on}
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:opacity-30 ${
        on ? "bg-rose-600 text-white" : "hover:bg-slate-800 hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function Sep() {
  return <span className="mx-1 h-6 w-px shrink-0 bg-slate-700" />;
}
