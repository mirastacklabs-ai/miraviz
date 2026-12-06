import { describe, expect, it } from "vitest";
import { runRules } from "../../src/index.js";
import { ctx, has, loadedMetric, spec } from "./helpers.js";

const ref = (s: ReturnType<typeof spec>, over = {}) => runRules(ctx(s, over), "reference");

describe("valid spec", () => {
  it("has no reference diagnostics", () => {
    expect(ref(spec())).toEqual([]);
  });
});

describe("duplicate-id", () => {
  it("flags the second occurrence", () => {
    const s = spec();
    s.panels.push({ ...s.panels[0] });
    const d = ref(s);
    expect(has(d, "E_DUPLICATE_ID", "/panels/1/id")?.message).toBe(
      'panel id "p95" is used more than once',
    );
    expect(d.filter((x) => x.code === "E_DUPLICATE_ID")).toHaveLength(1);
  });
});

describe("data-ref", () => {
  it("flags a string ref with did-you-mean", () => {
    const s = spec();
    s.panels[0].data = "latensy";
    const x = has(ref(s), "E_UNKNOWN_DATA_REF", "/panels/0/data");
    expect(x?.suggestion).toBe('did you mean "latency"?');
    expect(x?.file).toBe("specs/x.miraviz.json");
  });
  it("flags array items and diff baselines, listing defined ids when nothing is close", () => {
    const s = spec();
    s.panels[0].data = ["latency", "zzzzzzzz"];
    s.panels[0].transform = [{ op: "diff", baseline: "qqqqqqqq" }];
    const d = ref(s);
    expect(has(d, "E_UNKNOWN_DATA_REF", "/panels/0/data/1")?.suggestion).toBe(
      "defined: archive, latency",
    );
    expect(has(d, "E_UNKNOWN_DATA_REF", "/panels/0/transform/0/baseline")).toBeDefined();
  });
  it("sanitizes untrusted ids and caps length", () => {
    const s = spec();
    s.panels[0].data = "\u001b[31mred\u202e" + "x".repeat(400);
    const x = has(ref(s), "E_UNKNOWN_DATA_REF", "/panels/0/data");
    expect(x?.message.includes("\u001b") || x?.message.includes("\u202e")).toBe(false);
    expect(x?.message.length).toBeLessThanOrEqual(300);
  });
});

describe("time", () => {
  it("requires time for a time-ranged source", () => {
    const s = spec();
    delete s.time;
    const x = has(ref(s), "E_TIME", "/time");
    expect(x?.message).toBe('time is required: data entry "latency" uses a time-ranged source');
  });
  it("does not require time for pprof-http or file entries", () => {
    const s = spec();
    delete s.time;
    s.data = { p: { source: "pp", query: { profile: "heap" } }, f: { file: "a.json" } };
    s.panels[0].data = "p";
    const c = ctx(s, { sources: { sources: { pp: { type: "pprof-http", url: "http://z" } } } });
    expect(runRules(c, "reference")).toEqual([]);
  });
  it("flags from >= to for absolute and relative pairs, not for mixed", () => {
    const s = spec();
    s.time = { from: "2026-01-02T00:00Z", to: "2026-01-01T00:00Z" };
    expect(has(ref(s), "E_TIME", "/time")?.suggestion).toBe("swap from and to");
    s.time = { from: "now-1h", to: "now-2h" };
    expect(has(ref(s), "E_TIME", "/time")).toBeDefined();
    s.time = { from: "now-1h", to: "now" };
    expect(ref(s)).toEqual([]);
    s.time = { from: "2026-01-01T00:00Z", to: "now" };
    expect(ref(s)).toEqual([]);
  });
  it("flags impossible calendar dates, long durations and bad steps", () => {
    const s = spec();
    s.time = { from: "2026-02-31T00:00Z", to: "now-4000d", step: "9999999d" };
    const d = ref(s);
    expect(has(d, "E_TIME", "/time/from")).toBeDefined();
    expect(has(d, "E_TIME", "/time/to")).toBeDefined();
    expect(has(d, "E_TIME", "/time/step")).toBeDefined();
  });
  it("flags window start >= end", () => {
    const s = spec();
    s.panels[0].transform = [
      { op: "window", start: "2026-01-02T00:00Z", end: "2026-01-01T00:00Z" },
    ];
    expect(has(ref(s), "E_TIME", "/panels/0/transform/0/end")?.message).toBe(
      "window is empty: start ≥ end",
    );
  });
  it("without the sources config runs only in the post-data pass, using provenance types", () => {
    const s = spec();
    delete s.time;
    const entries = { latency: loadedMetric() };
    const c = ctx(s, { sources: null, entries });
    expect(runRules(c, "reference")).toEqual([]);
    expect(has(runRules(c, "post-data"), "E_TIME", "/time")).toBeDefined();
    expect(runRules(ctx(s, { sources: null }), "post-data")).toEqual([]); // no loaded entry: skipped
    expect(runRules(ctx(s), "post-data")).toEqual([]); // config present: empty
  });
});

