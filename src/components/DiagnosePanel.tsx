import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useApp } from "../store/app";
import { t } from "../locales";
import { num } from "../lib/format";
import { checks, toAppError } from "../lib/recorder";
import type { AppError, PreflightReport, Problem } from "../lib/types";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  MinusCircleIcon,
  RefreshIcon,
  TestIcon,
} from "./Icons";
import { Spinner } from "./Spinner";

type Status = "ok" | "warn" | "error" | "off";

interface Row {
  key: string;
  label: string;
  value: string;
  status: Status;
  /** যা করলে ঠিক হতে পারে */
  fix?: "choose_folder" | "unmute_mic" | "reprobe";
}

const ICON: Record<Status, ReactNode> = {
  ok: <CheckIcon className="h-4 w-4 text-emerald-400" />,
  warn: <AlertIcon className="h-4 w-4 text-amber-400" />,
  error: <AlertIcon className="h-4 w-4 text-rose-400" />,
  off: <MinusCircleIcon className="h-4 w-4 text-slate-500" />,
};

/**
 * "সমস্যা খুঁজুন": কম্পিউটারের সব কিছু একবারে পরীক্ষা করে দেখায় কোনটা ঠিক, কোনটা নয়,
 * আর কোনটা কীভাবে ঠিক হবে। সমস্যা না মিটলে পুরো তথ্য কপি করে আমাদের পাঠানো যায়।
 */
