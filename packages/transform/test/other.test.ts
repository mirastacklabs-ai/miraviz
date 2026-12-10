import { describe, expect, it } from "vitest";
import { MiravizError } from "@miraviz/core";
import { CTX, TR, logs, met, outcome, prof, run, runMetric, ser, vals } from "./util.js";
import { TRANSFORMS, applyTransforms } from "../src/index.js";

describe("filter", () => {
  const m = met([
    ser({ job: "api", env: "prod" }, [1]),
    ser({ job: "web" }, [2]),
    ser({ job: "API" }, [3]),
  ]);
  const jobs = (o: ReturnType<typeof runMetric>) => o.series.map((s) => s.labels["job"]);
  it("metric operators; missing label reads as empty", () => {
    expect(
      jobs(runMetric(m, [{ op: "filter", label: "job", operator: "=", value: "api" }])),
    ).toEqual(["api"]);
    expect(
      jobs(runMetric(m, [{ op: "filter", label: "job", operator: "!=", value: "api" }])),
    ).toEqual(["web", "API"]);
    expect(jobs(runMetric(m, [{ op: "filter", label: "env", operator: "=", value: "" }]))).toEqual([
      "web",
      "API",
    ]);
    expect(
      jobs(runMetric(m, [{ op: "filter", label: "job", operator: "=~", value: "a.i|web" }])),
    ).toEqual(["api", "web"]);
    expect(
      jobs(runMetric(m, [{ op: "filter", label: "job", operator: "!~", value: "[a-z]+" }])),
    ).toEqual(["API"]);
  });
  it("regex is anchored", () => {
    expect(
      runMetric(m, [{ op: "filter", label: "job", operator: "=~", value: "ap" }]).series,
    ).toEqual([]);
  });
  it("log: labels and the normalized level pseudo-label", () => {
    const l = logs([
      { ts: 1, level: "ERR", labels: { app: "a" } },
      { ts: 2, level: "warning" },
      { ts: 3 },
      { ts: 4, level: "weird" },
    ]);
    const o = run(l, [{ op: "filter", label: "level", operator: "=", value: "error" }]);
    expect(o.kind === "log" && o.entries.map((e) => e.ts)).toEqual([1]);
    const u = run(l, [{ op: "filter", label: "level", operator: "=", value: "unknown" }]);
    expect(u.kind === "log" && u.entries.map((e) => e.ts)).toEqual([3, 4]);
    const a = run(l, [{ op: "filter", label: "app", operator: "!=", value: "a" }]);
    expect(a.kind === "log" && a.entries.map((e) => e.ts)).toEqual([2, 3, 4]);
  });
  it("hostile regex (a|a)+ on a 1024-char value finishes fast", () => {
    const value = "a".repeat(1000) + "!".repeat(24);
    const l = logs([
      { ts: 1, labels: { x: value } },
      { ts: 2, labels: { x: "a" } },
    ]);
    const t0 = performance.now();
    const o = run(l, [{ op: "filter", label: "x", operator: "=~", value: "(a|a)+" }]);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(o.kind === "log" && o.entries.map((e) => e.ts)).toEqual([2]);
  });
  it("matched text is cut to 1024 chars", () => {
    const l = logs([{ ts: 1, labels: { x: "a".repeat(1024) + "b" } }]);
    const o = run(l, [{ op: "filter", label: "x", operator: "=~", value: "a+" }]);
    expect(o.kind === "log" && o.entries).toHaveLength(1);
  });
  it("a pattern the linear engine refuses gives E_SCHEMA", () => {
    let code = "";
    try {
      run(m, [{ op: "filter", label: "job", operator: "=~", value: "(" }]);
    } catch (e) {
      code = (e as MiravizError).diagnostics[0]!.code;
    }
    expect(code).toBe("E_SCHEMA");
    expect(() => run(m, [{ op: "filter", label: "job", operator: "=~", value: "(a)\\1" }])).toThrow(
      MiravizError,
    );
  });
});

