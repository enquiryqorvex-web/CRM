import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    // Override with API_PROXY=http://127.0.0.1:8001 to point the dev UI at another backend.
    // ws: the live call coach streams audio over a WebSocket (/api/leads/{id}/live/stream).
    proxy: { "/api": { target: process.env.API_PROXY ?? "http://127.0.0.1:8000", ws: true } },
  },
});