describe("source-unknown", () => {
  it("flags with did-you-mean", () => {
    const s = spec();
    s.data.latency.source = "prm";
    const x = has(ref(s), "E_SOURCE_UNKNOWN", "/data/latency/source");
    expect(x?.message).toBe('source "prm" is not in miraviz.sources.json');
    expect(x?.suggestion).toBe('did you mean "prom"?');
  });
  it("falls back to `run miraviz sources list` with an empty config and skips an absent config", () => {
    const s = spec();
    const x = has(ref(s, { sources: { sources: {} } }), "E_SOURCE_UNKNOWN", "/data/latency/source");
    expect(x?.suggestion).toBe("run miraviz sources list");
    expect(ref(s, { sources: null })).toEqual([]);
  });
});

describe("query-shape", () => {
  it("flags a missing and an extra field with the pointer on the query", () => {
    const s = spec();
    s.data.latency.query = { expr: "up", extra: 1 };
    const d = ref(s);
    const x = d.find((y) => y.code === "E_QUERY_SHAPE");
    expect(x?.pointer).toBe("/data/latency/query/extra");
    expect(x?.message).toMatch(/^query for prometheus: /);
    expect(x?.suggestion).toBe('expected {"expr": string}');
    s.data.latency.query = {};
    expect(
      ref(s).some((y) => y.code === "E_QUERY_SHAPE" && y.pointer === "/data/latency/query"),
    ).toBe(true);
  });
  it("uses the snapshot connector type without the config (post-data)", () => {
    const s = spec();
    s.data.latency.query = { nope: 1 };
    const c = ctx(s, { sources: null, entries: { latency: loadedMetric() } });
    expect(runRules(c, "reference")).toEqual([]);
    expect(runRules(c, "post-data").some((x) => x.code === "E_QUERY_SHAPE")).toBe(true);
  });
  it("skips an unknown source (source-unknown reports it)", () => {
    const s = spec();
    s.data.latency.source = "nope";
    s.data.latency.query = {};
    expect(ref(s).map((x) => x.code)).toEqual(["E_SOURCE_UNKNOWN"]);
  });
});

describe("path", () => {
  it.each(["../../etc/passwd", "/etc/passwd", "a/../../../x.json", "C:\\x.json", "a\0b"])(
    "flags %j",
    (file) => {
      const s = spec();
      s.data.archive.file = file;
      const x = has(ref(s), "E_PATH", "/data/archive/file");
      expect(x?.message).toContain("is outside the working directory");
    },
  );
  it("allows files under cwd, including `..` that stays inside", () => {
    const s = spec();
    s.data.archive.file = "../data/x.json"; // specs/x.miraviz.json -> ./data/x.json
    expect(ref(s)).toEqual([]);
  });
});

describe("intent-chart", () => {
  it("flags a chart outside the intent's table", () => {
    const s = spec();
    s.panels[0].chart = "heatmap";
    const x = has(ref(s), "E_INTENT_CHART_MISMATCH", "/panels/0/chart");
    expect(x?.message).toBe('chart "heatmap" is not allowed for intent "trend"');
    expect(x?.suggestion).toBe("use one of: line, area");
  });
  it.each([
    ["flame", "flamegraph"],
    ["trace-list", "table"],
    ["log-volume", "bar"],
  ])("accepts %s + %s", (intent, chart) => {
    const s = spec();
    Object.assign(s.panels[0], { intent, chart });
    expect(ref(s)).toEqual([]);
  });
});
