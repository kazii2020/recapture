import { useState, type ComponentType } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import type { Quality } from "../lib/types";
import { AudioSection } from "../components/AudioSection";
import { BackgroundPicker } from "../components/BackgroundPicker";
import { backgroundById, backgroundImageUrl, swatchCss } from "../lib/backgrounds";
import { WindowPicker } from "../components/WindowPicker";
import { Kbd } from "../components/Kbd";
import type { CaptureMode } from "../lib/targets";
import {
  AlertIcon,
  CropIcon,
  FolderIcon,
  MonitorIcon,
  RefreshIcon,
  TestIcon,
  WebcamIcon,
  WindowIcon,
} from "../components/Icons";

type IconType = ComponentType<{ className?: string }>;

const MODES: { key: CaptureMode; icon: IconType }[] = [
  { key: "screen", icon: MonitorIcon },
  { key: "window", icon: WindowIcon },
  { key: "area", icon: CropIcon },
];

const QUALITIES: Quality[] = ["low", "medium", "high"];

/**
 * দুই কলাম: বাঁয়ে কী রেকর্ড হবে, ডানে অডিও। নিচে Start বাটন সবসময় দেখা যায়,
 * স্ক্রল করে খুঁজতে হয় না।
 */
export function Home() {
  const { prefs, device, phase } = useApp();
  const setQuality = useApp((s) => s.setQuality);
  const chooseFolder = useApp((s) => s.chooseFolder);
  const start = useApp((s) => s.start);
  const runProbe = useApp((s) => s.runProbe);
  const runTest = useApp((s) => s.runTest);
  const setDiagnoseOpen = useApp((s) => s.setDiagnoseOpen);
  const setCameraEnabled = useApp((s) => s.setCameraEnabled);
  const setCaptureMode = useApp((s) => s.setCaptureMode);
  const pickerOpen = useApp((s) => s.windowPickerOpen);
  const mode = prefs.captureMode;
  // উইন্ডো রেকর্ডিংয়েও ক্যামেরা চলে: আলাদা রেকর্ড হয়, সেভের সময় ভিডিওতে বসে
  const cameraUsable = true;

  const starting = phase === "starting";
  const canStart = phase === "ready" && !!device.machine && !!device.outputDir;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-5 overflow-y-auto px-5 py-4">
        <div className="flex flex-col gap-4">
          <section>
            <SectionTitle>{t.home.whatToRecord}</SectionTitle>
            <div className="grid grid-cols-3 gap-2">
              {MODES.map((m) => {
                const Icon = m.icon;
                const active = m.key === mode;
                return (
                  <button
                    key={m.key}
                    disabled={starting}
                    aria-pressed={active}
                    onClick={() => setCaptureMode(m.key)}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-1 py-2.5 text-center transition ${
                      active
                        ? "border-rose-500 bg-rose-500/10 text-rose-300"
                        : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <div className="text-[11px] leading-tight font-medium text-slate-200">
                      {t.home.modes[m.key]}
                    </div>
                  </button>
                );
              })}
            </div>
            {mode !== "screen" && <TargetRow mode={mode} disabled={starting} />}
            <label
              className={`mt-2 flex items-center gap-2.5 rounded-xl bg-slate-900 px-3 py-2 ${
                cameraUsable ? "cursor-pointer" : "opacity-60"
              }`}
              title={cameraUsable ? undefined : t.home.cameraInWindow}
            >
              <WebcamIcon className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="flex-1 text-sm text-slate-200">{t.home.cameraToggle}</span>
              <button
                role="switch"
                aria-checked={prefs.cameraEnabled && cameraUsable}
                aria-label={t.home.cameraToggle}
                disabled={starting || !cameraUsable}
                onClick={() => setCameraEnabled(!prefs.cameraEnabled)}
                className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                  prefs.cameraEnabled && cameraUsable ? "bg-rose-600" : "bg-slate-700"
                }`}
              >
                <span
                  className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
                    prefs.cameraEnabled && cameraUsable ? "left-[18px]" : "left-0.5"
                  }`}
                />
              </button>
            </label>
            {mode === "window" && prefs.cameraEnabled && (
              <p className="mt-1 text-[11px] leading-snug text-slate-500">{t.home.cameraInWindow}</p>
            )}
            {prefs.cameraEnabled && cameraUsable && <CameraRow disabled={starting} />}
            {pickerOpen && <WindowPicker />}
          </section>

          <section>
            <SectionTitle>{t.home.quality}</SectionTitle>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-900 p-1">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  onClick={() => setQuality(q)}
                  disabled={starting}
                  className={`rounded-lg py-1.5 text-sm font-medium transition ${
                    prefs.quality === q ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"
                  }`}
                >
                  {t.home.qualities[q].name}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-center text-xs text-slate-500">
              {t.home.qualities[prefs.quality].hint}
            </p>
          </section>

          <section>
            <SectionTitle>{t.home.saveFolder}</SectionTitle>
            <div className="flex items-center gap-2 rounded-xl bg-slate-900 p-2.5">
              <FolderIcon className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="flex-1 truncate text-sm text-slate-300" title={device.outputDir ?? ""}>
                {device.outputDir}
              </span>
              <button
                onClick={() => void chooseFolder()}
                disabled={starting}
                className="rounded-lg bg-slate-800 px-3 py-1 text-xs hover:bg-slate-700"
              >
                {t.home.change}
              </button>
            </div>
          </section>
        </div>

        <AudioSection disabled={starting} />
      </div>

      {/* নিচের action bar: সবসময় দেখা যায় */}
      <div className="flex items-center gap-4 border-t border-slate-900 px-5 py-3">
        <div className="min-w-0 flex-1 text-xs text-slate-500">
          {device.machine && (
            <div className="flex items-center gap-1.5">
              <span className="truncate">
                {t.home.encoder}: {device.machine.encoderLabel} ·{" "}
                {device.machine.capture === "ddagrab" ? t.home.captureGpu : t.home.captureGdi}
              </span>
              <button
                onClick={() => void runProbe()}
                disabled={starting}
                title={t.probe.retry}
                aria-label={t.probe.retry}
                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <RefreshIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
        <button
          onClick={() => setDiagnoseOpen(true)}
          title={t.diagnose.title}
          className="shrink-0 rounded-2xl px-3 py-3 text-sm font-medium text-slate-400 transition hover:bg-slate-800 hover:text-white"
        >
          {t.diagnose.button}
        </button>
        <button
          onClick={() => void runTest()}
          disabled={!canStart}
          title={t.test.buttonHint}
          className="flex shrink-0 items-center gap-2 rounded-2xl border border-slate-700 px-4 py-3 text-sm font-medium text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <TestIcon className="h-4 w-4" />
          {t.test.button}
        </button>
        <button
          onClick={() => void start()}
          disabled={!canStart}
          className="flex shrink-0 items-center justify-center gap-3 rounded-2xl bg-rose-600 px-8 py-3 text-base font-semibold shadow-lg shadow-rose-900/40 transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="h-3.5 w-3.5 rounded-full bg-white" />
          {starting ? t.home.starting : t.home.start}
          {!starting && <Kbd role="start" />}
        </button>
      </div>
    </div>
  );
}

