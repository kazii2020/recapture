import { useApp } from "../store/app";
import { HOTKEYS, type HotkeyRole } from "../lib/hotkeys";
import { t } from "../locales";

/** বোতামের ভেতরে তার হটকি। অন্য কোনো অ্যাপ কী-টা আগে থেকে ধরে রাখলে কাটা দাগ, আর কারণ tooltip-এ। */
export function Kbd({ role }: { role: HotkeyRole }) {
  const taken = useApp((s) => s.hotkeyFailed.includes(role));
  return (
    <kbd
      title={taken ? t.hotkeys.taken : undefined}
      className={`rounded-md bg-black/25 px-1.5 py-0.5 font-sans text-[10px] font-medium tracking-wide whitespace-nowrap opacity-70 ${
        taken ? "line-through" : ""
      }`}
    >
      {HOTKEYS[role]}
    </kbd>
  );
}
