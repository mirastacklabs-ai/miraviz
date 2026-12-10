/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { MiravizError, hydrateOption } from "@miraviz/core";
import { buildOption, renderOptionSvg } from "../src/index.js";
import { BUCKET_CELLS_MAX } from "../src/option/buckets.js";
import { expectGolden } from "../../../tests/support/golden.js";
import { HOSTILE, STEP, T0, input, metric, metricAt } from "./fixtures.js";

const size = { width: 600, height: 320 };

// Cumulative buckets (Prometheus convention), 3 timestamps, two instances.
// A de-cumulated: le1 [1,2,3]  le5 [3,4,6]  +Inf [1,2,3]; B: le1 [0,1,1]  le5 [2,1,3]  +Inf [0,1,0].
// Sums: le1 [1,3,4]  le5 [5,5,9]  +Inf [1,3,3]; means over time: 8/3, 19/3, 7/3.
const HIST = metric([
  { labels: { job: "a", le: "1" }, values: [1, 2, 3] },
  { labels: { job: "a", le: "5" }, values: [4, 6, 9] },
  { labels: { job: "a", le: "+Inf" }, values: [5, 8, 12] },
  { labels: { job: "b", le: "+Inf" }, values: [2, 3, 4] },
  { labels: { job: "b", le: "1" }, values: [0, 1, 1] },
  { labels: { job: "b", le: "5" }, values: [2, 2, 4] },
]);
const HINT = { intent: "distribution" as const };

describe("histogram", () => {
  it("de-cumulates per instance, sums over series, averages over time; sorted bins", () => {
    const o = buildOption(input("histogram", [HIST], HINT)) as any;
    expect(o.xAxis.type).toBe("category");
    expect(o.xAxis.data).toEqual(["1", "5", "+Inf"]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]).toMatchObject({ id: "s0", name: "count", type: "bar" });
    const d = o.series[0].data as number[];
    expect(d[0]).toBeCloseTo(8 / 3, 10);
    expect(d[1]).toBeCloseTo(19 / 3, 10);
    expect(d[2]).toBeCloseTo(7 / 3, 10);
    expect(o.animation).toBe(false);
    expect(o.yAxis.axisLabel.formatter).toBe("$mv:value:count");
  });

  it("drops an all-zero +Inf bin (D-89), keeps numeric order (not text order)", () => {
    const d = metric([
      { labels: { le: "10" }, values: [3] },
      { labels: { le: "2" }, values: [1] },
      { labels: { le: "+Inf" }, values: [3] },
    ]);
    const o = buildOption(input("histogram", [d], HINT)) as any;
    expect(o.xAxis.data).toEqual(["2", "10"]);
    expect(o.series[0].data).toEqual([1, 2]);
  });

  it("a negative delta (counter reset) is null, not 0; bad le ignored; null gaps (Q04)", () => {
    const d = metric([
      { labels: { le: "1" }, values: [5, null] },
      { labels: { le: "2" }, values: [3, 4] },
      { labels: { le: "bogus" }, values: [9, 9] },
      { labels: {}, values: [9, 9] },
    ]);
    const o = buildOption(input("histogram", [d], HINT)) as any;
    expect(o.xAxis.data).toEqual(["1", "2"]);
    // t0: le1 = 5, le2 = 3-5 < 0 -> null; t1: le1 null, le2 null (previous bucket unknown)
    expect(o.series[0].data).toEqual([5, null]);
  });

  it("without a +Inf series there is no overflow bin; counts above the last bound are not invented (Q04)", () => {
    const d = metric([
      { labels: { le: "1" }, values: [2] },
      { labels: { le: "5" }, values: [3] },
    ]);
    const o = buildOption(input("histogram", [d], HINT)) as any;
    expect(o.xAxis.data).toEqual(["1", "5"]);
    expect(o.series[0].data).toEqual([2, 1]);
  });

  it("log scale: a bin whose mean is <= 0 is null; linear keeps 0 (Q08)", () => {
    const d = metric([
      { labels: { le: "1" }, values: [0, 0] },
      { labels: { le: "5" }, values: [3, 3] },
    ]);
    const lin = buildOption(input("histogram", [d], HINT)) as any;
    expect(lin.series[0].data).toEqual([0, 3]);
    const log = buildOption(
      input("histogram", [d], { ...HINT, encoding: { y: { scale: "log" } } }),
    ) as any;
    expect(log.series[0].data).toEqual([null, 3]);
  });

  it("no bucket series gives an empty chart", () => {
    const o = buildOption(input("histogram", [metric([{ labels: {}, values: [1] }])], HINT)) as any;
    expect(o.xAxis.data).toEqual([]);
    expect(o.series[0].data).toEqual([]);
  });

  it("encoding.y.unit and log scale; html tooltip, no dataZoom (not a time axis)", () => {
    const h = buildOption(
      input("histogram", [HIST], {
        ...HINT,
        encoding: { y: { unit: "ops", scale: "log" } },
      }),
    ) as any;
    expect(h.yAxis.type).toBe("log");
    expect(h.yAxis.axisLabel.formatter).toBe("$mv:value:ops");
    expect(h.tooltip.trigger).toBe("axis");
    expect(h).not.toHaveProperty("dataZoom");
    const s = buildOption(input("histogram", [HIST], { ...HINT, target: "svg" })) as any;
    expect(s).not.toHaveProperty("tooltip");
  });

  it("non-metric input throws E_INTERNAL", () => {
    const bad = input("histogram", [HIST], HINT);
    (bad.inputs[0] as any).data = { kind: "log", entries: [] };
    expect(() => buildOption(bad)).toThrow(MiravizError);
  });
});

