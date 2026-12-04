# Changelog

এই ফাইলটা হাতে লিখবেন না — `changelog.json` বদলে `npm run changelog` চালান।

## v0.1.2 — 2026-12-04

A reliability fix for screen recording.

### Fixes
- Screen recording no longer freezes after a Windows admin (UAC) prompt — for example when you run an installer as administrator. Recording recovers on its own and keeps capturing the rest.

<details><summary>বাংলা</summary>

স্ক্রিন রেকর্ডিং আরও নির্ভরযোগ্য করার একটা ফিক্স।

### ঠিক করা হয়েছে
- উইন্ডোজের অ্যাডমিন অনুমতির (UAC) পর স্ক্রিন রেকর্ডিং আর আটকে যায় না — যেমন installer "Run as administrator" দিয়ে চালানোর সময়। রেকর্ডিং নিজে থেকেই আবার চালু হয়ে বাকিটা রেকর্ড করে।

</details>

## v0.1.1 — 2026-12-01

The first release of Recapture v0.1.1.

### New
- Record the whole screen, a selected area, or a single window.
- Hardware encoding picked automatically for your computer (NVENC, Quick Sync, AMF), so recording stays smooth.
- Record your microphone and the computer's own sound together, with live level meters and noise suppression.
- Camera bubble on top of window recordings, round or rounded-square, with a mirror option.
- Draw on the screen while recording: pen, highlighter, arrow, box and text.
- Save at 1x to 2x playback speed without waiting — long recordings finish in seconds.
- Save in 9:16 for Reels, Shorts and TikTok — keep the whole frame with blurred bars, or fill the frame. Your original file is kept.
- A check before every recording: disk space, microphone, and a 5-second test run.
- Report card after each recording — dropped frames, silent audio and slow spots, with no waiting.
- Library: all your recordings with thumbnails, in-app preview, rename, and delete to the Recycle Bin.
- "Find problems" panel that checks your setup and fixes what it can.
- Crash recovery: if the app or computer stops suddenly, the recording is offered back on the next launch.
- Send feedback with screenshots from inside the app, and get replies back.
- Full Bengali and English interface — switch any time.
- Automatic updates: new versions are found, signature-checked and installed from inside the app.

<details><summary>বাংলা</summary>

Recapture-এর প্রথম রিলিজ।

### নতুন
- পুরো স্ক্রিন, বেছে নেওয়া অংশ, বা একটা উইন্ডো রেকর্ড করুন।
- আপনার কম্পিউটার বুঝে নিজে থেকেই হার্ডওয়্যার এনকোডার (NVENC, Quick Sync, AMF) বেছে নেয়, তাই রেকর্ডিং আটকায় না।
- মাইক আর কম্পিউটারের নিজের সাউন্ড একসাথে রেকর্ড হয় — লাইভ লেভেল মিটার আর নয়েজ কমানোর সুবিধাসহ।
- উইন্ডো রেকর্ডিংয়ের উপর ক্যামেরা বাবল — গোল বা চৌকো, আর আয়নার মতো উল্টে দেওয়ার সুবিধা।
- রেকর্ড করার সময় স্ক্রিনে আঁকুন: কলম, হাইলাইটার, তির, বাক্স আর লেখা।
- ১x থেকে ২x স্পিডে সেভ করুন, অপেক্ষা ছাড়াই — লম্বা রেকর্ডিংও কয়েক সেকেন্ডে শেষ।
- রিলস, শর্টস আর টিকটকের জন্য ৯:১৬-তে সেভ করুন — পুরো ছবি রেখে ঝাপসা পটভূমি, বা ফ্রেম ভরে। আসল ফাইলটা থেকে যায়।
- প্রতি রেকর্ডিংয়ের আগে চেক: ডিস্কের জায়গা, মাইক, আর ৫ সেকেন্ডের টেস্ট।
- প্রতি রেকর্ডিংয়ের পর রিপোর্ট কার্ড — পড়ে যাওয়া ফ্রেম, নিঃশব্দ অডিও আর ধীর অংশ, অপেক্ষা ছাড়াই।
- লাইব্রেরি: থাম্বনেইলসহ সব রেকর্ডিং, অ্যাপের ভেতরেই দেখা, নাম বদলানো, আর রিসাইকেল বিনে ফেলা।
- "সমস্যা খুঁজুন" — আপনার সেটআপ পরীক্ষা করে, যা পারে ঠিক করে দেয়।
- ক্র্যাশের পর ফিরে পাওয়া: অ্যাপ বা কম্পিউটার হঠাৎ বন্ধ হলে পরের বার খুললেই রেকর্ডিংটা ফিরিয়ে দেওয়া হয়।
- অ্যাপের ভেতর থেকেই স্ক্রিনশটসহ মতামত পাঠান, আর উত্তরও সেখানেই পান।
- পুরো অ্যাপ বাংলা আর ইংরেজিতে — যখন খুশি বদলান।
- অটো-আপডেট: নতুন ভার্সন খুঁজে, সই যাচাই করে, অ্যাপের ভেতর থেকেই ইনস্টল হয়।

</details>
