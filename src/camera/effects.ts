// ক্যামেরার ব্যাকগ্রাউন্ড ইফেক্ট: MediaPipe Selfie Segmentation (GPU, ইন্টারনেট ছাড়াই) দিয়ে মানুষটাকে
// আলাদা করা, তারপর Canvas2D দিয়ে পেছনে ব্লার/রঙ/ছবি বসানো। আলো ঠিক করাও এখানে।
//
// গতি: ক্যামেরার ছবি থেকে শুধু বাবলের বর্গাকার অংশটা 256×256-এ ছোট করে মডেলে যায়, তাই মাস্ক আর
// বাবল একই জায়গার। কম্পিউটার ধীর হলে ধাপে ধাপে কাজ কমে: প্রতি ২ ফ্রেমে মাস্ক → ব্লার হালকা →
// শেষে মূল উইন্ডোকে "ধীর" জানানো (ব্যবহারকারী বন্ধ করতে পারে)। রেকর্ডিং চলার সময় স্ক্রিন রেকর্ডিং
// আগে গুরুত্ব পায়: মাস্ক তখন সবসময় প্রতি ২ ফ্রেমে।

import { FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";
import { backgroundById, type CameraBg } from "../lib/backgrounds";

export type EffectState = "off" | "loading" | "on" | "slow" | "failed";

export interface EffectOptions {
  bg: CameraBg;
  /** ছবির ব্যাকগ্রাউন্ড হলে তার URL (অ্যাপের নিজের, বা ব্যবহারকারীর data: URL) */
  bgImage: string | null;
  light: boolean;
  recording: boolean;
}

/** মডেলে যাওয়া ছবির মাপ (selfie_segmenter-এর নিজের মাপ) */
const MODEL_PX = 256;

let segmenterPromise: Promise<ImageSegmenter> | null = null;

/** মডেল একবারই লোড হয় (GPU না চললে CPU) */
function loadSegmenter(): Promise<ImageSegmenter> {
  segmenterPromise ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks("/mediapipe");
    const make = (delegate: "GPU" | "CPU") =>
      ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: "/mediapipe/selfie_segmenter.tflite", delegate },
        runningMode: "VIDEO",
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });
    try {
      return await make("GPU");
    } catch {
      return await make("CPU");
    }
  })();
  segmenterPromise.catch(() => (segmenterPromise = null));
  return segmenterPromise;
}

/** ছবি লোড, একই URL বারবার নয় */
const images = new Map<string, Promise<HTMLImageElement>>();
function loadImage(url: string): Promise<HTMLImageElement> {
  let p = images.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("image_failed"));
      img.src = url;
    });
    images.set(url, p);
    p.catch(() => images.delete(url));
  }
  return p;
}

/** বর্গের ভেতরে "cover" করে বসানোর উৎস-আয়তক্ষেত্র */
function coverRect(w: number, h: number) {
  const side = Math.min(w, h);
  return { sx: (w - side) / 2, sy: (h - side) / 2, side };
}

export class EffectRenderer {
  private segmenter: ImageSegmenter | null = null;
  private opts: EffectOptions;
  private running = false;
  private frameHandle = 0;
  private frameNo = 0;

  /** মডেলে পাঠানোর জন্য ছোট ছবি */
  private input = document.createElement("canvas");
  /** মানুষের মাস্ক (alpha) */
  private mask = document.createElement("canvas");
  private hasMask = false;
  /** মানুষটা, পেছন বাদে */
  private person = document.createElement("canvas");
  /** আলো মাপার জন্য খুব ছোট ছবি */
  private probe = document.createElement("canvas");
  private maskPixels: ImageData;

  private image: HTMLImageElement | null = null;
  private imageUrl: string | null = null;