describe("window on log and trace", () => {
  it("log entries", () => {
    const o = run(logs([{ ts: 0 }, { ts: 1000 }, { ts: 2000 }]), [
      { op: "window", start: "1970-01-01T00:00:01Z", end: "1970-01-01T00:00:02Z" },
    ]);
    expect(o.kind === "log" && o.entries.map((e) => e.ts)).toEqual([1000]);
  });
  it("trace spans by startNs", () => {
    const span = (id: string, ms: number) => ({
      traceId: "t",
      spanId: id,
      name: id,
      service: "s",
      startNs: BigInt(ms) * 1_000_000n,
      endNs: BigInt(ms + 1) * 1_000_000n,
      status: "ok" as const,
      attrs: {},
    });
    const o = run(
      { kind: "trace", spans: [span("a", 0), span("b", 1000), span("c", 2000)], truncation: TR },
      [{ op: "window", start: "1970-01-01T00:00:01Z", end: "1970-01-01T00:00:02Z" }],
    );
    expect(o.kind === "trace" && o.spans.map((s) => s.spanId)).toEqual(["b"]);
  });
});

describe("count_over_time / group_by_level", () => {
  const l = logs([
    { ts: 0, level: "ERROR", labels: { app: "a" } },
    { ts: 500, level: "info", labels: { app: "b" } },
    { ts: 2500, level: "err", labels: { app: "a" } },
    { ts: 2600 },
  ]);
  it("default one series {} with explicit step, zero-filled", () => {
    const o = runMetric(l, [{ op: "count_over_time", step: "1s" }]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]?.labels).toEqual({});
    expect(o.series[0]?.points).toEqual([
      [0, 2],
      [1000, 0],
      [2000, 2],
    ]);
    expect(o.meta).toEqual({ type: "gauge", unit: "count", step: 1000 });
  });
  it("by label and by level (normalized)", () => {
    const o = runMetric(l, [{ op: "count_over_time", step: "1s", by: ["app"] }]);
    expect(o.series.map((s) => s.labels)).toEqual([{ app: "" }, { app: "a" }, { app: "b" }]);
    const g = runMetric(l, [{ op: "group_by_level", step: "1s" }]);
    expect(g.series.map((s) => s.labels["level"])).toEqual(["error", "info", "unknown"]);
    expect(vals(g.series[0]!)).toEqual([1, 0, 1]);
  });
  it("auto step from ctx.range, else data extent", () => {
    const o = runMetric(l, [{ op: "count_over_time" }], {
      entries: {},
      range: { fromMs: 0, toMs: 100 * 60_000 },
    });
    expect(o.meta.step).toBe(60_000);
    expect(runMetric(l, [{ op: "count_over_time" }]).meta.step).toBe(1000);
  });
  it("empty log", () => {
    expect(runMetric(logs([]), [{ op: "count_over_time", step: "1s" }]).series[0]?.points).toEqual(
      [],
    );
    expect(runMetric(logs([]), [{ op: "group_by_level" }]).series).toEqual([]);
  });
  it("sparse output, no truncation flag, when zero-filling would be too large (D-39)", () => {
    const o = runMetric(logs([{ ts: 0 }, { ts: 10_000_000_000 }]), [
      { op: "count_over_time", step: "1s" },
    ]);
    expect(o.truncation.truncated).toBe(false);
    expect(o.series[0]?.points).toEqual([
      [0, 1],
      [10_000_000_000, 1],
    ]);
  });
});

describe("count_over_time / group_by_level (LG2 edge cases)", () => {
  it("single line: one series, one bucket aligned to the step", () => {
    const o = runMetric(logs([{ ts: 61_500, level: "warn" }]), [
      { op: "count_over_time", step: "1m" },
    ]);
    expect(o.series[0]?.points).toEqual([[60_000, 1]]);
    const g = runMetric(logs([{ ts: 61_500, level: "warn" }]), [
      { op: "group_by_level", step: "1m" },
    ]);
    expect(g.series.map((s) => [s.labels, s.points])).toEqual([[{ level: "warn" }, [[60_000, 1]]]]);
  });
  it("buckets are floor-aligned to multiples of the step (epoch-anchored), incl. before 1970", () => {
    const o = runMetric(logs([{ ts: 59_999 }, { ts: 60_000 }, { ts: 119_999 }, { ts: -1 }]), [
      { op: "count_over_time", step: "1m" },
    ]);
    expect(o.series[0]?.points).toEqual([
      [-60_000, 1],
      [0, 1],
      [60_000, 2],
    ]);
  });
  it("missing level groups under unknown; missing label under the empty string; totals are preserved", () => {
    const l = logs([
      { ts: 0 },
      { ts: 1, level: "" },
      { ts: 2, level: "weird" },
      { ts: 3, level: "ERR" },
    ]);
    const g = runMetric(l, [{ op: "group_by_level", step: "1s" }]);
    expect(g.series.map((s) => s.labels["level"])).toEqual(["error", "unknown"]);
    expect(g.series.map((s) => s.points[0]?.[1])).toEqual([1, 3]);
  });
  it("is deterministic under input permutation", () => {
    const base = [
      { ts: 5, level: "info", labels: { a: "1" } },
      { ts: 1500, level: "error", labels: { a: "2" } },
      { ts: 2500, level: "info", labels: { a: "1" } },
    ];
    const a = runMetric(logs(base), [{ op: "count_over_time", step: "1s", by: ["a"] }]);
    const b = runMetric(logs([...base].reverse()), [
      { op: "count_over_time", step: "1s", by: ["a"] },
    ]);
    expect(b).toEqual(a);
  });
});

