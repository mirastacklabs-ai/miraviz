/* eslint-disable @typescript-eslint/no-explicit-any */
// LG5 / M6: 100k log lines render to an HTML page under 3 MB (D-11): the volume chart counts every line, the table holds
// the newest 10k with a notice. Deterministic generated fixture, no network; the time is reported by the test.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const N = 100_000;
const T0 = Date.UTC(2026, 11, 6, 0, 0, 0);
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

function fixture(): { text: string; byLevel: Record<string, number> } {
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

const SPEC = {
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

let dir: string;
let byLevel: Record<string, number>;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-lg5-"));
  const f = fixture();
  byLevel = f.byLevel;
  writeFileSync(join(dir, "app.ndjson"), f.text);
  writeFileSync(join(dir, "big.miraviz.json"), JSON.stringify(SPEC));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("100k log lines -> HTML (M6)", () => {
  it("page < 3 MB; volume over all lines; table = newest 10k with a notice", async () => {
    let out = "";
    let err = "";
    const t = performance.now();
    const code = await run(
      ["render", "big.miraviz.json", "--html", "--out", "out", "--json"],
      { out: (s) => (out += s), err: (s) => (err += s) },
      { cwd: dir },
    );
    const ms = Math.round(performance.now() - t);
    expect(code, out + err).toBe(0);
    const file = join(dir, "out/big.html");
    const bytes = statSync(file).size;
    console.log(
      `LG5 perf: ${N} lines -> ${bytes} bytes (${(bytes / 1048576).toFixed(2)} MiB) in ${ms} ms`,
    );
    expect(bytes).toBeLessThan(3 * 1024 * 1024);
    expect(ms).toBeLessThan(30_000);

    const html = readFileSync(file, "utf8");
    const grab = (id: string): any => {
      const m = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`).exec(
        html,
      );
      expect(m, id).not.toBeNull();
      return JSON.parse((m as RegExpExecArray)[1] as string);
    };
    const page = grab("miraviz-data") as { panels: Record<string, any> };
    const config = grab("miraviz-config") as { panels: Array<{ id: string; option: any }> };
    // The volume chart sums to every line, per level name.
    const names: string[] = (config.panels.find((p) => p.id === "volume")?.option.series ?? []).map(
      (s: { name: string }) => s.name,
    );
    const vol = page.panels["volume"];
    const perLevel: Record<string, number> = {};
    for (const [i, s] of (vol.seriesData as Array<Array<[number, number | null]>>).entries())
      perLevel[names[i] as string] = s.reduce((a, p) => a + (p[1] ?? 0), 0);
    expect(perLevel).toEqual(byLevel);
    expect(Object.values(perLevel).reduce((a, b) => a + b, 0)).toBe(N);
    // The table: the newest 10k rows, a visible notice.
    const tbl = page.panels["lines"];
    expect(tbl.widget.rows).toHaveLength(10_000);
    expect(tbl.widget.totalRows).toBe(N);
    expect(tbl.widget.truncated).toBe(true);
    expect(tbl.notices).toContain("showing 10,000 of 100,000 lines");
    expect(JSON.stringify(tbl.widget.rows[0])).toContain(String(T0 + (N - 1) * 200));
  }, 120_000);
});
