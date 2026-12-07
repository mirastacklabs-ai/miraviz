// C1 (D-119): browser tests. Run only in the Playwright container (scripts/browser.sh locally, the `browser` job in CI),
// Chromium only. The default vitest run never matches `*.spec.ts`.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/browser",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [["list"]],
  use: { browserName: "chromium", viewport: { width: 1280, height: 900 } },
  projects: [{ name: "chromium" }],
});