describe("heatmap", () => {
  it("x = time columns, y = bucket rows, value = de-cumulated sum; null cells omitted", () => {
    const o = buildOption(input("heatmap", [HIST], HINT)) as any;
    expect(o.xAxis.type).toBe("category");
    expect(o.yAxis.type).toBe("category");
    expect(o.yAxis.data).toEqual(["1", "5", "+Inf"]);
    expect(o.xAxis.data).toEqual([0, 1, 2].map((i) => timeText(T0 + i * STEP)));
    const s = o.series[0];
    expect(s).toMatchObject({ id: "s0", name: "count", type: "heatmap" });
    expect(s.data).toEqual([
      [0, 0, 1],
      [0, 1, 5],
      [0, 2, 1],
      [1, 0, 3],
      [1, 1, 5],
      [1, 2, 3],
      [2, 0, 4],
      [2, 1, 9],
      [2, 2, 3],
    ]);
    expect(o.visualMap).toMatchObject({ type: "continuous", min: 0, max: 9 });
    expect(o.visualMap.text).toEqual(["9", "0"]);
    expect(o.visualMap.inRange.color).toEqual(input("heatmap", [HIST], HINT).theme.sequential);
  });

  it("omits null cells and uses a unit range when every value is 0", () => {
    const d = metric([
      { labels: { le: "1" }, values: [0, null] },
      { labels: { le: "+Inf" }, values: [0, 0] },
    ]);
    const o = buildOption(input("heatmap", [d], HINT)) as any;
    expect(o.series[0].data).toEqual([[0, 0, 0]]);
    expect(o.visualMap.max).toBe(1);
  });

  it("caps the columns at 500 by averaging consecutive groups (D-90)", () => {
    const n = 1200;
    const d = metric([
      { labels: { le: "1" }, values: Array.from({ length: n }, (_, i) => i) },
      { labels: { le: "+Inf" }, values: Array.from({ length: n }, (_, i) => i + 10) },
    ]);
    const o = buildOption(input("heatmap", [d], HINT)) as any;
    expect(o.xAxis.data.length).toBe(400); // ceil(1200/500) = 3 per group -> 400 columns
    expect(o.series[0].data[0]).toEqual([0, 0, 1]); // mean(0,1,2)
    expect(o.series[0].data[1]).toEqual([0, 1, 10]); // +Inf: delta 10 constant
  });

  it("reports the averaging as a notice, only past 500 columns (D-188)", () => {
    const mk = (n: number) =>
      metric([
        { labels: { le: "1" }, values: Array.from({ length: n }, (_, i) => i) },
        { labels: { le: "+Inf" }, values: Array.from({ length: n }, (_, i) => i + 10) },
      ]);
    const seen: string[] = [];
    const withSink = buildOption({
      ...input("heatmap", [mk(1200)], HINT),
      notice: (t: string) => seen.push(t),
    });
    expect(seen).toEqual(["1,200 timestamps averaged into 400 columns of up to 3"]);
    expect(JSON.stringify(withSink)).toBe(
      JSON.stringify(buildOption(input("heatmap", [mk(1200)], HINT))),
    );
    const none: string[] = [];
    buildOption({ ...input("heatmap", [mk(500)], HINT), notice: (t: string) => none.push(t) });
    expect(none).toEqual([]);
  });

  it("ignores encoding.y.scale (Q08)", () => {
    const a = buildOption(input("heatmap", [HIST], HINT));
    const b = buildOption(input("heatmap", [HIST], { ...HINT, encoding: { y: { scale: "log" } } }));
    expect(b).toEqual(a);
  });

  it("html: own-id inside dataZoom (no toolbox) and xAxis.mvTimes (epoch ms per column); svg has none (D-167, D-169)", () => {
    const h = buildOption(input("heatmap", [HIST], HINT)) as any;
    expect(h.xAxis.mvTimes).toEqual([0, 1, 2].map((i) => T0 + i * STEP));
    expect(h.dataZoom).toEqual([
      { type: "inside", id: "mv-heatmap-x", xAxisIndex: 0, filterMode: "none" },
    ]);
    expect(h).not.toHaveProperty("toolbox"); // a toolbox brush would be re-dispatched by connect in ms (D-169)
    const s = buildOption(input("heatmap", [HIST], { ...HINT, target: "svg" })) as any;
    expect(s).not.toHaveProperty("dataZoom");
    expect(s).not.toHaveProperty("toolbox");
    expect(s.xAxis).not.toHaveProperty("mvTimes");
  });

  it("svg target has no tooltip", () => {
    const s = buildOption(input("heatmap", [HIST], { ...HINT, target: "svg" })) as any;
    expect(s).not.toHaveProperty("tooltip");
    const h = buildOption(input("heatmap", [HIST], HINT)) as any;
    expect(h.tooltip.trigger).toBe("item");
  });
});

