import { defineConfig } from "@playwright/test";

/**
 * Browser tests against a running local stack (control plane on :8787 serving the built
 * interface, and a worker). Start it first: see docs/development.md.
 * Locally this drives the installed Chrome; CI installs Playwright's Chromium instead.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8787",
    channel: process.env.CI ? undefined : "chrome",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  reporter: [["list"]],
});