  /** গতি মাপা: মডেলের সময়ের চলমান গড় (ms) */
  private segMs = 0;
  /** 0 = পুরো মান, 1 = প্রতি ২ ফ্রেমে মাস্ক, 2 = তার উপর হালকা ব্লার, 3 = ধীর (জানানো হয়েছে) */
  private level = 0;
  private slowFrames = 0;
  private fastFrames = 0;
  private brightness = 1;

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
    opts: EffectOptions,
    private onState: (s: EffectState) => void,
  ) {
    this.opts = opts;
    this.input.width = this.input.height = MODEL_PX;
    this.mask.width = this.mask.height = MODEL_PX;
    this.probe.width = this.probe.height = 24;
    this.maskPixels = new ImageData(MODEL_PX, MODEL_PX);
    // মাস্কের রঙ সাদা, শুধু alpha বদলায়
    this.maskPixels.data.fill(255);
  }

  /** দরকার হলে মডেল লোড করে আঁকা শুরু */
  async start() {
    this.running = true;
    if (this.needsMask()) await this.ensureSegmenter();
    if (!this.running) return;
    await this.prepareImage();
    this.report();
    this.loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.frameHandle);
    this.video.cancelVideoFrameCallback?.(this.frameHandle);
  }

  async update(opts: EffectOptions) {
    const maskBefore = this.needsMask();
    this.opts = opts;
    if (opts.bg !== "none") this.level = Math.min(this.level, 2);
    if (!maskBefore && this.needsMask()) await this.ensureSegmenter();
    await this.prepareImage();
    this.report();
  }

  private needsMask() {
    return this.opts.bg !== "none";
  }

  private async ensureSegmenter() {
    if (this.segmenter) return;
    this.onState("loading");
    try {
      this.segmenter = await loadSegmenter();
    } catch {
      this.onState("failed");
    }
  }

  private async prepareImage() {
    const url = backgroundById(this.opts.bg)?.kind === "image" ? this.opts.bgImage : null;
    if (url === this.imageUrl) return;
    this.imageUrl = url;
    this.image = null;
    if (url) this.image = await loadImage(url).catch(() => null);
  }

  private report() {
    if (!this.needsMask()) return this.onState(this.opts.light ? "on" : "off");
    if (!this.segmenter) return this.onState("failed");
    this.onState(this.level >= 3 ? "slow" : "on");
  }

  /** প্রতিটা নতুন ক্যামেরা ফ্রেমে একবার (requestVideoFrameCallback), না থাকলে rAF */
  private loop = () => {
    if (!this.running) return;
    try {
      this.draw();
    } catch {
      // একটা ফ্রেমের ভুলে পুরো ইফেক্ট থামানো নয়
    }
    this.frameHandle =
      "requestVideoFrameCallback" in this.video
        ? this.video.requestVideoFrameCallback(this.loop)
        : requestAnimationFrame(this.loop);
  };

  private draw() {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    const size = this.canvas.width;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const { sx, sy, side } = coverRect(v.videoWidth, v.videoHeight);
    this.frameNo++;

    if (this.opts.light && this.frameNo % 15 === 1) this.measureLight(sx, sy, side);
    const lightFilter = this.opts.light
      ? `brightness(${this.brightness.toFixed(3)}) contrast(1.06) saturate(1.08)`
      : "none";

    // ইফেক্ট নেই, শুধু আলো ঠিক করা
    if (!this.needsMask() || !this.segmenter) {
      ctx.filter = lightFilter;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(v, sx, sy, side, side, 0, 0, size, size);
      ctx.filter = "none";
      return;
    }

    // রেকর্ডিংয়ে বা ধীর কম্পিউটারে মাস্ক প্রতি ২ ফ্রেমে একবার
    const everyOther = this.opts.recording || this.level >= 1;
    if (!this.hasMask || !everyOther || this.frameNo % 2 === 0) this.segment(sx, sy, side);
    if (!this.hasMask) return;

    // ১) পেছনের অংশ
    ctx.save();
    ctx.clearRect(0, 0, size, size);
    this.drawBackground(ctx, size, sx, sy, side);
    ctx.restore();

    // ২) মানুষটা: আগে মাস্ক (কিনারা একটু নরম), তারপর তার ভেতরেই ক্যামেরার ছবি
    const p = this.person;
    if (p.width !== size) p.width = p.height = size;
    const pc = p.getContext("2d")!;
    pc.globalCompositeOperation = "copy";
    pc.filter = `blur(${Math.max(1, size / 200).toFixed(1)}px)`;
    pc.drawImage(this.mask, 0, 0, size, size);
    pc.filter = lightFilter;
    pc.globalCompositeOperation = "source-in";
    pc.drawImage(v, sx, sy, side, side, 0, 0, size, size);
    pc.globalCompositeOperation = "source-over";
    pc.filter = "none";

    ctx.drawImage(p, 0, 0);
  }

  private drawBackground(ctx: CanvasRenderingContext2D, size: number, sx: number, sy: number, side: number) {
    const bg = backgroundById(this.opts.bg);
    if (!bg || bg.kind === "remove") return; // স্বচ্ছ: শুধু মানুষটা ভাসবে
    if (bg.kind === "blur") {
      // হালকা কম্পিউটারে জোরালো ব্লারও হালকা হয়ে যায়
      const strength = this.level >= 2 ? Math.min(bg.blur, 6) : bg.blur;
      const px = (strength * size) / 220;
      // ব্লারের কিনারা কালচে না হতে ছবিটা একটু বড় করে আঁকা
      const pad = px * 2;
      ctx.filter = `blur(${px.toFixed(1)}px)`;
      ctx.drawImage(this.video, sx, sy, side, side, -pad, -pad, size + pad * 2, size + pad * 2);
      ctx.filter = "none";
      return;
    }
    if (bg.kind === "color") {
      const [a, b] = bg.colors;
      if (!b) {
        ctx.fillStyle = a;
      } else {
        const g = ctx.createLinearGradient(0, 0, size, size);
        g.addColorStop(0, a);
        g.addColorStop(1, b);
        ctx.fillStyle = g;
      }
      ctx.fillRect(0, 0, size, size);
      return;
    }
    // ছবি
    const img = this.image;
    if (!img) {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, size, size);
      return;
    }
    const c = coverRect(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, c.sx, c.sy, c.side, c.side, 0, 0, size, size);
  }

  private segment(sx: number, sy: number, side: number) {
    const ic = this.input.getContext("2d", { willReadFrequently: false })!;
    ic.drawImage(this.video, sx, sy, side, side, 0, 0, MODEL_PX, MODEL_PX);
    const t0 = performance.now();
    this.segmenter!.segmentForVideo(this.input, t0, (result) => {
      const conf = result.confidenceMasks?.[0];
      if (!conf) return;
      const values = conf.getAsFloat32Array();
      const px = this.maskPixels.data;
      for (let i = 0; i < values.length; i++) {
        // নরম কিনারা: ০.৩-এর নিচে পুরো পেছন, ০.৭-এর উপরে পুরো মানুষ
        const a = (values[i] - 0.3) / 0.4;
        px[i * 4 + 3] = a <= 0 ? 0 : a >= 1 ? 255 : a * 255;
      }
      this.mask.getContext("2d")!.putImageData(this.maskPixels, 0, 0);
      this.hasMask = true;
    });
    this.adapt(performance.now() - t0);
  }

  /** কম্পিউটারের গতি দেখে কাজ বাড়ানো-কমানো */
  private adapt(ms: number) {
    this.segMs = this.segMs ? this.segMs * 0.9 + ms * 0.1 : ms;
    // ৩০fps-এ এক ফ্রেমে ৩৩ms; মডেল তার অর্ধেকের বেশি নিলে স্ক্রিন রেকর্ডিং চাপে পড়ে
    const budget = this.level === 0 ? 16 : 28;
    if (this.segMs > budget) {
      this.fastFrames = 0;
      if (++this.slowFrames > 45 && this.level < 3) {
        this.level++;
        this.slowFrames = 0;
        this.report();
      }
    } else if (this.segMs < budget * 0.5) {
      this.slowFrames = 0;
      // অনেকক্ষণ ভালো চললে এক ধাপ ফেরা (৩ = জানানো হয়েছে, সেখান থেকে নিজে ফেরে না)
      if (++this.fastFrames > 300 && this.level > 0 && this.level < 3) {
        this.level--;
        this.fastFrames = 0;
      }
    }
  }

  /** মুখের দিকের গড় উজ্জ্বলতা দেখে ধীরে ধীরে brightness ঠিক করা */
  private measureLight(sx: number, sy: number, side: number) {
    const c = this.probe.getContext("2d", { willReadFrequently: true })!;
    // মাঝের অংশ (সাধারণত মুখ)
    const inset = side * 0.25;
    c.drawImage(this.video, sx + inset, sy + inset, side - inset * 2, side - inset * 2, 0, 0, 24, 24);
    const d = c.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const luma = sum / (d.length / 4) / 255;
    // লক্ষ্য ~০.৫৫; অন্ধকার ঘরে বেশি বাড়ে, কিন্তু ১.৭-এর বেশি নয় (তাতে দানা দেখা যায়)
    const want = Math.min(1.7, Math.max(0.85, 0.55 / Math.max(luma, 0.05)));
    this.brightness += (want - this.brightness) * 0.35;
  }
}
