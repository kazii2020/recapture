import { useEffect } from "react";
import { bubble } from "../lib/camera";

/** GPU-তে encode হয় এমনটা আগে (CPU কম খরচ), না থাকলে VP8 */
const MIME_TYPES = ["video/webm;codecs=h264", "video/webm;codecs=vp8", "video/webm"];

/**
 * উইন্ডো রেকর্ডিংয়ের সময় ক্যামেরা আলাদা ফাইলে রেকর্ড করা (Rust পেছনে প্রতিটা সেগমেন্টে বসায়)।
 * প্রতি সেকেন্ডে একটা টুকরো Rust-এ যায়, তাই অ্যাপ হঠাৎ বন্ধ হলেও বেশিরভাগটা থেকে যায়।
 * Pause-এও ক্যামেরা থামে না: ভিডিওর সাথে সময় মেলে ঘড়ি দিয়ে (camera_track.rs), তাই
 * যতবার pause হোক সময় সরে যায় না।
 * `record` বন্ধ হলে শেষ টুকরো পাঠিয়ে মূল উইন্ডোকে "rec-done" জানায়।
 */
export function useCameraRecorder(record: boolean, source: () => MediaStream | null) {
  useEffect(() => {
    if (!record) return;
    const stream = source();
    const mimeType = MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
    if (!stream || !mimeType) {
      // রেকর্ড করা গেল না: মূল উইন্ডো যেন অপেক্ষায় আটকে না থাকে
      return () => void bubble.recDone();
    }

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
    } catch {
      return () => void bubble.recDone();
    }
    const startedMs = Date.now();
    // টুকরোগুলো ক্রমানুসারে যায় (ফাইলে পরপর লেখা হয়)
    let chain: Promise<unknown> = Promise.resolve();
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      const blob = e.data;
      chain = chain
        .then(async () => bubble.sendChunk(new Uint8Array(await blob.arrayBuffer()), startedMs))
        .catch(() => {});
    };
    rec.onstop = () => void chain.then(() => bubble.recDone());
    rec.start(1000);

    return () => {
      if (rec.state !== "inactive") rec.stop();
      else void chain.then(() => bubble.recDone());
    };
    // source প্রতিবার নতুন function; রেকর্ডিং শুধু record বদলালে শুরু/শেষ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record]);
}