function timeText(ts: number): string {
  return new Date(ts).toISOString().slice(0, 19).replace("T", " ");
}

describe("boxplot", () => {
  const B = metric([
    { labels: { svc: "a" }, values: [1, 2, 3, 4, 5, null] },
    { labels: { svc: "b" }, values: [10, 20] },
    { labels: { svc: "empty" }, values: [null, null] },
  ]);
  it("min, q1, median, q3, max with linear interpolation; one box per series", () => {
    const inp = input("boxplot", [B], HINT);
    const o = buildOption(inp) as any;
    expect(o.xAxis.data).toEqual(["a", "b"]);
    expect(o.series).toHaveLength(1);
    expect(o.series[0]).toMatchObject({ id: "s0", type: "boxplot" });
    expect(o.series[0].data.map((x: any) => x.value)).toEqual([
      [1, 2, 3, 4, 5],
      [10, 12.5, 15, 17.5, 20],
    ]);
    expect(o.series[0].data[1].itemStyle.borderColor).toBe(inp.theme.palette[1]);
    expect(o.yAxis.axisLabel.formatter).toBe("$mv:value");
  });
  it("uses the series' unit and encoding.color naming", () => {
    const d = metric([{ labels: { svc: "a", env: "x" }, values: [1, 3] }], "bytes");
    const o = buildOption(input("boxplot", [d], { ...HINT, encoding: { color: "env" } })) as any;
    expect(o.xAxis.data).toEqual(["x"]);
    expect(o.yAxis.axisLabel.formatter).toBe("$mv:value:bytes");
    expect(o.series[0].data[0].value).toEqual([1, 1.5, 2, 2.5, 3]);
  });
  it("single value gives a flat box", () => {
    const d = metric([{ labels: {}, values: [7] }]);
    const o = buildOption(input("boxplot", [d], HINT)) as any;
    expect(o.series[0].data[0].value).toEqual([7, 7, 7, 7, 7]);
  });
});

