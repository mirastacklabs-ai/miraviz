// MT5 (contracts §5.6 / §8): the seven metric rules on hand-built shapes (boundaries, axes, ordering).
import { describe, expect, it } from "vitest";
import { RULES, runRules } from "../../src/index.js";
import { METRIC_RULES } from "../../src/validator/rules/metric.js";
import { ctx, has, ok, panelState, shape, spec, type Json } from "./helpers.js";

const metric = (over: Parameters<typeof shape>[0] = {}) => ok("metric", [shape(over)]);
const sem = (s: Json, ...states: ReturnType<typeof panelState>[]) =>
  runRules(ctx(s, { panels: states }), "semantic");
const panelSpec = (over: Json = {}, data: string | string[] = "latency") => {
  const s = spec();
  Object.assign(s.panels[0], { data }, over);
  return s;
};
const only = (d: ReturnType<typeof sem>, code: string) => d.filter((x) => x.code === code);

describe("registration", () => {
  it("appends the seven rules, semantic phase, unique ids", () => {
    expect(METRIC_RULES.map((r) => r.id)).toEqual([
      "counter-no-rate",
      "hist-raw-buckets",
      "too-many-series",
      "unit-mix",
      "log-scale",
      "gaps",
      "stacked-gauge",
    ]);
    for (const r of METRIC_RULES) {
      expect(RULES).toContain(r);
      expect(r.phase).toBe("semantic");
    }
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
  });
});

describe("E_COUNTER_NO_RATE", () => {
  it("flags a final counter, once per data id, and not a gauge", () => {
    const s = panelSpec({}, ["latency", "archive"]);
    const c = metric({ metricType: "counter" });
    const d = sem(s, panelState(0, ["latency", c], ["archive", c]));
    expect(only(d, "E_COUNTER_NO_RATE").map((x) => x.message)).toEqual([
      '"archive" is a counter plotted raw',
      '"latency" is a counter plotted raw',
    ]);
    expect(has(d, "E_COUNTER_NO_RATE", "/panels/0/data")?.suggestion).toContain(
      '"metricType": "gauge"',
    );
    expect(sem(panelSpec(), panelState(0, ["latency", metric()])).map((x) => x.code)).toEqual([]);
  });
  it("skips unloaded inputs, failed transforms and non-metric data", () => {
    const err = {
      ok: false as const,
      error: { pointer: "/0/op" } as never,
      steps: [shape({ metricType: "counter" })],
    };
    expect(sem(panelSpec(), panelState(0, ["latency", null]))).toEqual([]);
    expect(sem(panelSpec(), panelState(0, ["latency", err]))).toEqual([]);
    expect(
      only(
        sem(
          panelSpec(),
          panelState(0, ["latency", ok("log", [shape({ kind: "log", metricType: "counter" })])]),
        ),
        "E_COUNTER_NO_RATE",
      ),
    ).toEqual([]);
  });
});

describe("E_HIST_RAW_BUCKETS", () => {
  const h = metric({ metricType: "histogram" });
  it("flags histograms on any chart but histogram/heatmap", () => {
    const d = sem(panelSpec(), panelState(0, ["latency", h]));
    expect(has(d, "E_HIST_RAW_BUCKETS", "/panels/0/chart")?.message).toBe(
      "histogram buckets plotted directly on line",
    );
    for (const [intent, chart] of [
      ["distribution", "heatmap"],
      ["distribution", "histogram"],
    ]) {
      expect(
        only(
          sem(panelSpec({ intent, chart }), panelState(0, ["latency", h])),
          "E_HIST_RAW_BUCKETS",
        ),
      ).toEqual([]);
    }
    expect(
      only(
        sem(panelSpec({ intent: "distribution", chart: "boxplot" }), panelState(0, ["latency", h])),
        "E_HIST_RAW_BUCKETS",
      ),
    ).toHaveLength(1);
  });
});

