// The LG5 / C1 log fixture: a deterministic generated 100k-line NDJSON file and the spec that renders it (no randomness,
// no clock). Shared by tests/log-perf.test.ts (size) and tests/browser/log-table.spec.ts (scrolling).
export const N = 100_000;
export const T0 = Date.UTC(2026, 11, 6, 0, 0, 0);
const LEVELS = ["debug", "info", "warn", "error"];
const PATHS = [
  "/api/orders",
  "/api/users",
  "/api/cart",
  "/api/search",
  "/healthz",
  "/api/payments",
];
const SERVICES = Array.from({ length: 12 }, (_, i) => `svc-${String(i).padStart(2, "0")}`);

export function fixture(): { text: string; byLevel: Record<string, number> } {
  const byLevel: Record<string, number> = {};
  const rows: string[] = [];
  for (let i = 0; i < N; i++) {
    const level = LEVELS[(i * 7 + (i % 13)) % 4] as string; // fixed pseudo-mix, no randomness
    byLevel[level] = (byLevel[level] ?? 0) + 1;
    rows.push(
      JSON.stringify({
        "@timestamp": new Date(T0 + i * 200).toISOString(),
        level,
        service: SERVICES[i % SERVICES.length],
        message: `GET ${PATHS[i % PATHS.length]} 200 ${1 + (i % 500)}ms request ${i}`,
      }),
    );
  }
  return { text: rows.join("\n") + "\n", byLevel };
}

export const SPEC = {
  version: "1",
  title: "100k log lines",
  ask: "How many lines per level, and what are the newest?",
  data: { app: { file: "app.ndjson" } },
  panels: [
    {
      id: "volume",
      title: "Log volume by level",
      intent: "log-volume",
      data: "app",
      transform: [{ op: "group_by_level", step: "1m" }],
      chart: "bar",
      rationale: "Count every line per minute, stacked by level.",
    },
    {
      id: "lines",
      title: "Log lines",
      intent: "log-table",
      data: "app",
      chart: "table",
      rationale: "The newest lines for context.",
    },
  ],
};