describe("scatter (metric correlation)", () => {
  const X = metric([
    { labels: { __name__: "cpu", host: "a" }, values: [1, 2, 3, 4] },
    { labels: { __name__: "cpu", host: "b" }, values: [5, 6, 7, 8] },
  ]);
  const Y = metricAt([
    {
      labels: { __name__: "mem", host: "a" },
      points: [
        [T0, 10],
        [T0 + STEP, null],
        [T0 + 2 * STEP, 30],
        [T0 + 3 * STEP, 40],
      ],
    },
    { labels: { __name__: "mem", host: "b" }, points: [[T0 + STEP, 60]] },
    { labels: { __name__: "mem", host: "zzz" }, points: [[T0, 1]] },
  ]);
  const opts = { intent: "correlation" as const };

  it("joins on equal tsMs and equal labels (ignoring __name__); one series without color", () => {
    const o = buildOption(input("scatter", [X, Y], opts)) as any;
    expect(o.series).toHaveLength(1);
    expect(o.series[0]).toMatchObject({ id: "s0", name: "mem vs cpu", type: "scatter" });
    expect(o.series[0].data).toEqual([
      [1, 10],
      [6, 60],
      [3, 30],
      [4, 40],
    ]);
    expect(o.xAxis.type).toBe("value");
    expect(o.yAxis.type).toBe("value");
  });

  it("one series per color value, sorted, palette by index; missing label is (none)", () => {
    const inp = input("scatter", [X, Y], { ...opts, encoding: { color: "host" } });
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["a", "b"]);
    expect(o.series[0].data).toEqual([
      [1, 10],
      [3, 30],
      [4, 40],
    ]);
    expect(o.series[1].data).toEqual([[6, 60]]);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual(inp.theme.palette.slice(0, 2));
    expect(o.legend.data).toEqual(["a", "b"]);
    const none = buildOption(
      input("scatter", [X, Y], { ...opts, encoding: { color: "nope" } }),
    ) as any;
    expect(none.series.map((s: any) => s.name)).toEqual(["(none)"]);
  });

  it("units: x from data[0] (or encoding.x), y from data[1] (or encoding.y); scales", () => {
    const x = metric([{ labels: {}, values: [1, 2] }], "seconds");
    const y = metric([{ labels: {}, values: [3, 4] }], "bytes");
    const o = buildOption(input("scatter", [x, y], opts)) as any;
    expect(o.xAxis.axisLabel.formatter).toBe("$mv:value:seconds");
    expect(o.yAxis.axisLabel.formatter).toBe("$mv:value:bytes");
    const e = buildOption(
      input("scatter", [x, y], {
        ...opts,
        encoding: { x: { unit: "ms", scale: "log" }, y: { unit: "percent", scale: "log" } },
      }),
    ) as any;
    expect(e.xAxis.axisLabel.formatter).toBe("$mv:value:ms");
    expect(e.xAxis.type).toBe("log");
    expect(e.yAxis.type).toBe("log");
    expect(e.yAxis.axisLabel.formatter).toBe("$mv:value:percent");
  });

  it("a literal (none) label value and a missing label are separate series (Q06)", () => {
    const x = metric([
      { labels: { __name__: "c", k: "(none)" }, values: [1] },
      { labels: { __name__: "c", k: "z" }, values: [2] },
      { labels: { __name__: "c" }, values: [3] },
    ]);
    const y = metric([
      { labels: { __name__: "m", k: "(none)" }, values: [10] },
      { labels: { __name__: "m", k: "z" }, values: [20] },
      { labels: { __name__: "m" }, values: [30] },
    ]);
    const o = buildOption(input("scatter", [x, y], { ...opts, encoding: { color: "k" } })) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["(none)", "z", "(none)"]);
    expect(o.series.map((s: any) => s.data)).toEqual([[[1, 10]], [[2, 20]], [[3, 30]]]);
  });

  it("duplicate label keys: the first series wins on each side; unmatched series are dropped (Q06)", () => {
    const x = metric([
      { labels: { __name__: "a", h: "1" }, values: [1, 2] },
      { labels: { __name__: "b", h: "1" }, values: [100, 200] },
      { labels: { __name__: "a", h: "only-x" }, values: [7, 7] },
    ]);
    const y = metric([
      { labels: { __name__: "m", h: "1" }, values: [10, null] },
      { labels: { __name__: "n", h: "1" }, values: [50, 60] },
    ]);
    const o = buildOption(input("scatter", [x, y], opts)) as any;
    // x: first series of key h=1; y: first non-null value per timestamp in series order (t1 comes from the 2nd y series)
    expect(o.series[0].data).toEqual([
      [1, 10],
      [2, 60],
    ]);
  });

  it("needs exactly two metric inputs", () => {
    expect(() => buildOption(input("scatter", [X], opts))).toThrow(MiravizError);
  });

  it("no join gives an empty series; html has an item tooltip, svg none", () => {
    const y = metric([{ labels: { host: "q" }, values: [1] }]);
    const o = buildOption(input("scatter", [X, y], opts)) as any;
    expect(o.series[0].data).toEqual([]);
    expect(o.tooltip.trigger).toBe("item");
    expect(buildOption(input("scatter", [X, Y], { ...opts, target: "svg" }))).not.toHaveProperty(
      "tooltip",
    );
  });
});

