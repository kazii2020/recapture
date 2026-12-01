import { useEffect, useRef, useState } from "react";
import { bubble, type CameraConfig, type CameraErrorCode } from "../lib/camera";
import { EffectRenderer, type EffectOptions } from "./effects";
import { useCameraRecorder } from "./useCameraRecorder";
import { t } from "../locales";

/**
 * স্ক্রিনের কোণের ক্যামেরা বাবল। উইন্ডোটা স্বচ্ছ, তাই শুধু গোল (বা চারকোনা) ভিডিওটা দেখা যায়।
 * যেকোনো জায়গা ধরে টেনে সরানো যায়। রেকর্ডিংয়ের আগে মাউস রাখলে নিচে ছোট বোতাম আসে।
 */
export function CameraBubble() {
  const [config, setConfig] = useState<CameraConfig | null>(null);
  const [error, setError] = useState<CameraErrorCode | null>(null);
  const [live, setLive] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<EffectRenderer | null>(null);

  // মূল উইন্ডো থেকে সেটিং আসে; প্রস্তুত হলে "hello" পাঠিয়ে চাওয়া হয়
  useEffect(() => {
    let off: (() => void) | undefined;
    void bubble.onConfig(setConfig).then((un) => {
      off = un;
      void bubble.hello();
    });
    return () => off?.();
  }, []);

  const deviceId = config?.deviceId ?? null;
  const ready = config !== null;

  useEffect(() => {
    if (!ready) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    setLive(false);
    setError(null);
    void bubble.status({ state: "starting" });

    const open = (id: string | null) =>
      navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...(id ? { deviceId: { exact: id } } : {}),
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      });

    (async () => {
      let fellBack = false;
      try {
        try {
          stream = await open(deviceId);
        } catch (e) {
          // সেভ করা ক্যামেরা খুলে ফেলা হয়েছে: Windows-এর ডিফল্ট ক্যামেরা
          if (!deviceId || !["NotFoundError", "OverconstrainedError"].includes((e as Error).name)) throw e;
          stream = await open(null);
          fellBack = true;
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        track.addEventListener("ended", () => {
          setLive(false);
          setError("camera_lost");
          void bubble.status({ state: "error", error: "camera_lost", detail: track.label });
        });
        if (video.current) video.current.srcObject = stream;
        setLive(true);
        // অনুমতি পাওয়ার পরেই ক্যামেরাগুলোর নাম জানা যায়
        const devices = (await navigator.mediaDevices.enumerateDevices())
          .filter((d) => d.kind === "videoinput")
          .map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
        void bubble.status({
          state: "live",
          devices,
          activeId: track.getSettings().deviceId ?? "",
          activeLabel: track.label,
          fellBack,
        });
      } catch (e) {
        if (cancelled) return;
        const code = errorCode(e);
        setError(code);
        void bubble.status({ state: "error", error: code, detail: String((e as Error)?.message ?? e) });
      }
    })();

    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [ready, deviceId]);

  // ব্যাকগ্রাউন্ড ইফেক্ট বা আলো ঠিক করা চালু থাকলে ভিডিওর বদলে canvas-এ আঁকা হয়
  const effectOpts: EffectOptions | null =
    config && (config.bg !== "none" || config.light)
      ? { bg: config.bg, bgImage: config.bgImage, light: config.light, recording: config.recording }
      : null;
  const useCanvas = live && effectOpts !== null;
  const effectKey = effectOpts ? JSON.stringify({ ...effectOpts, bgImage: effectOpts.bgImage?.length }) : "";

  useEffect(() => {
    if (!useCanvas || !video.current || !canvas.current || !effectOpts) {
      if (renderer.current) {
        renderer.current.stop();
        renderer.current = null;
      }
      if (!useCanvas) void bubble.effect("off");
      return;
    }
    if (renderer.current) {
      void renderer.current.update(effectOpts);
      return;
    }
    const r = new EffectRenderer(video.current, canvas.current, effectOpts, (s) => void bubble.effect(s));
    renderer.current = r;
    void r.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useCanvas, effectKey]);

  // বন্ধ হলে আঁকা থামানো
  useEffect(() => () => renderer.current?.stop(), []);

  // ইফেক্ট ছাড়া: ক্যামেরার ফ্রেম canvas-এ আকৃতি অনুযায়ী কেটে আঁকা (কাঁচা <video> দেখানো হয় না)
  const rounded = config?.shape === "rounded";
  usePlainDraw(live && !useCanvas, video, canvas, rounded);

  // canvas-এর আসল pixel মাপ = দেখানো মাপ × স্ক্রিনের DPI
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const fit = () => {
      const px = Math.round(el.clientWidth * devicePixelRatio);
      if (px > 0 && el.width !== px) el.width = el.height = px;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // উইন্ডো রেকর্ডিং: ক্যামেরা আলাদা ফাইলে (ইফেক্ট থাকলে ইফেক্টসহ canvas, নইলে সরাসরি ক্যামেরা)
  useCameraRecorder(!!config?.record && live, () =>
    useCanvas && canvas.current
      ? canvas.current.captureStream(30)
      : ((video.current?.srcObject as MediaStream | null) ?? null),
  );

  const removed = useCanvas && config?.bg === "remove";
  const shape = config?.shape === "rounded" ? "rounded-[22%]" : "rounded-full";
  const controls = !!config && !config.recording;

  return (
    <div className="group relative h-full w-full p-1.5">
      <div
        className={`relative h-full w-full overflow-hidden ${
          // ব্যাকগ্রাউন্ড সরানো: ফ্রেম ছাড়া, শুধু মানুষটা স্ক্রিনের উপর ভাসে
          removed ? "" : "bg-slate-900 shadow-[0_4px_14px_rgba(0,0,0,0.45)] ring-[3px] ring-white/90"
        } ${shape}`}
      >
        {/* শুধু ফ্রেমের উৎস, নিজে কখনো দেখা যায় না: সরাসরি দেখালে Windows একে আলাদা hardware
            plane-এ পাঠাতে পারে, তখন গোল কাটা বাদ পড়ে আর রেকর্ডিংয়ে বর্গাকার ছবি আসে */}
        <video ref={video} autoPlay muted playsInline className="h-full w-full opacity-0" />
        <canvas
          ref={canvas}
          className={`absolute inset-0 h-full w-full transition-opacity duration-300 ${live ? "opacity-100" : "opacity-0"}`}
          style={{
            transform: config?.mirror ? "scaleX(-1)" : undefined,
            clipPath: rounded ? "inset(0 round 22%)" : "circle(50%)",
          }}
        />
        {!live && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-white/80">
            <CamIcon className={`h-7 w-7 ${error ? "" : "animate-pulse"}`} />
            {error && <span className="text-[11px] leading-tight font-medium">{t.camera.bubbleErrors[error]}</span>}
          </div>
        )}
        {/* পুরো বাবল ধরে টেনে সরানো যায় */}
        <div data-tauri-drag-region className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      </div>

      {controls && (
        <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full bg-black/70 p-1 opacity-0 backdrop-blur transition-opacity group-hover:opacity-100">
          <Ctrl label={t.camera.size} onClick={() => void bubble.action("size")}>
            <span className="text-[11px] font-bold">{config.size.toUpperCase()}</span>
          </Ctrl>
          <Ctrl label={t.camera.shape} onClick={() => void bubble.action("shape")}>
            {config.shape === "circle" ? (
              <span className="h-3 w-3 rounded-[3px] border-2 border-current" />
            ) : (
              <span className="h-3 w-3 rounded-full border-2 border-current" />
            )}
          </Ctrl>
          <Ctrl label={t.camera.mirror} onClick={() => void bubble.action("mirror")}>
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M12 3v18M8 7 4 12l4 5M16 7l4 5-4 5" />
            </svg>
          </Ctrl>
          <Ctrl label={t.camera.off} onClick={() => void bubble.action("close")}>
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </Ctrl>
        </div>
      )}
    </div>
  );
}

