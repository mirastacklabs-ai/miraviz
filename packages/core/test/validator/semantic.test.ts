import { describe, expect, it } from "vitest";
import { runRules } from "../../src/index.js";
import { type Json, ctx, has, loadedMetric, ok, panelState, shape, spec } from "./helpers.js";

const sem = (s: ReturnType<typeof spec>, panels: ReturnType<typeof panelState>[], over = {}) =>
  runRules(ctx(s, { panels, ...over }), "semantic");

describe("transform-kind", () => {
  it("maps the outcome error pointer under the panel's transform array, once for repeated inputs", () => {
    const s = spec();
    s.panels[0].data = ["latency", "archive"];
    s.panels[0].transform = [{ op: "group_by_level" }];
    const err = {
      ok: false as const,
      error: {
        code: "E_TRANSFORM_KIND" as const,
        severity: "error" as const,
        pointer: "/0/op",
        message: "group_by_level does not apply to metric data",
        suggestion: "group_by_level accepts log",
      },
      steps: [shape()],
    };
    const d = sem(s, [panelState(0, ["latency", err], ["archive", err])]);
    expect(d.filter((x) => x.code === "E_TRANSFORM_KIND")).toHaveLength(1);
    expect(has(d, "E_TRANSFORM_KIND", "/panels/0/transform/0/op")?.suggestion).toBe(
      "group_by_level accepts log",
    );
  });
});

describe("unknown-label", () => {
  const withSteps = (labels: string[][]) =>
    ok(
      "metric",
      labels.map((l) => shape({ labels: l })),
    );
  it("flags by, filter.label and encoding.color with did-you-mean, using each step's labels", () => {
    const s = spec();
    s.panels[0].transform = [
      { op: "sum", by: ["job", "instanse"] },
      { op: "filter", label: "jobb", operator: "=", value: "a" },
    ];
    s.panels[0].encoding = { color: "zzzzzzzz" };
    const o = withSteps([["instance", "job"], ["job"], ["job"]]);
    const d = sem(s, [panelState(0, ["latency", o])]);
    expect(has(d, "E_UNKNOWN_LABEL", "/panels/0/transform/0/by/1")?.suggestion).toBe(
      'did you mean "instance"?',
    );
    expect(has(d, "E_UNKNOWN_LABEL", "/panels/0/transform/1/label")?.suggestion).toBe(
      'did you mean "job"?',
    );
    expect(has(d, "E_UNKNOWN_LABEL", "/panels/0/encoding/color")?.suggestion).toBe("labels: job");
    expect(d.filter((x) => x.code === "E_UNKNOWN_LABEL")).toHaveLength(3);
  });
  it("accepts labels that exist at that step, even if later steps drop them", () => {
    const s = spec();
    s.panels[0].transform = [
      { op: "sum", by: ["job"] },
      { op: "avg", by: ["job"] },
    ];
    const o = withSteps([["job"], ["job"], ["job"]]);
    expect(
      sem(s, [panelState(0, ["latency", o])]).filter((x) => x.code === "E_UNKNOWN_LABEL"),
    ).toEqual([]);
  });
  it("reports once per pointer across inputs and skips unloaded inputs", () => {
    const s = spec();
    s.panels[0].data = ["latency", "archive"];
    s.panels[0].transform = [{ op: "sum", by: ["nope"] }];
    const o = withSteps([["job"], []]);
    const d = sem(s, [panelState(0, ["latency", o], ["archive", o])]);
    expect(d.filter((x) => x.code === "E_UNKNOWN_LABEL")).toHaveLength(1);
    expect(sem(s, [panelState(0, ["latency", null])])).toEqual([]);
  });
});

