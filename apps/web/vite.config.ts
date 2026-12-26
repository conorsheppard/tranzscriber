import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    // In development the page is served by Vite and the API by `wrangler dev`.
    // Proxying keeps them on one origin, as they are in production.
    proxy: { "/v1": "http://localhost:8787" },
  },
  build: { sourcemap: true },
  // Unit tests only. The browser tests in e2e/ belong to Playwright and need a running stack.
  test: { include: ["test/**/*.test.ts"] },
});
