import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Admin portal (admin/): আলাদা ওয়েব অ্যাপ, Firebase Hosting-এ যায়।
// Firebase-এর চাবি অ্যাপের মতোই মূল ফোল্ডারের .env থেকে আসে (VITE_FIREBASE_*)।
export default defineConfig({
  root: "admin",
  envDir: "..",
  plugins: [react(), tailwindcss()],
  server: { port: 5180, strictPort: true },
  // Firebase-এর পুরো SDK (live update-এর জন্য) ~৮০০ KB; admin পেজের জন্য ঠিক আছে
  build: { outDir: "../dist-admin", emptyOutDir: true, chunkSizeWarningLimit: 1000 },
});
