import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "../store/app";
import { t } from "../locales";
import { num, formatDuration } from "../lib/format";
import { LevelMeter } from "../components/LevelMeter";
import {
  AlertIcon,
  LockIcon,
  MicIcon,
  MuteIcon,
  PauseIcon,
  PenIcon,
  PlayIcon,
  SpeakerIcon,
  WebcamIcon,
  WebcamOffIcon,
} from "../components/Icons";
import { Kbd } from "../components/Kbd";

/** মাইক এতক্ষণ একদম চুপ থাকলে সতর্কবার্তা */
const MIC_SILENT_MS = 15_000;
const MIC_SILENT_PEAK = 0.004; // ≈ -48 dB

export function Recording() {
  const progress = useApp((s) => s.progress);
  const since = useApp((s) => s.recordingSince);
  const stop = useApp((s) => s.stop);
  const levels = useApp((s) => s.levels);
  const prefs = useApp((s) => s.prefs);
  const annotating = useApp((s) => s.annotating);
  const toggleAnnotate = useApp((s) => s.toggleAnnotate);
  const report = useApp((s) => s.audioReport);
  const hasAudio = useApp((s) => s.recordingHasAudio);
  const warnings = useApp((s) => s.audioWarnings);
  const pausedAt = useApp((s) => s.pausedAt);
  const pauseBusy = useApp((s) => s.pauseBusy);
  const togglePause = useApp((s) => s.togglePause);
  const cameraHidden = useApp((s) => s.cameraHidden);
  const toggleCameraHidden = useApp((s) => s.toggleCameraHidden);
  const cameraLive = useApp((s) => s.cameraStatus.state !== "off");
  const fpsLowered = useApp((s) => s.fpsLowered);
  const paused = pausedAt !== null;
  // উইন্ডো রেকর্ডিংয়ে ক্যামেরা আলাদা রেকর্ড হয়, তাই লুকানোর বোতাম শুধু স্ক্রিন/অংশ রেকর্ডিংয়ে
  const cameraToggle = prefs.cameraEnabled && cameraLive && prefs.captureMode !== "window";
  const [now, setNow] = useState(Date.now());
  const lastMicSound = useRef(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (levels.mic > MIC_SILENT_PEAK) lastMicSound.current = Date.now();
  }, [levels.mic]);

  // pause-এর সময়টা "মাইক চুপ" হিসেবে ধরা হবে না
  useEffect(() => {
    lastMicSound.current = Date.now();
  }, [pausedAt]);

  const elapsed = since ? (pausedAt ?? now) - since : 0;
  const totalFrames = progress ? progress.frame + progress.dropFrames : 0;
  const dropRatio = totalFrames > 0 ? progress!.dropFrames / totalFrames : 0;
  // শুরুর কয়েক সেকেন্ড বাদ দিয়ে, গতি real-time-এর নিচে বা ২%-এর বেশি ফ্রেম বাদ পড়লে সতর্কবার্তা
  // একটা উইন্ডো রেকর্ড করলে উইন্ডো না বদলালে নতুন ফ্রেম আসে না, তাই গতি কম দেখানোটা সমস্যা নয়
  const strained =
    !paused &&
    prefs.captureMode !== "window" &&
    !!progress && progress.outTimeMs > 5000 && (progress.speed < 0.95 || dropRatio > 0.02);

  const micOn = hasAudio && prefs.micEnabled && !!report?.mic.running;
  const systemOn = hasAudio && prefs.systemAudioEnabled && !!report?.system.running;
  const micSilent = !paused && micOn && !warnings.micLost && now - lastMicSound.current > MIC_SILENT_MS;

  const notices = [
    // fps কমানোর পর একই চাপের সতর্কবার্তা দুবার নয়
    fpsLowered && t.recording.fpsLowered(num(fpsLowered.from), num(fpsLowered.to)),
    strained && !fpsLowered && t.recording.strained,
    micSilent && t.recording.micSilent,
    warnings.micLost && t.recording.micLost,
    warnings.systemLost && t.recording.systemLost,
    warnings.sinkLost && t.recording.sinkLost,
  ].filter(Boolean) as string[];

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center overflow-y-auto px-5 py-5">
      {paused ? (
        <div className="flex items-center gap-2 rounded-full bg-amber-500/15 px-4 py-1.5 text-sm text-amber-300">
          <PauseIcon className="h-3 w-3" />
          {t.recording.paused}
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-full bg-rose-500/15 px-4 py-1.5 text-sm text-rose-300">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-500" />
          {t.recording.live}
        </div>
      )}

      <div
        className={`mt-5 font-mono text-6xl font-light tabular-nums ${paused ? "animate-pulse text-slate-400" : ""}`}
      >
        {formatDuration(elapsed)}
      </div>

      <div className="mt-5 grid w-full grid-cols-3 gap-2 text-center">
        <Stat label={t.recording.fps} value={progress ? num(Math.round(progress.fps)) : "—"} />
        <Stat
          label={t.recording.dropped}
          value={progress ? num(progress.dropFrames) : "—"}
          warn={dropRatio > 0.02}
        />
        <Stat
          label={t.recording.speed}
          value={progress ? num(`${progress.speed.toFixed(2)}x`) : "—"}
          warn={!!progress && progress.outTimeMs > 5000 && progress.speed < 0.95}
        />
      </div>

      <div className="mt-4 flex w-full flex-col gap-2.5 rounded-xl bg-slate-900 p-3">
        {hasAudio ? (
          <>
            {micOn && <MeterRow icon={<MicIcon className="h-4 w-4" />} label={t.audio.mic} peak={levels.mic} />}
            {systemOn && (
              <MeterRow icon={<SpeakerIcon className="h-4 w-4" />} label={t.audio.system} peak={levels.system} />
            )}
          </>
        ) : (
          <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
            <MuteIcon className="h-3.5 w-3.5" /> {t.recording.noAudio}
          </p>
        )}
      </div>

      {paused && (
        <p className="mt-3 w-full rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-center text-sm leading-relaxed text-slate-300">
          {t.recording.pausedHint}
        </p>
      )}

      {notices.map((n) => (
        <p
          key={n}
          className="mt-3 flex w-full gap-2 rounded-xl border border-amber-800 bg-amber-950/50 p-3 text-sm leading-relaxed text-amber-200"
        >
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{n}</span>
        </p>
      ))}

      <div className="mt-auto flex w-full flex-col gap-2.5 pt-4">
        <div className={`grid gap-2 ${cameraToggle ? "grid-cols-2" : "grid-cols-1"}`}>
          <button
            onClick={() => void toggleAnnotate()}
            disabled={prefs.captureMode === "window"}
            title={prefs.captureMode === "window" ? t.annotate.inWindow : t.annotate.openHint}
            aria-pressed={annotating}
            className={`flex items-center justify-center gap-2 rounded-2xl border py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
              annotating
                ? "border-rose-500 bg-rose-500/15 text-rose-200"
                : "border-slate-700 text-slate-200 hover:bg-slate-800"
            }`}
          >
            <PenIcon className="h-4 w-4" />
            {annotating ? t.annotate.close : t.annotate.open}
            {prefs.captureMode !== "window" && <Kbd role="draw" />}
          </button>
          {cameraToggle && (
            <button
              onClick={toggleCameraHidden}
              aria-pressed={cameraHidden}
              className={`flex items-center justify-center gap-2 rounded-2xl border py-2.5 text-sm font-medium transition ${
                cameraHidden
                  ? "border-amber-600 bg-amber-500/10 text-amber-200"
                  : "border-slate-700 text-slate-200 hover:bg-slate-800"
              }`}
            >
              {cameraHidden ? <WebcamIcon className="h-4 w-4" /> : <WebcamOffIcon className="h-4 w-4" />}
              {cameraHidden ? t.hotkeys.showCamera : t.hotkeys.hideCamera}
              <Kbd role="camera" />
            </button>
          )}
        </div>
        <div className="grid grid-cols-[2fr_3fr] gap-2">
          <button
            onClick={() => void togglePause()}
            disabled={pauseBusy}
            className={`flex items-center justify-center gap-2.5 rounded-2xl py-3.5 text-lg font-semibold transition disabled:opacity-60 ${
              paused
                ? "bg-rose-600 text-white hover:bg-rose-500"
                : "bg-slate-800 text-slate-100 hover:bg-slate-700"
            }`}
          >
            {paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
            {paused ? t.recording.resume : t.recording.pause}
            <Kbd role="pause" />
          </button>
          <button
            onClick={() => void stop()}
            disabled={pauseBusy}
            className="flex items-center justify-center gap-3 rounded-2xl bg-slate-100 py-3.5 text-lg font-semibold text-slate-900 transition hover:bg-white disabled:opacity-60"
          >
            <span className="h-4 w-4 rounded-sm bg-rose-600" />
            {t.recording.stop}
            <Kbd role="stop" />
          </button>
        </div>
        <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
          <LockIcon className="h-3.5 w-3.5" /> {t.recording.hiddenNote}
        </p>
      </div>
    </div>
  );
}

function MeterRow({ icon, label, peak }: { icon: ReactNode; label: string; peak: number }) {
  return (
    <div className="flex items-center gap-3" title={label}>
      <span className="flex w-5 justify-center text-slate-400">{icon}</span>
      <LevelMeter peak={peak} />
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-slate-900 py-3">
      <div className={`text-lg font-semibold tabular-nums ${warn ? "text-amber-400" : ""}`}>
        {value}
      </div>
      <div className="mt-0.5 text-xs text-slate-500">{label}</div>
    </div>
  );
}
