// C3b A2-Q01: a snapshot read as a FILE data entry gets the adapters' bounds (FILE_LIMITS series/points/lines/spans/
// traces, MAX_STACK_DEPTH root-most frames, the frame budget, the 1024-code-point frame-name cut), each applied before
// the allocation it limits and flagged in truncation as the adapters flag it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES, canonicalJson, snapshotFormatOf } from "@miraviz/core";
import type { FetchLimits, LogData, MetricData, ProfileData, TraceData } from "@miraviz/core";
import { parseFile, parseStream } from "../src/index.js";
import {
  MAX_FRAME_NAME,
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  SAMPLE_FRAME_COST,
} from "../src/formats/profile-common.js";
import { stream } from "./util.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-c3b-snap-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const NONE = { truncated: false, hits: [] };
const PROV: Record<string, object> = {
  metric: { connector: "prometheus", format: "prometheus-matrix", query: { expr: "up" } },
  log: { connector: "loki", format: "loki-streams", query: { expr: '{a="b"}' } },
  trace: { connector: "tempo", format: "otlp-traces", query: { traceql: "{}", limit: 5 } },
  profile: { connector: "pyroscope", format: "pprof", query: { query: "cpu{}" } },
};
function snapshot(data: { kind: string } & Record<string, unknown>): string {
  return canonicalJson({
    miravizSnapshot: snapshotFormatOf(data as never),
    miravizVersion: "0.0.0",
    spec: { file: "s.miraviz.json", dataId: "d" },
    provenance: {
      type: "source",
      source: "src",
      range: { from: "now-1h", to: "now", fromMs: 1, toMs: 2, stepMs: 1000 },
      fetchedAt: "2026-12-06T00:00:00.000Z",
      ...PROV[data.kind],
    },
    data,
  } as never);
}
async function readAsFile(
  data: { kind: string } & Record<string, unknown>,
  limits: FetchLimits = FILE_LIMITS,
) {
  writeFileSync(join(cwd, "snap.json"), snapshot(data));
  return (await parseFile("snap.json", { cwd, limits, maxBytes: MAX_FILE_BYTES })).dataset;
}
const small = (over: Partial<FetchLimits>): FetchLimits => ({ ...FILE_LIMITS, ...over });

describe("metric snapshots", () => {
  const series = (n: number, points: number) =>
    Array.from({ length: n }, (_, i) => ({
      labels: { i: String(i) },
      points: Array.from({ length: points }, (_, j) => [1000 * (j + 1), j]),
    }));
  it("keeps the first maxSeries series and flags maxSeries", async () => {
    const d = (await readAsFile(
      { kind: "metric", series: series(7, 1), meta: { type: "gauge" }, truncation: NONE },
      small({ maxSeries: 5 }),
    )) as MetricData;
    expect(d.series.map((s) => s.labels["i"])).toEqual(["0", "1", "2", "3", "4"]);
    expect(d.truncation).toEqual({ truncated: true, hits: [{ limit: "maxSeries", max: 5 }] });
  });
  it("keeps the latest maxPointsPerSeries points and flags it", async () => {
    const d = (await readAsFile(
      { kind: "metric", series: series(1, 10), meta: { type: "gauge" }, truncation: NONE },
      small({ maxPointsPerSeries: 3 }),
    )) as MetricData;
    expect(d.series[0]!.points).toEqual([
      [8000, 7],
      [9000, 8],
      [10000, 9],
    ]);
    expect(d.truncation.hits).toEqual([{ limit: "maxPointsPerSeries", max: 3 }]);
  });
  it("merges with the snapshot's own hits (sorted by limit, the file's max kept)", async () => {
    const d = (await readAsFile(
      {
        kind: "metric",
        series: series(3, 1),
        meta: { type: "gauge" },
        truncation: { truncated: true, hits: [{ limit: "maxSeries", max: 2 }] },
      },
      small({ maxSeries: 2, maxPointsPerSeries: 5 }),
    )) as MetricData;
    expect(d.series).toHaveLength(2);
    expect(d.truncation).toEqual({ truncated: true, hits: [{ limit: "maxSeries", max: 2 }] });
  });
  it("within the limits nothing changes", async () => {
    const data = {
      kind: "metric",
      series: series(2, 2),
      meta: { type: "gauge" },
      truncation: NONE,
    };
    const d = (await readAsFile(data)) as MetricData;
    expect(d.truncation).toEqual(NONE);
    expect(d.series).toHaveLength(2);
  });
});

