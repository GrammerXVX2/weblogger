import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the built assets resolve under any DASHBOARD_PATH the
// FastAPI service mounts the SPA at (e.g. /logger/assets/...). Output goes
// straight into ../web, which the backend serves.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "../web",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
  },
});