/**
 * ইফেক্ট ছাড়া ক্যামেরা দেখানো: প্রতিটা নতুন ফ্রেম canvas-এ আঁকা (object-cover-এর মতো মাঝখান থেকে
 * কেটে), আর বাবলের আকৃতির বাইরের pixel একদম স্বচ্ছ রাখা। CSS-এর গোল কাটার উপর নির্ভর না করায়
 * স্ক্রিন রেকর্ডিংয়ে কখনো বর্গাকার কালো কোণ আসে না। নতুন ফ্রেম এলেই শুধু আঁকা হয় (বাড়তি CPU নেই)।
 */
function usePlainDraw(
  active: boolean,
  video: React.RefObject<HTMLVideoElement | null>,
  canvas: React.RefObject<HTMLCanvasElement | null>,
  rounded: boolean,
) {
  useEffect(() => {
    const v = video.current;
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!active || !v || !c || !ctx) return;
    let stopped = false;
    let handle = 0;
    const perFrame = "requestVideoFrameCallback" in v;

    const draw = () => {
      const w = c.width;
      const h = c.height;
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      if (!w || !h || !vw || !vh) return;
      const scale = Math.max(w / vw, h / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      if (rounded) ctx.roundRect(0, 0, w, h, w * 0.22);
      else ctx.arc(w / 2, h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
      ctx.restore();
    };
    const loop = () => {
      if (stopped) return;
      draw();
      handle = perFrame ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
    };
    loop();

    return () => {
      stopped = true;
      if (perFrame) v.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      ctx.clearRect(0, 0, c.width, c.height);
    };
  }, [active, video, canvas, rounded]);
}

function Ctrl({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className="flex h-6 w-6 items-center justify-center rounded-full text-white/90 hover:bg-white/20 hover:text-white"
    >
      {children}
    </button>
  );
}

function CamIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      <path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}

function errorCode(e: unknown): CameraErrorCode {
  switch ((e as Error)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "camera_denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "camera_not_found";
    case "NotReadableError":
    case "AbortError":
      return "camera_busy";
    default:
      return "camera_failed";
  }
}