describe("self_time / total_time", () => {
  const p = prof([
    [["a", "b"], 3],
    [["a", "b", "a"], 2],
    [["a"], 5],
    [[], 9],
  ]);
  it("self: leaf frame; total: once per stack", () => {
    const s = runMetric(p, [{ op: "self_time" }]);
    expect(s.series.map((x) => [x.labels["frame"], x.points])).toEqual([
      ["a", [[0, 7]]],
      ["b", [[0, 3]]],
    ]);
    expect(s.meta).toEqual({ type: "gauge", unit: "nanoseconds" });
    const t = runMetric(p, [{ op: "total_time" }]);
    expect(t.series.map((x) => [x.labels["frame"], x.points[0]![1]])).toEqual([
      ["a", 10],
      ["b", 5],
    ]);
  });
  it("units and empty", () => {
    expect(runMetric(prof([], "bytes"), [{ op: "total_time" }]).meta.unit).toBe("bytes");
    expect(runMetric(prof([[["x"], 1]], "count"), [{ op: "self_time" }]).meta.unit).toBe("count");
    expect(runMetric(prof([]), [{ op: "self_time" }]).series).toEqual([]);
  });
});

describe("count_over_time fill cap (D-39)", () => {
  it("groups x buckets above 5 500 000 goes sparse even with buckets <= 11 000", () => {
    const entries = [];
    for (let g = 0; g < 600; g++) entries.push({ ts: 0, labels: { g: String(g) } });
    entries.push({ ts: 10_000 * 1000, labels: { g: "0" } }); // 10 001 buckets x 600 groups
    const o = runMetric(logs(entries), [{ op: "count_over_time", step: "1s", by: ["g"] }]);
    expect(o.series).toHaveLength(600);
    expect(o.series[1]!.points).toHaveLength(1);
    expect(o.truncation.truncated).toBe(false);
  });
  it("normal sizes zero-fill without a hit", () => {
    const o = runMetric(logs([{ ts: 0 }, { ts: 3000 }]), [{ op: "count_over_time", step: "1s" }]);
    expect(o.series[0]!.points).toHaveLength(4);
    expect(o.truncation.truncated).toBe(false);
  });
});

describe("count_over_time fill notice (D-188)", () => {
  const text = (op: string) =>
    `${op}: too many buckets to zero-fill; empty buckets are not shown as 0`;
  it("sparse with an empty bucket: notice", () => {
    const o = outcome(logs([{ ts: 0 }, { ts: 10_000_000_000 }]), [
      { op: "count_over_time", step: "1s" },
    ]);
    expect(o.ok && o.notices).toEqual([text("count_over_time")]);
  });
  it("filled: no notices key", () => {
    const o = outcome(logs([{ ts: 0 }, { ts: 3000 }]), [{ op: "count_over_time", step: "1s" }]);
    expect(o.ok).toBe(true);
    expect(Object.hasOwn(o, "notices")).toBe(false);
  });
  it("sparse (groups x buckets over the cap) with empty buckets in some groups: notice", () => {
    const entries = [];
    for (let g = 0; g < 600; g++) entries.push({ ts: 0, labels: { g: String(g) } });
    entries.push({ ts: 10_000 * 1000, labels: { g: "0" } }); // 10 001 buckets x 600 groups
    const o = outcome(logs(entries), [{ op: "count_over_time", step: "1s", by: ["g"] }]);
    expect(o.ok && o.notices).toEqual([text("count_over_time")]);
  });
  it("sparse but every group covers every bucket: no notice", () => {
    const dense = [];
    for (let g = 0; g < 2; g++)
      for (let i = 0; i < 12_000; i++) dense.push({ ts: i * 1000, labels: { g: String(g) } });
    const o = outcome(logs(dense), [{ op: "count_over_time", step: "1s", by: ["g"] }]);
    expect(o.ok).toBe(true);
    expect(Object.hasOwn(o, "notices")).toBe(false);
  });
  it("buckets past 2^53: sparse, and no notice (bounds are not safe integers)", () => {
    const o = outcome(logs([{ ts: 0 }, { ts: 2 ** 60 }]), [{ op: "count_over_time", step: "1s" }]);
    expect(o.ok).toBe(true);
    expect(Object.hasOwn(o, "notices")).toBe(false);
  });
  it("group_by_level names its op", () => {
    const o = outcome(logs([{ ts: 0 }, { ts: 10_000_000_000 }]), [
      { op: "group_by_level", step: "1s" },
    ]);
    expect(o.ok && o.notices).toEqual([text("group_by_level")]);
  });
});