export function DiagnosePanel() {
  const open = useApp((s) => s.diagnoseOpen);
  const setOpen = useApp((s) => s.setDiagnoseOpen);
  const { prefs, device, audioReport, cameraStatus, phase } = useApp();
  const fixing = useApp((s) => s.fixing);
  const chooseFolder = useApp((s) => s.chooseFolder);
  const runProbe = useApp((s) => s.runProbe);
  const refreshDevices = useApp((s) => s.refreshDevices);
  const applyAudio = useApp((s) => s.applyAudio);
  const setFeedbackOpen = useApp((s) => s.setFeedbackOpen);
  const setChangelogOpen = useApp((s) => s.setChangelogOpen);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [copied, setCopied] = useState(false);
  const [version, setVersion] = useState("");

  const check = useCallback(async () => {
    if (!device.outputDir) return;
    setChecking(true);
    setError(null);
    setCopied(false);
    try {
      setReport(
        await checks.preflight({
          outputDir: device.outputDir,
          quality: prefs.quality,
          micEnabled: prefs.micEnabled,
          micDeviceId: device.micDeviceId,
        }),
      );
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setChecking(false);
    }
  }, [device.outputDir, device.micDeviceId, prefs.quality, prefs.micEnabled]);

  useEffect(() => {
    if (!open) return;
    void check();
    void getVersion().then(setVersion).catch(() => {});
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, check, setOpen]);

  if (!open) return null;

  const machine = device.machine;
  const rows: Row[] = [];

  // ১. রেকর্ডিং ইঞ্জিন
  rows.push(
    machine
      ? {
          key: "engine",
          label: t.diagnose.rows.engine,
          value: `${machine.encoderLabel} · ${
            machine.capture === "ddagrab" ? t.home.captureGpu : t.home.captureGdi
          }`,
          status: "ok",
          fix: "reprobe",
        }
      : {
          key: "engine",
          label: t.diagnose.rows.engine,
          value: t.diagnose.notReady,
          status: "error",
          fix: "reprobe",
        },
  );

  // ২. মাইক আর কম্পিউটারের সাউন্ড
  rows.push(
    !prefs.micEnabled
      ? { key: "mic", label: t.diagnose.rows.mic, value: t.diagnose.turnedOff, status: "off" }
      : audioReport?.mic.running
        ? {
            key: "mic",
            label: t.diagnose.rows.mic,
            value: audioReport.mic.deviceName ?? t.diagnose.working,
            status: "ok",
          }
        : {
            key: "mic",
            label: t.diagnose.rows.mic,
            value: t.diagnose.notWorking,
            status: "error",
            fix: "unmute_mic",
          },
  );
  rows.push(
    !prefs.systemAudioEnabled
      ? { key: "system", label: t.diagnose.rows.system, value: t.diagnose.turnedOff, status: "off" }
      : audioReport?.system.running
        ? {
            key: "system",
            label: t.diagnose.rows.system,
            value: audioReport.system.deviceName ?? t.diagnose.working,
            status: "ok",
          }
        : {
            key: "system",
            label: t.diagnose.rows.system,
            value: t.diagnose.notWorking,
            status: "error",
          },
  );

  // ৩. ক্যামেরা (চালু থাকলেই)
  if (prefs.cameraEnabled) {
    rows.push(
      cameraStatus.state === "live"
        ? {
            key: "camera",
            label: t.diagnose.rows.camera,
            value: cameraStatus.activeLabel ?? t.diagnose.working,
            status: "ok",
          }
        : {
            key: "camera",
            label: t.diagnose.rows.camera,
            value:
              cameraStatus.state === "error"
                ? (t.errors.codes[cameraStatus.error] ?? t.diagnose.notWorking)
                : t.camera.starting,
            status: cameraStatus.state === "error" ? "error" : "warn",
          },
    );
  }

  // ৪. সেভ ফোল্ডার আর জায়গা (রেকর্ডের আগের চেক থেকেই)
  const problems: Problem[] = report?.problems ?? [];
  const folderProblem = problems.find(
    (p) => p.code.startsWith("folder_") || p.code.startsWith("output_") || p.code.startsWith("disk_"),
  );
  rows.push({
    key: "folder",
    label: t.diagnose.rows.folder,
    value: folderProblem
      ? (t.preflight.codes[folderProblem.code] ?? folderProblem.detail)
      : report?.minutesLeft != null
        ? t.diagnose.minutesLeft(num(report.minutesLeft))
        : (device.outputDir ?? ""),
    status: folderProblem ? (folderProblem.level === "error" ? "error" : "warn") : "ok",
    fix: folderProblem ? "choose_folder" : undefined,
  });

  // ৫. বাকি যেসব সমস্যা উপরের সারিতে আসেনি
  for (const p of problems) {
    if (p === folderProblem || p.code === "mic_muted" || p.code.startsWith("mic_")) continue;
    if (p.code.startsWith("folder_") || p.code.startsWith("output_") || p.code.startsWith("disk_")) continue;
    rows.push({
      key: p.code,
      label: t.diagnose.rows.other,
      value: t.preflight.codes[p.code] ?? p.detail,
      status: p.level === "error" ? "error" : "warn",
      fix: p.fix ?? undefined,
    });
  }

  const bad = rows.filter((r) => r.status === "error" || r.status === "warn");

  /** আমাদের পাঠানোর জন্য টেকনিক্যাল তথ্য (নাম বা ইমেইল যায় না) */
  const copyInfo = async () => {
    const lines = [
      `Recapture ${version}`,
      `encoder: ${machine?.encoderLabel ?? "-"} (${machine?.encoder ?? "-"})`,
      `capture: ${machine?.capture ?? "-"} · ffmpeg: ${machine?.ffmpegVersion ?? "-"}`,
      `quality: ${prefs.quality} · mode: ${prefs.captureMode} · camera: ${prefs.cameraEnabled}`,
      `mic: ${prefs.micEnabled ? (audioReport?.mic.running ? "running" : "failed") : "off"}`,
      `system: ${prefs.systemAudioEnabled ? (audioReport?.system.running ? "running" : "failed") : "off"}`,
      `phase: ${phase}`,
      ...rows
        .filter((r) => r.status !== "ok")
        .map((r) => `! ${r.key}: ${r.value}`),
      ...(machine?.tests ?? []).map(
        (test) => `probe ${test.encoder}: ${test.ok ? test.realtimeFactor.toFixed(2) + "x" : (test.error ?? "failed")}`,
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
    } catch (e) {
      setError(toAppError(e));
    }
  };

  const doFix = async (fix: NonNullable<Row["fix"]>) => {
    if (fix === "reprobe") {
      setOpen(false);
      await runProbe();
      return;
    }
    setChecking(true);
    try {
      if (fix === "choose_folder") await chooseFolder();
      if (fix === "unmute_mic") {
        await checks.fixMic(device.micDeviceId);
        // mute সরানোর পর মাইক আবার চালু করা, নইলে সারিটা পুরনো কথাই বলত
        await refreshDevices();
        await applyAudio();
      }
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setChecking(false);
    }
    await check();
  };

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="diagnose-title"
      onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
    >
      <div className="flex max-h-full w-full max-w-lg flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <TestIcon className="h-4 w-4 text-slate-400" />
          <h2 id="diagnose-title" className="font-semibold">
            {t.diagnose.title}
          </h2>
          <button
            onClick={() => void check()}
            disabled={checking}
            title={t.diagnose.again}
            aria-label={t.diagnose.again}
            className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50"
          >
            <RefreshIcon className="h-4 w-4" />
          </button>
          <button
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={t.diagnose.close}
          >
            <CloseIcon />
          </button>
        </div>

        <p
          className={`border-b border-slate-800 px-4 py-2.5 text-sm ${
            bad.length ? "text-amber-200" : "text-emerald-300"
          }`}
        >
          {checking ? (
            <span className="flex items-center gap-2 text-slate-400">
              <Spinner className="h-4 w-4 border-2" /> {t.diagnose.checking}
            </span>
          ) : bad.length ? (
            t.diagnose.found(num(bad.length))
          ) : (
            t.diagnose.allOk
          )}
        </p>

        {error && (
          <p className="mx-4 mt-3 rounded-xl border border-rose-900 bg-rose-950/50 p-2.5 text-sm text-rose-200">
            {t.errors.codes[error.code] ?? error.detail}
          </p>
        )}

        <ul className="flex min-h-0 flex-col divide-y divide-slate-800 overflow-y-auto">
          {rows.map((r) => (
            <li key={r.key} className="flex items-start gap-2.5 px-4 py-2.5">
              <span className="mt-0.5 shrink-0">{ICON[r.status]}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs text-slate-500">{r.label}</span>
                <span
                  className={`block text-sm leading-snug ${
                    r.status === "error" ? "text-rose-100" : r.status === "warn" ? "text-amber-100" : "text-slate-200"
                  }`}
                >
                  {r.value}
                </span>
              </span>
              {r.fix && r.status !== "ok" && (
                <button
                  onClick={() => void doFix(r.fix!)}
                  disabled={!!fixing || checking}
                  className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-900 hover:bg-white disabled:opacity-60"
                >
                  {t.diagnose.fixes[r.fix]}
                </button>
              )}
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-2 border-t border-slate-800 px-4 py-3">
          <button
            onClick={() => void copyInfo()}
            className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            {copied ? t.diagnose.copied : t.diagnose.copy}
          </button>
          <button
            onClick={() => {
              setOpen(false);
              setFeedbackOpen(true);
            }}
            className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            {t.diagnose.tellUs}
          </button>
          <button
            onClick={() => {
              setOpen(false);
              setChangelogOpen(true);
            }}
            title={t.whatsNew.title}
            className="min-w-0 flex-1 truncate text-right text-[11px] text-slate-500 underline-offset-2 transition hover:text-slate-200 hover:underline"
          >
            {version && num(`v${version}`)}
          </button>
        </div>
      </div>
    </div>
  );
}
