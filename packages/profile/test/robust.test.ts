import { describe, expect, it } from "vitest";
import { MiravizError, profileFile, type MetricData, type SummarySource } from "@miraviz/core";
import { summarize } from "../src/index.js";
import { fit } from "../src/caps.js";

const hasCtl = (s: string): boolean =>
  [...s].some((c) => (c.charCodeAt(0) < 32 && c !== "\n") || c.charCodeAt(0) === 127);

const NONE = { truncated: false, hits: [] };
const SRC: SummarySource = { file: "x.json", format: "prometheus-matrix" };
const metric = (series: MetricData["series"]): MetricData => ({
  kind: "metric",
  series,
  meta: { type: "gauge" },
  truncation: NONE,
});
const m = (d: MetricData, src = SRC) => {
  const s = summarize(d, src);
  if (s.kind !== "metric") throw new Error("kind");
  return s;
};

function snapshotDeps(provenance: Record<string, unknown>) {
  const adapters = {
    parseFile: async () => ({
      dataset: metric([{ labels: {}, points: [[1000, 1]] }]),
      format: "miraviz-snapshot",
      provenance,
    }),
  } as unknown;
  return { cwd: "/w", adapters, profile: { summarize } } as never;
}
const snap = (over: Record<string, unknown>) => ({
  type: "snapshot",
  source: "s",
  connector: "prometheus",
  query: { q: "up" },
  range: null,
  ...over,
});
const codeOf = async (p: Promise<unknown>) =>
  ((await p.catch((e: unknown) => e)) as MiravizError).diagnostics?.[0]?.code;

describe("profile robustness", () => {
  it("Q04: a non-finite query value in a snapshot is an input error", async () => {
    const d = snapshotDeps(snap({ query: { q: Number.NaN } }));
    expect(await codeOf(profileFile(d, "s.json"))).toBe("E_PARSE");
  });

  it("Q01: a snapshot range outside Date's range is an input error", async () => {
    const d = snapshotDeps(snap({ range: { fromMs: 0, toMs: 1e16 } }));
    expect(await codeOf(profileFile(d, "s.json"))).toBe("E_PARSE");
  });

  it("Q01: a sample timestamp outside Date's range is an input error", () => {
    expect(() => m(metric([{ labels: {}, points: [[1e16, 1]] }]))).toThrowError(MiravizError);
  });

  it("Q05: every hint is sanitized and capped at 120", () => {
    const d = metric([{ labels: {}, points: [[0, 1]] }]);
    d.truncation = {
      truncated: true,
      hits: [{ limit: `a\x1b[31m${"b".repeat(300)}`, max: 1 }],
    } as never;
    const s = m(d);
    for (const h of s.hints) {
      expect(h.length).toBeLessThanOrEqual(120);
      expect(hasCtl(h)).toBe(false);
    }
  });

  it("Q06: labels are sanitized before dedupe and cardinality", () => {
    const s = m(
      metric([
        { labels: { "a\x07": "x\x1b[0m", a: "x" }, points: [[0, 1]] },
        { labels: { a: "", "\x07": "q" }, points: [[0, 1]] },
      ]),
    );
    const names = s.metric.labels.map((l) => l.name);
    expect(names).toEqual(["a"]);
    const a = s.metric.labels[0]!;
    expect(a.sample).toEqual(["x"]);
  });

  it("fit: throws E_INTERNAL instead of looping when nothing fits", () => {
    const big = (): never => ({ kind: "metric", pad: "x".repeat(9000) }) as never;
    expect(() => fit(big)).toThrowError(MiravizError);
  });

  it("Q07: no points uses the snapshot range and adds a hint", () => {
    const src: SummarySource = {
      file: "s.json",
      format: "miraviz-snapshot",
      source: "s",
      connector: "prometheus",
      query: "{}",
      time: { from: "2024-01-01T00:00:00.000Z", to: "2024-01-01T01:00:00.000Z" },
    };
    const s = m(metric([]), src);
    expect(s.hints).toContain("no data points");
    expect(s.metric.time.start).toBe("2024-01-01T00:00:00.000Z");
    expect(s.metric.time.end).toBe("2024-01-01T01:00:00.000Z");
    const e = m(metric([]));
    expect(e.hints).toContain("no data points");
    expect(e.metric.time.start).toBe("1970-01-01T00:00:00.000Z");
  });
});