describe("signal-chart", () => {
  const panel = (intent: string, chart: string, data: string | string[] = "latency") => {
    const s = spec();
    Object.assign(s.panels[0], { intent, chart, data });
    return s;
  };
  it("flags log + trace-list + table, trace + log-table + table, metric + trace-list + scatter", () => {
    for (const [kind, intent, chart] of [
      ["log", "trace-list", "table"],
      ["trace", "log-table", "table"],
      ["metric", "trace-list", "scatter"],
    ] as const) {
      const d = sem(panel(intent, chart), [panelState(0, ["latency", ok(kind)])]);
      const x = has(d, "E_SIGNAL_CHART_MISMATCH", "/panels/0/chart");
      expect(x?.message).toBe(`chart "${chart}" cannot show ${kind} data`);
      expect(x?.suggestion).toMatch(new RegExp(`^for ${kind} use: `));
    }
  });
  it("accepts matching kinds", () => {
    const d = sem(panel("log-table", "table"), [panelState(0, ["latency", ok("log")])]);
    expect(d).toEqual([]);
  });
  it("flags inputs that end with different kinds", () => {
    const s = panel("comparison", "line", ["latency", "archive"]);
    const d = sem(s, [panelState(0, ["latency", ok("metric")], ["archive", ok("log")])]);
    expect(has(d, "E_SIGNAL_CHART_MISMATCH", "/panels/0/chart")?.message).toBe(
      'chart "line" cannot mix log and metric data',
    );
  });
  it("suggests diff for a plain profile on flame-diff and group_by_level for logs on log-volume", () => {
    let d = sem(panel("flame-diff", "flamegraph"), [panelState(0, ["latency", ok("profile")])]);
    expect(has(d, "E_SIGNAL_CHART_MISMATCH", "/panels/0/chart")?.suggestion).toContain("add diff");
    d = sem(panel("log-volume", "bar"), [panelState(0, ["latency", ok("log")])]);
    expect(has(d, "E_SIGNAL_CHART_MISMATCH", "/panels/0/chart")?.suggestion).toContain(
      "add group_by_level",
    );
  });
  it("requires histogram buckets for histogram/heatmap, any type for boxplot", () => {
    const gauge = ok("metric", [shape({ metricType: "gauge" })]);
    const hist = ok("metric", [shape({ metricType: "histogram" })]);
    const hm = (o: typeof gauge, chart = "heatmap") =>
      sem(panel("distribution", chart), [panelState(0, ["latency", o])]);
    expect(has(hm(gauge), "E_SIGNAL_CHART_MISMATCH", "/panels/0/chart")?.suggestion).toContain(
      "bucketize",
    );
    expect(hm(gauge, "histogram")).toHaveLength(1);
    expect(hm(hist)).toEqual([]);
    expect(hm(gauge, "boxplot")).toEqual([]);
  });
  it("log-volume metric data must come from a log entry or a loki/victorialogs metric query", () => {
    const s = panel("log-volume", "bar");
    const st = [panelState(0, ["latency", ok("metric")])];
    expect(sem(s, st, { entries: { latency: loadedMetric({ kind: "log" }) } })).toEqual([]);
    expect(sem(s, st, { entries: { latency: loadedMetric() } })).toHaveLength(1); // prometheus
    s.data.latency.source = "loki";
    s.data.latency.query = { expr: 'rate({a="b"}[1m])' };
    expect(sem(s, st, { entries: { latency: loadedMetric() } })).toEqual([]);
  });
  it("log-volume over a file entry that holds a loki/victorialogs snapshot is accepted (D-134)", () => {
    const s = panel("log-volume", "bar");
    s.panels[0].data = "archive";
    const st = [panelState(0, ["archive", ok("metric")])];
    const snapOf = (connector: string) =>
      loadedMetric({ provenance: { ...(loadedMetric() as Json).provenance, connector } });
    for (const c of ["loki", "victorialogs"]) {
      expect(sem(s, st, { entries: { archive: snapOf(c) } })).toEqual([]);
    }
    expect(sem(s, st, { entries: { archive: snapOf("prometheus") } })).toHaveLength(1);
    const plain = loadedMetric({ provenance: { type: "file", file: "a.json", format: "csv" } });
    expect(sem(s, st, { entries: { archive: plain } })).toHaveLength(1);
  });
  it("skips panels with an unloaded or failed input and charts the intent rule owns", () => {
    expect(sem(panel("log-table", "table"), [panelState(0, ["latency", null])])).toEqual([]);
    expect(sem(panel("trend", "table"), [panelState(0, ["latency", ok("log")])])).toEqual([]);
  });
});
