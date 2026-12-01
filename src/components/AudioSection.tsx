import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import { LevelMeter } from "./LevelMeter";
import { Toggle } from "./Toggle";
import { AlertIcon, MicIcon, SparklesIcon, SpeakerIcon } from "./Icons";
import type { SourceReport } from "../lib/types";

export function AudioSection({ disabled }: { disabled: boolean }) {
  const prefs = useApp((s) => s.prefs);
  const device = useApp((s) => s.device);
  const devices = useApp((s) => s.audioDevices);
  const report = useApp((s) => s.audioReport);
  const levels = useApp((s) => s.levels);
  const setMicEnabled = useApp((s) => s.setMicEnabled);
  const setSystemAudioEnabled = useApp((s) => s.setSystemAudioEnabled);
  const setMicDevice = useApp((s) => s.setMicDevice);
  const setMix = useApp((s) => s.setMix);

  const defaultMic = devices?.inputs.find((d) => d.isDefault);

  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
        {t.audio.title}
      </h2>
      <div className="flex flex-col gap-2.5 rounded-2xl bg-slate-900 p-3">
        {/* মাইক */}
        <div className="flex items-center gap-3">
          <MicIcon className="h-5 w-5 shrink-0 text-slate-300" />
          <span className="flex-1 text-sm font-medium">{t.audio.mic}</span>
          <Toggle
            checked={prefs.micEnabled}
            onChange={setMicEnabled}
            disabled={disabled}
            label={t.audio.mic}
          />
        </div>
        {prefs.micEnabled && (
          <div className="flex flex-col gap-2 pl-8">
            <select
              value={device.micDeviceId ?? ""}
              onChange={(e) => setMicDevice(e.target.value || null)}
              disabled={disabled}
              className="w-full truncate rounded-lg bg-slate-800 px-2 py-1.5 text-xs text-slate-200 outline-none"
            >
              <option value="">
                {t.audio.defaultMic}
                {defaultMic ? ` (${defaultMic.name})` : ""}
              </option>
              {devices?.inputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <div className="flex flex-col gap-1">
              <LevelMeter peak={levels.mic} active={!!report?.mic.running} />
              <Volume
                value={prefs.micVolume}
                onChange={(micVolume) => setMix({ micVolume })}
              />
            </div>
            {/* নয়েজ কমানো শুধু মাইকে কাজ করে, তাই মাইকের ভেতরেই */}
            <div className="flex items-center gap-2" title={t.audio.noiseHint}>
              <SparklesIcon className="h-4 w-4 shrink-0 text-slate-400" />
              <div className="min-w-0 flex-1 leading-tight">
                <span className="text-xs font-medium text-slate-200">{t.audio.noise}</span>
                <span className="ml-1.5 text-[11px] text-slate-500">{t.audio.noiseShort}</span>
              </div>
              <Toggle
                checked={prefs.noiseSuppression}
                onChange={(noiseSuppression) => setMix({ noiseSuppression })}
                label={t.audio.noise}
              />
            </div>
            <SourceProblem report={report?.mic} savedName={device.micDeviceName} />
          </div>
        )}

        <div className="h-px bg-slate-800" />

        {/* কম্পিউটারের সাউন্ড */}
        <div className="flex items-center gap-3">
          <SpeakerIcon className="h-5 w-5 shrink-0 text-slate-300" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t.audio.system}</div>
            {prefs.systemAudioEnabled && devices?.output && (
              <div className="truncate text-xs text-slate-500">{devices.output.name}</div>
            )}
          </div>
          <Toggle
            checked={prefs.systemAudioEnabled}
            onChange={setSystemAudioEnabled}
            disabled={disabled}
            label={t.audio.system}
          />
        </div>
        {prefs.systemAudioEnabled && (
          <div className="flex flex-col gap-2 pl-8">
            <div className="flex flex-col gap-1">
              <LevelMeter peak={levels.system} active={!!report?.system.running} />
              <Volume
                value={prefs.systemVolume}
                onChange={(systemVolume) => setMix({ systemVolume })}
              />
            </div>
            <SourceProblem report={report?.system} />
          </div>
        )}

        {!prefs.micEnabled && !prefs.systemAudioEnabled && (
          <p className="flex gap-1.5 text-xs leading-relaxed text-amber-300">
            <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t.audio.noAudio}</span>
          </p>
        )}
      </div>
    </section>
  );
}

function Volume({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        min={0}
        max={2}
        step={0.05}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 flex-1 accent-rose-500"
        aria-label={t.audio.volume}
      />
      <span className="w-10 text-right text-xs text-slate-400 tabular-nums">
        {num(Math.round(value * 100))}%
      </span>
    </div>
  );
}

function SourceProblem({
  report,
  savedName,
}: {
  report: SourceReport | undefined;
  savedName?: string | null;
}) {
  if (!report) return null;
  if (report.error) {
    return (
      <p className="flex gap-1.5 text-xs leading-relaxed text-rose-300">
        <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{t.errors.codes[report.error.code] ?? t.errors.codes.internal}</span>
      </p>
    );
  }
  if (report.fellBack) {
    return (
      <p className="flex gap-1.5 text-xs leading-relaxed text-amber-300">
        <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{t.audio.fellBack(savedName ?? "")}</span>
      </p>
    );
  }
  return null;
}