describe("line-dual-axis", () => {
  const L = metric(
    [{ labels: { __name__: "cpu", host: "a" }, values: [1, 2, null, 4] }],
    "percent",
  );
  const R = metric([{ labels: { __name__: "mem" }, values: [100, 200, 300, 400] }], "bytes");
  const opts = { intent: "correlation" as const };

  it("two y axes; data[0] left, data[1] right; colours by flat series index", () => {
    const inp = input("line-dual-axis", [L, R], opts);
    const o = buildOption(inp) as any;
    expect(o.xAxis.type).toBe("time");
    expect(o.useUTC).toBe(true);
    expect(o.yAxis).toHaveLength(2);
    expect(o.yAxis[0].position).toBe("left");
    expect(o.yAxis[1].position).toBe("right");
    expect(o.yAxis[0].axisLabel.formatter).toBe("$mv:value:percent");
    expect(o.yAxis[1].axisLabel.formatter).toBe("$mv:value:bytes");
    expect(o.yAxis[1].splitLine.show).toBe(false);
    expect(o.series.map((s: any) => [s.id, s.yAxisIndex, s.type])).toEqual([
      ["s0", 0, "line"],
      ["s1", 1, "line"],
    ]);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual(inp.theme.palette.slice(0, 2));
    expect(o.series.map((s: any) => s.name)).toEqual(['{host="a"}', "mem"]);
    expect(o.legend.data).toEqual(o.series.map((s: any) => s.name));
    expect(o.series[0].data[2]).toEqual([T0 + 2 * STEP, null]);
  });

  it("encoding.y / y2 override units and scale each axis", () => {
    const o = buildOption(
      input("line-dual-axis", [L, R], {
        ...opts,
        encoding: { y: { unit: "ratio" }, y2: { unit: "seconds", scale: "log" } },
      }),
    ) as any;
    expect(o.yAxis[0].axisLabel.formatter).toBe("$mv:value:ratio");
    expect(o.yAxis[0].type).toBe("value");
    expect(o.yAxis[1].axisLabel.formatter).toBe("$mv:value:seconds");
    expect(o.yAxis[1].type).toBe("log");
  });

  it("html: time axis tooltip, dataZoom, toolbox; svg: none", () => {
    const h = buildOption(input("line-dual-axis", [L, R], opts)) as any;
    expect(h.tooltip.trigger).toBe("axis");
    expect(h.dataZoom).toEqual([{ type: "inside", xAxisIndex: 0, filterMode: "none" }]);
    expect(h.toolbox.feature.dataZoom.yAxisIndex).toBe("none");
    const s = buildOption(input("line-dual-axis", [L, R], { ...opts, target: "svg" })) as any;
    for (const k of ["dataZoom", "toolbox", "tooltip"]) expect(s).not.toHaveProperty(k);
  });

  it("isolated points get a symbol; needs exactly two metric inputs", () => {
    const d = metric([{ labels: {}, values: [1, null, 2] }]);
    const o = buildOption(input("line-dual-axis", [d, R], opts)) as any;
    expect(o.series[0].data[0]).toEqual({ value: [T0, 1], symbol: "emptyCircle", symbolSize: 6 });
    expect(() => buildOption(input("line-dual-axis", [d], opts))).toThrow(MiravizError);
  });
});

