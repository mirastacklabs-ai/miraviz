// contracts §9: `miraviz validate <spec>` end to end (real adapters, profile and transform stages; no injected fakes).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p2-"));
  mkdirSync(join(cwd, "data"));
  writeFileSync(
    join(cwd, "data", "m.json"),
    JSON.stringify({
      status: "success",
      data: {
        resultType: "matrix",
        result: [
          {
            metric: { __name__: "up", job: "api" },
            values: [
              [1700000000, "1"],
              [1700000015, "1"],
            ],
          },
        ],
      },
    }),
  );
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function spec(over: Record<string, unknown> = {}): string {
  const s = {
    version: "1",
    title: "t",
    ask: "a",
    data: { up: { file: "data/m.json" } },
    panels: [{ id: "up", title: "up", intent: "trend", data: "up", chart: "line", rationale: "r" }],
    ...over,
  };
  writeFileSync(join(cwd, "spec.miraviz.json"), JSON.stringify(s));
  return "spec.miraviz.json";
}

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (s) => (out += s), err: (s) => (err += s) }, { cwd });
  return { code, out, err };
}

describe("miraviz validate", () => {
  it("a valid spec exits 0", async () => {
    const r = await exec(["validate", spec(), "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      valid: true,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      truncated: false,
    });
    expect(r.err).toBe("");
  });

  it("human output: summary on stdout", async () => {
    const r = await exec(["validate", spec()]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("valid: 0 errors, 0 warnings\n");
  });

  it("a fixture error exits 1 with sorted diagnostics", async () => {
    const s = spec({
      panels: [
        { id: "a", title: "a", intent: "trend", data: "upp", chart: "line", rationale: "r" },
        {
          id: "b",
          title: "b",
          intent: "trend",
          data: "up",
          chart: "bar-horizontal",
          rationale: "r",
        },
      ],
    });
    const r = await exec(["validate", s, "--json"]);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out) as {
      ok: boolean;
      errorCount: number;
      diagnostics: Array<{ code: string; pointer: string; suggestion?: string }>;
    };
    expect(doc.ok).toBe(false);
    expect(doc.errorCount).toBe(2);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["E_UNKNOWN_DATA_REF", "/panels/0/data"],
      ["E_INTENT_CHART_MISMATCH", "/panels/1/chart"],
    ]);
    expect(doc.diagnostics[0]?.suggestion).toBe('did you mean "up"?');
  });

  it("human errors go to stderr as one line each", async () => {
    const r = await exec([
      "validate",
      spec({
        panels: [
          { id: "a", title: "a", intent: "trend", data: "upp", chart: "line", rationale: "r" },
        ],
      }),
    ]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("invalid: 1 errors, 0 warnings\n");
    expect(r.err).toBe(
      'error E_UNKNOWN_DATA_REF spec.miraviz.json#/panels/0/data: data entry "upp" does not exist (did you mean "up"?)\n',
    );
  });

  it("a FIFO spec does not hang (exit 2)", async () => {
    execFileSync("mkfifo", [join(cwd, "fifo.miraviz.json")]);
    expect((await exec(["validate", "fifo.miraviz.json", "--json"])).code).toBe(2);
  });

  it("a missing spec or a usage error exits 2", async () => {
    expect((await exec(["validate", "nope.miraviz.json", "--json"])).code).toBe(2);
    expect((await exec(["validate"])).code).toBe(2);
    expect((await exec(["validate", "a", "b"])).code).toBe(2);
    expect((await exec(["validate", "--bogus"])).code).toBe(2);
  });

  it("a real metric file with a transform chain validates (exit 0)", async () => {
    const p = {
      id: "up",
      title: "up",
      intent: "trend",
      data: "up",
      chart: "line",
      rationale: "r",
      transform: [{ op: "filter", label: "job", operator: "=", value: "api" }],
    };
    const r = await exec(["validate", spec({ panels: [p] }), "--json"]);
    expect(JSON.parse(r.out).diagnostics).toEqual([]);
    expect(r.code).toBe(0);
  });

  it("an unknown label in a real data file exits 1 with E_UNKNOWN_LABEL", async () => {
    const p = {
      id: "up",
      title: "up",
      intent: "trend",
      data: "up",
      chart: "line",
      rationale: "r",
      transform: [{ op: "filter", label: "jobb", operator: "=", value: "api" }],
    };
    const r = await exec(["validate", spec({ panels: [p] }), "--json"]);
    expect(r.code).toBe(1);
    const d = JSON.parse(r.out).diagnostics as Array<{
      code: string;
      pointer: string;
      suggestion?: string;
    }>;
    expect(d.map((x) => [x.code, x.pointer])).toEqual([
      ["E_UNKNOWN_LABEL", "/panels/0/transform/0/label"],
    ]);
    expect(d[0]?.suggestion).toBe('did you mean "job"?');
  });

  describe("metric snapshot read as a file entry", () => {
    const snapshot = (connector: string, type: string): string =>
      JSON.stringify({
        miravizSnapshot: 1,
        miravizVersion: "0.0.0",
        spec: { file: "spec.miraviz.json", dataId: "up" },
        provenance: {
          type: "source",
          source: "s",
          connector,
          query: { expr: "up" },
          range: { from: "now-1h", to: "now", fromMs: 1, toMs: 2, stepMs: 1000 },
          fetchedAt: "2026-12-06T00:00:00.000Z",
          format: "prometheus-matrix",
        },
        data: {
          kind: "metric",
          series: [
            {
              labels: { level: "error" },
              points: [
                [1700000000000, 1],
                [1700000060000, 2],
              ],
            },
          ],
          meta: { type },
          truncation: { truncated: false, hits: [] },
        },
      });
    const volumeSpec = (extra: Record<string, unknown> = {}): string =>
      spec({
        data: { up: { file: "data/s.snapshot.json", ...extra } },
        panels: [
          { id: "up", title: "up", intent: "log-volume", data: "up", chart: "bar", rationale: "r" },
        ],
      });

    it("log-volume over a LogQL metric snapshot is valid; a prometheus one is not (D-134)", async () => {
      writeFileSync(join(cwd, "data", "s.snapshot.json"), snapshot("loki", "gauge"));
      const ok = await exec(["validate", volumeSpec(), "--json"]);
      expect(JSON.parse(ok.out).diagnostics.map((d: { code: string }) => d.code)).toEqual([]);
      writeFileSync(join(cwd, "data", "s.snapshot.json"), snapshot("prometheus", "gauge"));
      const bad = await exec(["validate", volumeSpec(), "--json"]);
      expect(JSON.parse(bad.out).diagnostics[0].code).toBe("E_SIGNAL_CHART_MISMATCH");
    });

    it("metricType may not contradict the snapshot's recorded type (D-135)", async () => {
      writeFileSync(join(cwd, "data", "s.snapshot.json"), snapshot("loki", "gauge"));
      const r = await exec(["validate", volumeSpec({ metricType: "counter" }), "--json"]);
      expect(r.code).toBe(1);
      const d = JSON.parse(r.out).diagnostics[0];
      expect([d.code, d.pointer]).toEqual(["E_SCHEMA", "/data/up/metricType"]);
      expect(d.message).toContain('records the type "gauge"');
      writeFileSync(join(cwd, "data", "s.snapshot.json"), snapshot("loki", "unknown"));
      const fill = await exec(["validate", volumeSpec({ metricType: "counter" }), "--json"]);
      // the override took effect: the entry is now a counter, so the raw-counter rule fires
      expect(JSON.parse(fill.out).diagnostics.map((x: { code: string }) => x.code)).toEqual([
        "E_COUNTER_NO_RATE",
      ]);
    });
  });
});