describe("diff", () => {
  const cur = prof([
    [["a"], 3],
    [["a", "b"], 1],
    [["a"], 2],
  ]);
  const base = prof([
    [["a"], 4],
    [["c"], 6],
  ]);
  it("merges identical stacks; missing side is 0; totals are sums", () => {
    const o = run(cur, [{ op: "diff", baseline: "base" }], { entries: { base } });
    expect(o).toEqual({
      kind: "profile-diff",
      unit: "cpu-ns",
      samples: [
        { stack: ["a"], value: 5, baseline: 4 },
        { stack: ["a", "b"], value: 1, baseline: 0 },
        { stack: ["c"], value: 0, baseline: 6 },
      ],
      totals: { value: 6, baseline: 10 },
      truncation: TR,
    });
  });
  it("non-profile baseline or different unit gives E_TRANSFORM_KIND at the op pointer", () => {
    const a = outcome(cur, [{ op: "diff", baseline: "x" }], { entries: { x: met([]) } });
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toMatchObject({ code: "E_TRANSFORM_KIND", pointer: "/0/op" });
    const b = outcome(cur, [{ op: "diff", baseline: "x" }], { entries: { x: prof([], "bytes") } });
    expect(!b.ok && b.error.code).toBe("E_TRANSFORM_KIND");
  });
  it("a baseline that is not loaded throws E_UNKNOWN_DATA_REF", () => {
    expect(() => run(cur, [{ op: "diff", baseline: "nope" }])).toThrow(MiravizError);
  });
  it("shares the first-seen stack array (no copies) and orders target frames first (Q13, D-44 amended)", () => {
    const o = run(cur, [{ op: "diff", baseline: "base" }], { entries: { base } });
    if (o.kind !== "profile-diff") throw new Error();
    // run() structured-clones the input, so identity is checked on the baseline side (ctx entries are not cloned).
    expect(o.samples[0]!.stack).toEqual(cur.samples[0]!.stack);
    expect(o.samples[2]!.stack).toBe(base.samples[1]!.stack);
  });
  it("a diff of an empty profile with an empty baseline", () => {
    const o = run(prof([]), [{ op: "diff", baseline: "b" }], { entries: { b: prof([]) } });
    expect(o.kind === "profile-diff" && o.totals).toEqual({ value: 0, baseline: 0 });
  });
});