describe("log snapshots", () => {
  it("keeps the first (newest) maxLogLines entries and flags maxLogLines", async () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({
      ts: 100 - i,
      labels: {},
      message: `m${i}`,
    }));
    const d = (await readAsFile(
      { kind: "log", entries, truncation: NONE },
      small({ maxLogLines: 4 }),
    )) as LogData;
    expect(d.entries.map((e) => e.message)).toEqual(["m0", "m1", "m2", "m3"]);
    expect(d.truncation.hits).toEqual([{ limit: "maxLogLines", max: 4 }]);
  });
});

describe("trace snapshots", () => {
  const span = (t: number, s: number) => ({
    traceId: `${t}`.padStart(32, "a"),
    spanId: `${s}`.padStart(16, "b"),
    name: "op",
    service: "svc",
    startNs: String(1000 + s),
    endNs: String(2000 + s),
    status: "unset",
    attrs: {},
  });
  it("caps spans per trace and traces, flagging both", async () => {
    const spans = [span(1, 1), span(1, 2), span(1, 3), span(2, 4), span(3, 5)];
    const d = (await readAsFile(
      { kind: "trace", spans, truncation: NONE },
      small({ maxSpansPerTrace: 2, maxTracesPerSearch: 2 }),
    )) as TraceData;
    expect(d.spans.map((s) => s.spanId.replace(/^b+/, ""))).toEqual(["1", "2", "4"]);
    expect(d.truncation.hits).toEqual([
      { limit: "maxSpansPerTrace", max: 2 },
      { limit: "maxTracesPerSearch", max: 2 },
    ]);
  });
});

describe("profile snapshots", () => {
  it(`keeps the root-most ${MAX_STACK_DEPTH} frames and flags maxStackDepth`, async () => {
    const stack = Array.from({ length: MAX_STACK_DEPTH + 5 }, (_, i) => `f${i}`);
    const d = (await readAsFile({
      kind: "profile",
      samples: [{ stack, value: 1 }],
      unit: "count",
      truncation: NONE,
    })) as ProfileData;
    expect(d.samples[0]!.stack).toHaveLength(MAX_STACK_DEPTH);
    expect(d.samples[0]!.stack[0]).toBe("f0");
    expect(d.truncation.hits).toEqual([{ limit: "maxStackDepth", max: MAX_STACK_DEPTH }]);
  });
  it(`cuts frame names to ${MAX_FRAME_NAME} code points plus … and flags maxFrameNameLength`, async () => {
    const long = "é".repeat(MAX_FRAME_NAME + 10);
    const d = (await readAsFile({
      kind: "profile",
      samples: [{ stack: ["main", long], value: 1 }],
      unit: "count",
      truncation: NONE,
    })) as ProfileData;
    expect(d.samples[0]!.stack[1]).toBe(`${"é".repeat(MAX_FRAME_NAME)}…`);
    expect(d.truncation.hits).toEqual([{ limit: "maxFrameNameLength", max: MAX_FRAME_NAME }]);
  });
  it("drops samples past the frame budget and flags maxStackDepth", async () => {
    const per = 50_000;
    const fit = Math.floor(MAX_TOTAL_FRAMES / (per + SAMPLE_FRAME_COST));
    const stack = Array.from({ length: per }, (_, i) => `f${i % 10}`);
    const samples = Array.from({ length: fit + 3 }, (_, i) => ({ stack, value: i + 1 }));
    const d = (await readAsFile({
      kind: "profile",
      samples,
      unit: "count",
      truncation: NONE,
    })) as ProfileData;
    expect(d.samples).toHaveLength(fit);
    expect(d.truncation.hits).toEqual([{ limit: "maxStackDepth", max: MAX_STACK_DEPTH }]);
  }, 30000);
});

describe("parseStream('miraviz-snapshot') applies the same bounds", () => {
  it("uses opts.limits", async () => {
    const data = {
      kind: "log",
      entries: [1, 2, 3].map((i) => ({ ts: i, labels: {}, message: `m${i}` })),
      truncation: NONE,
    };
    const r = await parseStream("miraviz-snapshot", stream(snapshot(data)), {
      limits: small({ maxLogLines: 1 }),
      maxBytes: MAX_FILE_BYTES,
    });
    expect((r.dataset as LogData).entries).toHaveLength(1);
    expect(r.dataset.truncation.hits).toEqual([{ limit: "maxLogLines", max: 1 }]);
  });
});