describe("E_TOO_MANY_SERIES", () => {
  const n = (k: number) => metric({ seriesCount: k });
  it("fails at 21 and passes at 20", () => {
    const s = panelSpec();
    const d = sem(s, panelState(0, ["latency", n(21)]));
    expect(has(d, "E_TOO_MANY_SERIES", "/panels/0/chart")?.message).toBe(
      "21 series on line (max 20)",
    );
    expect(only(sem(s, panelState(0, ["latency", n(20)])), "E_TOO_MANY_SERIES")).toEqual([]);
  });
  it("bar-stacked has the same cap as area-stacked (D-128)", () => {
    const s = panelSpec({ intent: "composition", chart: "bar-stacked" });
    expect(
      has(sem(s, panelState(0, ["latency", n(120)])), "E_TOO_MANY_SERIES", "/panels/0/chart")
        ?.message,
    ).toBe("120 series on bar-stacked (max 20)");
    expect(only(sem(s, panelState(0, ["latency", n(20)])), "E_TOO_MANY_SERIES")).toEqual([]);
  });
  it("sums inputs that share one axis, counts them per axis on line-dual-axis", () => {
    const shared = panelSpec({}, ["latency", "archive"]);
    expect(
      only(sem(shared, panelState(0, ["latency", n(11)], ["archive", n(10)])), "E_TOO_MANY_SERIES"),
    ).toHaveLength(1);
    expect(
      only(sem(shared, panelState(0, ["latency", n(10)], ["archive", n(10)])), "E_TOO_MANY_SERIES"),
    ).toEqual([]);
    const dual = panelSpec({ intent: "correlation", chart: "line-dual-axis" }, [
      "latency",
      "archive",
    ]);
    expect(
      only(sem(dual, panelState(0, ["latency", n(20)], ["archive", n(20)])), "E_TOO_MANY_SERIES"),
    ).toEqual([]);
    const d = sem(dual, panelState(0, ["latency", n(5)], ["archive", n(25)]));
    expect(has(d, "E_TOO_MANY_SERIES", "/panels/0/chart")?.message).toBe(
      "25 series on line-dual-axis (max 20)",
    );
  });
  it("applies to area, area-stacked and bar-stacked, not other bar charts", () => {
    for (const [intent, chart, expected] of [
      ["trend", "area", 1],
      ["composition", "area-stacked", 1],
      ["composition", "bar-stacked", 1],
      ["ranking", "bar-horizontal", 0],
    ] as const) {
      const d = sem(panelSpec({ intent, chart }), panelState(0, ["latency", n(30)]));
      expect([chart, only(d, "E_TOO_MANY_SERIES").length]).toEqual([chart, expected]);
    }
  });
});

describe("E_UNIT_MIX", () => {
  const two = () => panelSpec({ intent: "comparison" }, ["latency", "archive"]);
  const u = (unit?: string) => metric(unit === undefined ? {} : { unit });
  it("flags different units on one axis (sorted pair), and absent vs present", () => {
    let d = sem(two(), panelState(0, ["latency", u("seconds")], ["archive", u("bytes")]));
    expect(has(d, "E_UNIT_MIX", "/panels/0/data")?.message).toBe(
      "units bytes and seconds share one axis",
    );
    d = sem(two(), panelState(0, ["latency", u("bytes")], ["archive", u()]));
    expect(has(d, "E_UNIT_MIX", "/panels/0/data")?.message).toBe(
      "units (none) and bytes share one axis",
    );
  });
  it("passes equal units, none at all, an encoding unit, a dual axis and a scatter", () => {
    expect(
      only(
        sem(two(), panelState(0, ["latency", u("bytes")], ["archive", u("bytes")])),
        "E_UNIT_MIX",
      ),
    ).toEqual([]);
    expect(
      only(sem(two(), panelState(0, ["latency", u()], ["archive", u()])), "E_UNIT_MIX"),
    ).toEqual([]);
    const enc = two();
    enc.panels[0].encoding = { y: { unit: "bytes" } };
    expect(
      only(
        sem(enc, panelState(0, ["latency", u("seconds")], ["archive", u("bytes")])),
        "E_UNIT_MIX",
      ),
    ).toEqual([]);
    for (const [intent, chart] of [
      ["correlation", "line-dual-axis"],
      ["correlation", "scatter"],
    ]) {
      const s = panelSpec({ intent, chart }, ["latency", "archive"]);
      expect(
        only(
          sem(s, panelState(0, ["latency", u("seconds")], ["archive", u("bytes")])),
          "E_UNIT_MIX",
        ),
      ).toEqual([]);
    }
  });
});

