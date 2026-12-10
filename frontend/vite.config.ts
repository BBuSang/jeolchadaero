import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api는 백엔드(8000)로 프록시한다 — SSE도 그대로 흐른다(CLAUDE_3 1.5)
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://localhost:8000", changeOrigin: true },
    },
  },
});
