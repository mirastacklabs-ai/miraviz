import { defineConfig } from "vitest/config";

// Integration tests (MT7+): run only through `scripts/it.sh test <profile>` against the P11 compose stack.
// They are never matched by the normal vitest.config.ts (`*.it.ts`, not `*.test.ts`), so `scripts/dev.sh test` and CI skip them.
if (process.env["MIRAVIZ_IT"] !== "1")
  throw new Error("integration tests need the compose stack: run scripts/it.sh test <profile>");

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.it.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