/** ক্যামেরা বেছে নেওয়া আর তার অবস্থা (বাবলের বাকি সেটিং বাবলের উপরেই) */
function CameraRow({ disabled }: { disabled: boolean }) {
  const status = useApp((s) => s.cameraStatus);
  const device = useApp((s) => s.device);
  const setCameraDevice = useApp((s) => s.setCameraDevice);
  const bg = useApp((s) => s.prefs.cameraBg);
  const customBgs = useApp((s) => s.customBgs);
  const effect = useApp((s) => s.cameraEffect);
  const [picking, setPicking] = useState(false);

  if (status.state === "error") {
    return (
      <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-900/70 bg-amber-950/40 px-2.5 py-1.5 text-xs leading-snug text-amber-200">
        <AlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
        {t.errors.codes[status.error] ?? t.errors.codes.camera_failed}
      </p>
    );
  }
  if (status.state !== "live") {
    return <p className="mt-2 text-xs text-slate-500">{t.camera.starting}</p>;
  }
  return (
    <div className="mt-2">
      <div className="flex gap-2">
        <select
          value={
            device.cameraDeviceId && status.devices.some((d) => d.id === device.cameraDeviceId)
              ? device.cameraDeviceId
              : ""
          }
          disabled={disabled}
          onChange={(e) => setCameraDevice(e.target.value || null)}
          aria-label={t.camera.device}
          className="min-w-0 flex-1 truncate rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-sm text-slate-200 outline-none focus:border-slate-600"
        >
          <option value="">{t.camera.defaultDevice}</option>
          {status.devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
        <button
          onClick={() => setPicking(true)}
          disabled={disabled}
          title={t.camera.bg.title}
          className="flex shrink-0 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-sm text-slate-200 transition hover:border-slate-600 disabled:opacity-50"
        >
          <BgSwatch id={bg} image={backgroundImageUrl(bg, customBgs)} />
          {t.camera.bg.button}
          {(effect === "slow" || effect === "failed") && bg !== "none" && (
            <AlertIcon className="h-3.5 w-3.5 text-amber-300" />
          )}
        </button>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-slate-500">{t.camera.hint}</p>
      {picking && <BackgroundPicker onClose={() => setPicking(false)} />}
    </div>
  );
}

/** বেছে নেওয়া উইন্ডো বা অংশ, আর বদলানোর বোতাম */
function TargetRow({ mode, disabled }: { mode: CaptureMode; disabled: boolean }) {
  const win = useApp((s) => s.captureWindow);
  const area = useApp((s) => s.device.captureArea);
  const openPicker = useApp((s) => s.setWindowPickerOpen);
  const selectArea = useApp((s) => s.selectArea);
  const isWindow = mode === "window";
  const chosen = isWindow ? !!win : !!area;
  const Icon = isWindow ? WindowIcon : CropIcon;
  const label = isWindow
    ? (win?.title ?? t.home.target.noWindow)
    : area
      ? t.home.target.areaSize.replace("{w}", String(area.width)).replace("{h}", String(area.height))
      : t.home.target.noArea;
  const action = isWindow
    ? chosen
      ? t.home.target.change
      : t.home.target.chooseWindow
    : chosen
      ? t.home.target.reselect
      : t.home.target.selectArea;

  return (
    <div className="mt-2 flex items-center gap-2 rounded-xl bg-slate-900 p-2 pl-3">
      <Icon className={`h-4 w-4 shrink-0 ${chosen ? "text-rose-300" : "text-slate-500"}`} />
      <span className={`min-w-0 flex-1 truncate text-sm ${chosen ? "text-slate-200" : "text-slate-500"}`} title={label}>
        {label}
        {isWindow && win?.app && <span className="ml-1.5 text-xs text-slate-500">{win.app}</span>}
      </span>
      <button
        onClick={() => (isWindow ? openPicker(true) : void selectArea())}
        disabled={disabled}
        className={`shrink-0 rounded-lg px-3 py-1 text-xs font-medium ${
          chosen ? "bg-slate-800 hover:bg-slate-700" : "bg-rose-600 hover:bg-rose-500"
        }`}
      >
        {action}
      </button>
    </div>
  );
}

/** বর্তমান ব্যাকগ্রাউন্ডের ছোট চিহ্ন */
function BgSwatch({ id, image }: { id: string; image: string | null }) {
  const b = backgroundById(id);
  const style: React.CSSProperties = image
    ? { backgroundImage: `url(${image})`, backgroundSize: "cover" }
    : b?.kind === "color"
      ? { background: swatchCss(b) }
      : {};
  const cls =
    b?.kind === "blur"
      ? "bg-gradient-to-br from-slate-400 to-slate-600 blur-[1px]"
      : b?.kind === "remove"
        ? "border border-dashed border-slate-400"
        : !b
          ? "border border-slate-600"
          : "";
  return <span className={`h-4 w-4 shrink-0 rounded-full ${cls}`} style={style} />;
}

function SectionTitle({ children }: { children: string }) {
  return <h2 className="mb-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">{children}</h2>;
}