describe("M7a goldens and determinism", () => {
  const X = metric(
    [
      { labels: { __name__: "cpu", host: "a" }, values: [1, 2, 3, 4] },
      { labels: { __name__: "cpu", host: "b" }, values: [5, 6, 7, 8] },
    ],
    "percent",
  );
  const Y = metric(
    [
      { labels: { __name__: "mem", host: "a" }, values: [10, 20, 30, 40] },
      { labels: { __name__: "mem", host: "b" }, values: [60, 50, 40, 30] },
    ],
    "bytes",
  );
  const BOX = metric(
    [
      { labels: { svc: "api" }, values: [1, 2, 3, 4, 5, 9] },
      { labels: { svc: "db" }, values: [10, 20, 15, 12] },
    ],
    "seconds",
  );
  const cases: Array<
    [string, (t: "html" | "svg", th: "light" | "dark") => ReturnType<typeof input>]
  > = [
    ["histogram", (target, theme) => input("histogram", [HIST], { target, theme, ...HINT })],
    ["heatmap", (target, theme) => input("heatmap", [HIST], { target, theme, ...HINT })],
    ["boxplot", (target, theme) => input("boxplot", [BOX], { target, theme, ...HINT })],
    [
      "scatter",
      (target, theme) =>
        input("scatter", [X, Y], {
          target,
          theme,
          intent: "correlation",
          encoding: { color: "host" },
        }),
    ],
    [
      "dual-axis",
      (target, theme) => input("line-dual-axis", [X, Y], { target, theme, intent: "correlation" }),
    ],
  ];
  for (const [name, mk] of cases) {
    for (const target of ["html", "svg"] as const) {
      for (const theme of ["light", "dark"] as const) {
        it(`${name} ${target} ${theme}: option golden, deterministic`, () => {
          const json = JSON.stringify(buildOption(mk(target, theme)), null, 1) + "\n";
          expect(JSON.stringify(buildOption(mk(target, theme)), null, 1) + "\n").toBe(json);
          expectGolden(`render-echarts/option/${name}-${target}-${theme}.json`, json);
        });
      }
    }
    for (const theme of ["light", "dark"] as const) {
      it(`${name} ${theme}: SVG golden, same bytes twice`, () => {
        const o = buildOption(mk("svg", theme));
        const svg = renderOptionSvg(o, size, 0);
        expect(renderOptionSvg(o, size, 0)).toBe(svg);
        expect(svg.startsWith("<svg")).toBe(true);
        expectGolden(`render-echarts/svg/${name}-${theme}.svg`, svg);
      });
    }
  }

  it("html tooltips and formatters are only $mv: placeholders or absent (Q03)", () => {
    const walk = (v: any, path: string, out: Array<[string, unknown]>) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, out));
      else if (v !== null && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (k === "formatter") out.push([`${path}.${k}`, x]);
          if (k !== "data") walk(x, `${path}.${k}`, out);
        }
      }
    };
    for (const [name, mk] of cases) {
      const found: Array<[string, unknown]> = [];
      walk(buildOption(mk("html", "light")), name, found);
      for (const [path, f] of found) {
        expect(typeof f, path).toBe("string");
        expect(f as string, path).toMatch(/^\$mv:(value|time|tooltip)(:[^:]*)?$/);
      }
    }
  });

  it("every placeholder is accepted by hydrateOption", () => {
    for (const [, mk] of cases) {
      expect(() => hydrateOption(buildOption(mk("html", "light")))).not.toThrow();
    }
  });
});