describe("W_LOG_SCALE", () => {
  const span = (x: number) => metric({ spanOrders: x });
  it("warns above 3 orders (3.1 yes, 3.0 no)", () => {
    const d = sem(panelSpec(), panelState(0, ["latency", span(3.1)]));
    const w = has(d, "W_LOG_SCALE", "/panels/0/encoding");
    expect([w?.severity, w?.message, w?.suggestion]).toEqual([
      "warning",
      "values span 3.1 orders of magnitude",
      'set encoding.y.scale to "log"',
    ]);
    expect(only(sem(panelSpec(), panelState(0, ["latency", span(3)])), "W_LOG_SCALE")).toEqual([]);
  });
  it("respects the axis scale: y, y2 and scatter x/y", () => {
    const logY = panelSpec({ encoding: { y: { scale: "log" } } });
    expect(only(sem(logY, panelState(0, ["latency", span(5)])), "W_LOG_SCALE")).toEqual([]);
    const dual = (encoding: Json) =>
      panelSpec({ intent: "correlation", chart: "line-dual-axis", encoding }, [
        "latency",
        "archive",
      ]);
    const st = panelState(0, ["latency", span(1)], ["archive", span(5)]);
    expect(only(sem(dual({ y: { scale: "log" } }), st), "W_LOG_SCALE")).toHaveLength(1);
    expect(only(sem(dual({ y2: { scale: "log" } }), st), "W_LOG_SCALE")).toEqual([]);
    const sc = (encoding: Json) =>
      panelSpec({ intent: "correlation", chart: "scatter", encoding }, ["latency", "archive"]);
    expect(only(sem(sc({ y: { scale: "log" } }), st), "W_LOG_SCALE")).toEqual([]);
    expect(only(sem(sc({ x: { scale: "log" } }), st), "W_LOG_SCALE")).toHaveLength(1);
  });
  it("ignores charts without a numeric value axis", () => {
    const d = sem(
      panelSpec({ intent: "single-value", chart: "stat" }),
      panelState(0, ["latency", span(9)]),
    );
    expect(only(d, "W_LOG_SCALE")).toEqual([]);
  });
  describe("D-189: not raised when the axis has values <= 0", () => {
    const withValues = (spanOrders: number, ...values: Array<number | null>) => ({
      ok: true as const,
      output: {
        kind: "metric",
        series: [{ labels: {}, points: values.map((v, i) => [i, v]) }],
      } as never,
      steps: [shape({ spanOrders })],
    });
    const dual = (encoding: Json = {}) =>
      panelSpec({ intent: "correlation", chart: "line-dual-axis", encoding }, [
        "latency",
        "archive",
      ]);
    const sc = (encoding: Json = {}) =>
      panelSpec({ intent: "correlation", chart: "scatter", encoding }, ["latency", "archive"]);
    const n = (d: ReturnType<typeof sem>) => only(d, "W_LOG_SCALE").length;
    it("zero or negative values suppress the warning; null does not", () => {
      expect(n(sem(panelSpec(), panelState(0, ["latency", withValues(6, 0, 1e6)])))).toBe(0);
      expect(n(sem(panelSpec(), panelState(0, ["latency", withValues(6, -5, 1e6)])))).toBe(0);
      expect(n(sem(panelSpec(), panelState(0, ["latency", withValues(6, null, 1, 1e6)])))).toBe(1);
    });
    it("all-positive data still warns", () => {
      expect(n(sem(panelSpec(), panelState(0, ["latency", withValues(5, 1, 1e5)])))).toBe(1);
    });
    it("dual axis: y2 holding 0 does not suppress y", () => {
      const st = panelState(
        0,
        ["latency", withValues(5, 1, 1e5)],
        ["archive", withValues(5, 0, 7)],
      );
      const d = only(sem(dual(), st), "W_LOG_SCALE");
      expect(d).toHaveLength(1);
      // y2 (the archive input) is suppressed by its own zero; flip it: zero on y suppresses y, y2 still warns
      const st2 = panelState(
        0,
        ["latency", withValues(5, 0, 1e5)],
        ["archive", withValues(5, 1, 1e5)],
      );
      expect(n(sem(dual(), st2))).toBe(1);
      const st3 = panelState(
        0,
        ["latency", withValues(5, 0, 1e5)],
        ["archive", withValues(5, 0, 1e5)],
      );
      expect(n(sem(dual(), st3))).toBe(0);
    });
    it("scatter: input 0 is x, the others are y", () => {
      const st = panelState(
        0,
        ["latency", withValues(5, 0, 1e5)],
        ["archive", withValues(5, 1, 1e5)],
      );
      expect(n(sem(sc(), st))).toBe(1); // y still warns
      expect(n(sem(sc({ y: { scale: "log" } }), st))).toBe(0); // x suppressed by 0, y is log
      const st2 = panelState(
        0,
        ["latency", withValues(5, 1, 1e5)],
        ["archive", withValues(5, -1, 1e5)],
      );
      expect(n(sem(sc(), st2))).toBe(1); // x warns, y suppressed
    });
    it("D-189: the suggestion names the axis that warns", () => {
      const sug = (s: Json, st: ReturnType<typeof panelState>) =>
        only(sem(s, st), "W_LOG_SCALE")[0]?.suggestion;
      const p5 = withValues(5, 1, 1e5);
      const flat = withValues(1, 1, 5);
      expect(sug(panelSpec(), panelState(0, ["latency", p5]))).toBe(
        'set encoding.y.scale to "log"',
      );
      expect(sug(dual(), panelState(0, ["latency", flat], ["archive", p5]))).toBe(
        'set encoding.y2.scale to "log"',
      );
      expect(sug(dual(), panelState(0, ["latency", p5], ["archive", flat]))).toBe(
        'set encoding.y.scale to "log"',
      );
      expect(sug(sc(), panelState(0, ["latency", p5], ["archive", flat]))).toBe(
        'set encoding.x.scale to "log"',
      );
    });
    it("other charts: every input is on y", () => {
      const s = panelSpec({}, ["latency", "archive"]);
      const st = panelState(
        0,
        ["latency", withValues(5, 1, 1e5)],
        ["archive", withValues(0, 0, 1)],
      );
      expect(n(sem(s, st))).toBe(0);
    });
  });
});