describe("applyTransforms", () => {
  it("steps[0] is the input; steps[i+1] after op i", () => {
    const d = met([ser({ a: "1" }, [0, 1, 2]), ser({ a: "2" }, [0, 1, 2])], "counter");
    const o = applyTransforms(d, [{ op: "rate" }, { op: "sum", by: [] }], CTX);
    expect(o.ok).toBe(true);
    expect(o.steps.map((s) => [s.seriesCount, s.metricType])).toEqual([
      [2, "counter"],
      [2, "gauge"],
      [1, "gauge"],
    ]);
    expect(o.steps[0]?.labels).toEqual(["a"]);
    expect(o.steps[2]?.labels).toEqual([]);
  });
  it("kind mismatch at op index j gives E_TRANSFORM_KIND with pointer /j/op and steps so far", () => {
    const o = outcome(met([ser({}, [1, 2])]), [{ op: "rate" }, { op: "self_time" }]);
    expect(o.ok).toBe(false);
    if (!o.ok) {
      expect(o.error).toMatchObject({
        code: "E_TRANSFORM_KIND",
        severity: "error",
        pointer: "/1/op",
      });
      expect(o.steps).toHaveLength(2);
    }
    expect(outcome(logs([]), [{ op: "rate" }]).ok).toBe(false);
    expect(
      outcome(prof([]), [
        { op: "window", start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:00:01Z" },
      ]).ok,
    ).toBe(false);
    expect(outcome(met([]), [{ op: "count_over_time" }]).ok).toBe(false);
  });
  it("no ops returns the input", () => {
    const d = met([]);
    const o = applyTransforms(d, [], CTX);
    expect(o).toMatchObject({ ok: true, output: d });
  });
  it("registry: every op has a def with matching name; produces follows accepts", () => {
    for (const [op, def] of Object.entries(TRANSFORMS)) expect(def.op).toBe(op);
    expect(TRANSFORMS.filter.produces("log")).toBe("log");
    expect(TRANSFORMS.diff.produces("profile")).toBe("profile-diff");
    expect(Object.keys(TRANSFORMS)).toHaveLength(19);
  });
  it("outputs contain no NaN or Infinity", () => {
    const d = met([ser({}, [Number.MAX_VALUE, -Number.MAX_VALUE, 1], 0, 1)]);
    const o = runMetric(d, [{ op: "rate" }, { op: "sum", by: [] }]);
    for (const [, v] of o.series[0]!.points) expect(v === null || Number.isFinite(v)).toBe(true);
  });
  it("is deterministic", () => {
    const d = met([ser({ a: "2" }, [1, 2, 3]), ser({ a: "1" }, [4, 5, 6])]);
    const ops = [{ op: "sum" as const, by: ["a"] }];
    expect(JSON.stringify(applyTransforms(d, ops, CTX))).toBe(
      JSON.stringify(applyTransforms(d, ops, CTX)),
    );
  });
});

describe("profile transforms are input-order independent", () => {
  const base: Array<[string[], number]> = [
    [["a", "b"], 3],
    [["a", "c"], 2],
    [["a", "b"], 4],
    [["a"], 5],
  ];
  it("self_time and total_time series are identical for permuted samples", () => {
    for (const op of ["self_time", "total_time"] as const) {
      const a = runMetric(prof(base), [{ op }]);
      const b = runMetric(prof([...base].reverse()), [{ op }]);
      expect(b).toEqual(a);
    }
  });
});

describe("profile sums are order independent with fractional values (Q04/Q08)", () => {
  const vals = [0.1, 0.2, 0.3, 0.7, 1e-3, 123456.789];
  const mk = (order: number[]) =>
    prof(order.map((i) => [["a", "b"], vals[i] as number] as [string[], number]));
  it("self_time/total_time", () => {
    const fwd = [0, 1, 2, 3, 4, 5];
    for (const op of ["self_time", "total_time"] as const) {
      const a = runMetric(mk(fwd), [{ op }]);
      expect(runMetric(mk([...fwd].reverse()), [{ op }])).toEqual(a);
      expect(runMetric(mk([3, 0, 5, 2, 1, 4]), [{ op }])).toEqual(a);
    }
  });
  it("diff totals", () => {
    const fwd = [0, 1, 2, 3, 4, 5];
    const base = { entries: { b: mk(fwd) } };
    const a = run(mk(fwd), [{ op: "diff", baseline: "b" }], base);
    const b = run(mk([5, 4, 3, 2, 1, 0]), [{ op: "diff", baseline: "b" }], base);
    expect(b).toEqual(a);
  });
});

describe("C3a review fixes", () => {
  it("Q06 count_over_time ends on timestamps past 2^53 (no zero-fill, sparse buckets)", () => {
    const o = runMetric(logs([{ ts: 1e294 }, { ts: 1e294 }]), [
      { op: "count_over_time", step: "1s" },
    ]);
    expect(o.series[0]?.points).toHaveLength(1);
    expect(o.series[0]?.points[0]?.[1]).toBe(2);
    const p = runMetric(logs([{ ts: 1e17 }, { ts: 1e17 + 4096 }]), [
      { op: "count_over_time", step: "1s" },
    ]);
    expect(p.series[0]?.points.map((x) => x[1])).toEqual([1, 1]);
  });
  it("Q10 a filter value cannot break out of the ^(?:…)$ anchors", () => {
    const m = met([ser({ job: "api" }, [1]), ser({ job: "web" }, [2])]);
    for (const value of ["a)|(.*", "(a+)+"]) {
      const e = (() => {
        try {
          runMetric(m, [{ op: "filter", label: "job", operator: "=~", value }]);
          return undefined;
        } catch (x) {
          return x as MiravizError;
        }
      })();
      expect(e?.diagnostics[0]?.code).toBe("E_SCHEMA");
    }
  });
});