describe("hostile labels", () => {
  const bad = (svg: string) => {
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("<script");
    for (const tag of svg.match(/<[^<>]*>/g) ?? []) expect(tag).not.toMatch(/onerror|alert\(/);
  };
  it("heatmap: hostile instance labels never reach the option; a hostile unit is plain text (Q03)", () => {
    const d = metric(
      HOSTILE.flatMap((h, i) => [
        { labels: { job: h, le: "1" }, values: [1 + i, 2] },
        { labels: { job: h, le: "+Inf" }, values: [2 + i, 4] },
      ]),
    );
    const enc = { y: { unit: HOSTILE[0] as string } };
    for (const target of ["html", "svg"] as const) {
      const o = buildOption(input("heatmap", [d], { target, ...HINT, encoding: enc })) as any;
      const json = JSON.stringify(o);
      expect(json).not.toContain("</script>");
      expect(o.visualMap.text[0]).toContain("<img src=x onerror=alert(1)>"); // data, drawn as text
      expect(o.xAxis.data.every((t: string) => /^[0-9: -]+$/.test(t))).toBe(true);
      if (target === "html") {
        const h = hydrateOption(o) as any;
        expect(typeof h.tooltip).toBe("object");
        expect(h.tooltip.formatter).toBeUndefined();
      }
    }
    const svg = renderOptionSvg(
      buildOption(input("heatmap", [d], { target: "svg", ...HINT, encoding: enc })),
      size,
      0,
    );
    bad(svg);
    expect(svg).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expectGolden("render-echarts/svg/heatmap-hostile.svg", svg);
  });

  it("hostile le text, series names, color values and units render escaped in SVG", () => {
    const h = metric([{ labels: { x: HOSTILE[1] as string }, values: [1, 2, 3] }], HOSTILE[0]);
    const hostileLe = metric([
      { labels: { le: "1" }, values: [1] },
      { labels: { le: "<img src=x onerror=alert(1)>" }, values: [1] },
    ]);
    // a bad le is ignored (not numeric), so it can never reach an axis
    const o = buildOption(input("histogram", [hostileLe], { target: "svg", ...HINT })) as any;
    expect(o.xAxis.data).toEqual(["1"]);
    const box = renderOptionSvg(
      buildOption(
        input("boxplot", [h], { target: "svg", ...HINT, encoding: { y: { unit: HOSTILE[0] } } }),
      ),
      size,
      0,
    );
    bad(box);
    expect(box).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(box).toContain("&lt;/script&gt;");
    expectGolden("render-echarts/svg/boxplot-hostile.svg", box);
    const x = metric(HOSTILE.map((v) => ({ labels: { k: v }, values: [1, 2] })));
    const y = metric(HOSTILE.map((v) => ({ labels: { k: v }, values: [3, 4] })));
    const sc = renderOptionSvg(
      buildOption(
        input("scatter", [x, y], {
          target: "svg",
          intent: "correlation",
          encoding: { color: "k", x: { unit: HOSTILE[1] } },
        }),
      ),
      size,
      0,
    );
    bad(sc);
    expect(sc).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expectGolden("render-echarts/svg/scatter-hostile.svg", sc);
    const dual = renderOptionSvg(
      buildOption(
        input("line-dual-axis", [x, y], {
          target: "svg",
          intent: "correlation",
          encoding: { y: { unit: HOSTILE[0] }, y2: { unit: HOSTILE[1] } },
        }),
      ),
      size,
      0,
    );
    bad(dual);
    expectGolden("render-echarts/svg/dual-axis-hostile.svg", dual);
  });
});

// C2-Q04 (D-149): the bins x distinct-timestamps grid is budgeted before it is allocated.
describe("bucket grid budget", () => {
  it("a histogram/heatmap whose grid would exceed BUCKET_CELLS_MAX is E_OUTPUT_TOO_LARGE", () => {
    const times = Math.floor(BUCKET_CELLS_MAX / 20) + 1;
    const big = metricAt(
      Array.from({ length: 21 }, (_, b) => ({
        labels: { le: b === 20 ? "+Inf" : String(b + 1) },
        points: Array.from({ length: times }, (_, i) => [T0 + i * 1000, i] as [number, number]),
      })),
    );
    for (const chart of ["histogram", "heatmap"] as const) {
      let err: unknown;
      try {
        buildOption(input(chart, [big], HINT));
      } catch (e) {
        err = e;
      }
      expect(err, chart).toBeInstanceOf(MiravizError);
      expect((err as MiravizError).diagnostics[0]?.code, chart).toBe("E_OUTPUT_TOO_LARGE");
    }
  });
});