describe("W_GAPS", () => {
  it("warns above 5 % (5.1 yes, 5 no) with the worst input", () => {
    const g = (p: number) => metric({ gapsPct: p });
    const s = panelSpec({}, ["latency", "archive"]);
    const d = sem(s, panelState(0, ["latency", g(5.1)], ["archive", g(12.5)]));
    expect(has(d, "W_GAPS", "/panels/0/data")?.message).toBe("12.5% of points are missing");
    expect(only(sem(s, panelState(0, ["latency", g(5)], ["archive", g(0)])), "W_GAPS")).toEqual([]);
    expect(only(sem(panelSpec(), panelState(0, ["latency", g(5.1)])), "W_GAPS")).toHaveLength(1);
  });
});

describe("W_STACKED_GAUGE", () => {
  const stacked = (chart: string, transform?: Json[]) =>
    panelSpec({ intent: "composition", chart, ...(transform ? { transform } : {}) });
  const gauge = metric({ metricType: "gauge" });
  it("warns for gauges on area-stacked and bar-stacked only", () => {
    for (const chart of ["area-stacked", "bar-stacked"]) {
      expect(
        has(
          sem(stacked(chart), panelState(0, ["latency", gauge])),
          "W_STACKED_GAUGE",
          "/panels/0/chart",
        )?.message,
      ).toBe("stacking gauge values that may not add up");
    }
    expect(only(sem(panelSpec(), panelState(0, ["latency", gauge])), "W_STACKED_GAUGE")).toEqual(
      [],
    );
    expect(
      only(
        sem(stacked("area-stacked"), panelState(0, ["latency", metric({ metricType: "unknown" })])),
        "W_STACKED_GAUGE",
      ),
    ).toEqual([]);
  });
  it("is silent when the chain has rate, increase, count_over_time or group_by_level", () => {
    for (const op of ["rate", "increase", "count_over_time", "group_by_level"]) {
      const s = stacked("area-stacked", [{ op }]);
      expect([op, only(sem(s, panelState(0, ["latency", gauge])), "W_STACKED_GAUGE")]).toEqual([
        op,
        [],
      ]);
    }
  });
});

describe("ordering and sharing", () => {
  it("returns sorted, deterministic diagnostics regardless of rule order", () => {
    const s = panelSpec({}, ["latency", "archive"]);
    const st = panelState(
      0,
      [
        "latency",
        metric({
          metricType: "counter",
          unit: "bytes",
          seriesCount: 30,
          gapsPct: 9,
          spanOrders: 5,
        }),
      ],
      ["archive", metric({ unit: "seconds" })],
    );
    const a = sem(s, st);
    const b = runRules(ctx(s, { panels: [st] }), "semantic", [...RULES].reverse());
    expect(b).toEqual(a);
    expect(a.map((x) => x.code)).toEqual([
      "E_TOO_MANY_SERIES", // /panels/0/chart sorts before /panels/0/data
      "E_COUNTER_NO_RATE",
      "E_UNIT_MIX",
      "W_GAPS",
      "W_LOG_SCALE",
    ]);
  });
  it("sanitizes untrusted data ids and keeps messages within 300 chars", () => {
    const id = "x".repeat(400);
    const s = panelSpec({}, id);
    const d = sem(s, panelState(0, [id, metric({ metricType: "counter" })]));
    expect(d[0]?.message.length).toBeLessThanOrEqual(300);
  });
});
