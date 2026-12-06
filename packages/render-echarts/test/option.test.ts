/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { MiravizError, hydrateOption } from "@miraviz/core";
import { ECHARTS_CHARTS, buildOption } from "../src/index.js";
import { expectGolden } from "../../../tests/support/golden.js";
import { HOSTILE, STEP, T0, input, metric, metricAt } from "./fixtures.js";

const A = metric(
  [
    { labels: { __name__: "cpu", host: "a" }, values: [1, 2, null, 4] },
    { labels: { __name__: "cpu", host: "b" }, values: [2, 2, 2, 2] },
  ],
  "percent",
);
const B = metric([{ labels: { __name__: "mem", host: "c" }, values: [5, 6, 7, 8] }], "percent");
const LOGS = metric([
  { labels: { level: "ERROR" }, values: [1, 2, 3] },
  { labels: { level: "info" }, values: [5, 5, null] },
  { labels: { level: "warning" }, values: [0, 1, 1] },
  { labels: { level: "info" }, values: [1, 1, 1] },
  { labels: {}, values: [1, 0, 0] },
]);

describe("ECHARTS_CHARTS", () => {
  it("lists every chart except table, waterfall, flamegraph", () => {
    expect([...ECHARTS_CHARTS].sort()).toEqual(
      [
        "line",
        "area",
        "area-stacked",
        "bar",
        "bar-horizontal",
        "bar-grouped",
        "bar-stacked",
        "line-dual-axis",
        "scatter",
        "histogram",
        "heatmap",
        "boxplot",
        "stat",
        "gauge",
      ].sort(),
    );
  });
});

describe("buildOption goldens", () => {
  const cases: Array<[string, () => ReturnType<typeof input>]> = [];
  for (const target of ["html", "svg"] as const) {
    for (const theme of ["light", "dark"] as const) {
      cases.push([`line ${target} ${theme}`, () => input("line", [A], { target, theme })]);
      cases.push([`area ${target} ${theme}`, () => input("area", [A], { target, theme })]);
      cases.push([
        `bar ${target} ${theme}`,
        () => input("bar", [LOGS], { target, theme, intent: "log-volume" }),
      ]);
      cases.push([
        `stat ${target} ${theme}`,
        () => input("stat", [A], { target, theme, intent: "single-value" }),
      ]);
      cases.push([
        `line multi ${target} ${theme}`,
        () => input("line", [A, B], { target, theme, intent: "comparison" }),
      ]);
    }
  }
  for (const [name, mk] of cases) {
    it(name, () => {
      const json = JSON.stringify(buildOption(mk()), null, 1) + "\n";
      expectGolden(`render-echarts/option/${name.replace(/ /g, "-")}.json`, json);
    });
  }
});

describe("buildOption rules", () => {
  it("is deterministic, plain JSON and animation-free", () => {
    const a = JSON.stringify(buildOption(input("line", [A])));
    expect(JSON.stringify(buildOption(input("line", [A])))).toBe(a);
    expect(JSON.parse(a)).toEqual(buildOption(input("line", [A])));
    expect(JSON.parse(a).animation).toBe(false);
    expect(buildOption(input("stat", [A])).animation).toBe(false);
  });

  it("names series per §3.6, ids s<i>, palette by index across inputs", () => {
    const inp = input("line", [A, B], { intent: "comparison" });
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.id)).toEqual(["s0", "s1", "s2"]);
    expect(o.series.map((s: any) => s.name)).toEqual(['{host="a"}', '{host="b"}', '{host="c"}']);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual(inp.theme.palette.slice(0, 3));
    expect(o.series[0].data[2]).toEqual([expect.any(Number), null]);
  });

  it("uses encoding.color for names and level colours when the label is level", () => {
    const d = metric([
      { labels: { level: "error", app: "x" }, values: [1] },
      { labels: { level: "info", app: "x" }, values: [1] },
    ]);
    const inp = input("line", [d]);
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["error", "info"]);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual([
      inp.theme.levels.error,
      inp.theme.levels.info,
    ]);
    const o2 = buildOption(input("line", [d], { encoding: { color: "app" } })) as any;
    expect(o2.series.map((s: any) => s.name)).toEqual(["x", "x"]);
  });

  it("html target: time axis, dataZoom, toolbox, axis tooltip; svg target: none of them", () => {
    const h = buildOption(input("line", [A], { target: "html" })) as any;
    expect(h.xAxis.type).toBe("time");
    expect(h.useUTC).toBe(true);
    expect(h.dataZoom).toEqual([{ type: "inside", xAxisIndex: 0, filterMode: "none" }]);
    expect(h.toolbox.feature.dataZoom).toBeDefined();
    expect(h.tooltip.trigger).toBe("axis");
    expect(h.tooltip.formatter).toBe("$mv:tooltip:percent");
    expect(h.yAxis.axisLabel.formatter).toBe("$mv:value:percent");
    const s = buildOption(input("line", [A], { target: "svg" })) as any;
    expect(s.xAxis.type).toBe("time");
    for (const k of ["dataZoom", "toolbox", "tooltip"]) expect(s).not.toHaveProperty(k);
  });

  it("encoding.y.unit overrides the dataset unit; log scale", () => {
    const o = buildOption(
      input("line", [A], { encoding: { y: { unit: "seconds", scale: "log" } } }),
    ) as any;
    expect(o.yAxis.type).toBe("log");
    expect(o.yAxis.axisLabel.formatter).toBe("$mv:value:seconds");
  });

  it("area has areaStyle; single point shows a symbol; constant series is kept", () => {
    const one = metric([{ labels: {}, values: [3] }]);
    const o = buildOption(input("area", [one])) as any;
    expect(o.series[0].areaStyle).toBeDefined();
    expect(o.series[0].data[0]).toEqual({ value: [T0, 3], symbol: "emptyCircle", symbolSize: 6 });
    const c = buildOption(input("line", [A])) as any;
    expect(c.series[1].symbol).toBe("none");
    expect(c.series[1].data.map((p: any) => p[1])).toEqual([2, 2, 2, 2]);
  });

  it("bar (log-volume): one stacked series per normalized level, in level order, level colours", () => {
    const inp = input("bar", [LOGS], { intent: "log-volume" });
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["error", "warn", "info", "unknown"]);
    expect(new Set(o.series.map((s: any) => s.stack))).toEqual(new Set(["total"]));
    expect(o.series[2].data.map((p: any) => p[1])).toEqual([6, 6, 1]);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual(
      ["error", "warn", "info", "unknown"].map((l) => (inp.theme.levels as any)[l]),
    );
  });

  it("D-30: a missing non-level colour label is grouped and named (none)", () => {
    const d = metric([
      { labels: { svc: "b" }, values: [1, 1] },
      { labels: {}, values: [2, 2] },
      { labels: { other: "z" }, values: [3, 3] },
    ]);
    const o = buildOption(
      input("bar", [d], { intent: "log-volume", encoding: { color: "svc" } }),
    ) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["(none)", "b"]);
    expect(o.series[0].data.map((p: any) => p[1])).toEqual([5, 5]);
  });

  it("stacked bars are aligned by timestamp when series have different timestamp sets", () => {
    const d = metricAt([
      {
        labels: { level: "error" },
        points: [
          [T0, 1],
          [T0 + 2 * STEP, 3],
        ],
      },
      {
        labels: { level: "info" },
        points: [
          [T0 + STEP, 5],
          [T0 + 2 * STEP, 7],
        ],
      },
    ]);
    const o = buildOption(input("bar", [d], { intent: "log-volume" })) as any;
    const xs = (i: number) => o.series[i].data.map((p: any) => p[0]);
    expect(xs(0)).toEqual([T0, T0 + STEP, T0 + 2 * STEP]);
    expect(xs(1)).toEqual(xs(0));
    expect(o.series[0].data.map((p: any) => p[1])).toEqual([1, null, 3]);
    expect(o.series[1].data.map((p: any) => p[1])).toEqual([null, 5, 7]);
  });

  it("isolated points (null or edge on both sides) get a symbol; connected points do not", () => {
    const d = metric([{ labels: {}, values: [1, null, 2, 3, null, 4, null, 5, 6] }]);
    const o = buildOption(input("line", [d])) as any;
    const data = o.series[0].data;
    const shown = data
      .map((p: any, i: number) => (Array.isArray(p) ? null : i))
      .filter((i: any) => i !== null);
    expect(shown).toEqual([0, 5]);
    expect(data[0]).toEqual({ value: [T0, 1], symbol: "emptyCircle", symbolSize: 6 });
    expect(data[5].value[1]).toBe(4);
    expect(data[2]).toEqual([T0 + 2 * STEP, 2]);
    expect(o.series[0].symbol).toBe("none");
    const a = buildOption(input("area", [d])) as any;
    expect(a.series[0].data[5].symbolSize).toBe(6);
  });

  it("x-axis label precision follows the data span (<5 min s, <2 days min, else day)", () => {
    const at = (spanMs: number) =>
      (
        buildOption(
          input("line", [
            metricAt([
              {
                labels: {},
                points: [
                  [T0, 1],
                  [T0 + spanMs, 2],
                ],
              },
            ]),
          ]),
        ) as any
      ).xAxis.axisLabel.formatter;
    expect(at(4 * 60_000)).toBe("$mv:time:s");
    expect(at(5 * 60_000)).toBe("$mv:time:min");
    expect(at(47 * 3600_000)).toBe("$mv:time:min");
    expect(at(48 * 3600_000)).toBe("$mv:time:day");
  });

  it("bar with another colour label uses the palette", () => {
    const d = metric([
      { labels: { svc: "b" }, values: [1] },
      { labels: { svc: "a" }, values: [2] },
    ]);
    const inp = input("bar", [d], { intent: "log-volume", encoding: { color: "svc" } });
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["a", "b"]);
    expect(o.series.map((s: any) => s.itemStyle.color)).toEqual(inp.theme.palette.slice(0, 2));
  });

  it("stat: last non-null value per series with the unit formatter", () => {
    const o = buildOption(input("stat", [A], { intent: "single-value" })) as any;
    expect(o.series).toHaveLength(2);
    expect(o.series[0].data).toEqual([{ name: o.series[0].name, value: 4 }]);
    expect(o.series[1].data[0].value).toBe(2);
    expect(o.series[0].detail.formatter).toBe("$mv:value:percent");
    const allNull = metric([{ labels: {}, values: [null, null] }], "bytes");
    expect((buildOption(input("stat", [allNull])) as any).series[0].data[0].value).toBeNull();
    const trailing = metric([{ labels: {}, values: [7, null, null] }]);
    expect((buildOption(input("stat", [trailing])) as any).series[0].data[0].value).toBe(7);
  });

  it("stat fits many series and long names deterministically (font scaling, ellipsis)", () => {
    const many = metric(
      Array.from({ length: 24 }, (_, i) => ({
        labels: { svc: `service-with-a-very-long-name-number-${i}` },
        values: [i, i + 1],
      })),
    );
    const o = buildOption(input("stat", [many], { intent: "single-value" })) as any;
    expect(JSON.stringify(buildOption(input("stat", [many])))).toBe(JSON.stringify(o));
    expect(o.series).toHaveLength(24);
    const centers = new Set(o.series.map((s: any) => s.center.join(",")));
    expect(centers.size).toBe(24);
    const few = buildOption(input("stat", [A], { intent: "single-value" })) as any;
    expect(o.series[0].detail.fontSize).toBeLessThan(few.series[0].detail.fontSize);
    expect(o.series[0].detail.fontSize).toBeGreaterThanOrEqual(10);
    // series name stays full (legend, tooltip, §3.6); the displayed title is truncated with an ellipsis
    expect(o.series[0].name).toBe("service-with-a-very-long-name-number-0");
    const shown = o.series[0].data[0].name as string;
    expect(shown).toContain("\u2026");
    expect(shown.startsWith("serv")).toBe(true);
    expect(shown.endsWith("-0")).toBe(true);
    const shown1 = o.series[1].data[0].name as string;
    expect(shown1).not.toBe(shown);
    expect(shown.length).toBeLessThan(o.series[0].name.length);
    expect(few.series[0].data[0].name).toBe(few.series[0].name);
  });

  it("every placeholder string is accepted by hydrateOption (no other functions)", () => {
    const h = hydrateOption(buildOption(input("line", [A])));
    expect(typeof (h as any).tooltip.formatter).toBe("function");
    expect(typeof (h as any).xAxis.axisLabel.formatter).toBe("function");
  });

  it("unimplemented charts throw E_INTERNAL", () => {
    for (const c of [
      "heatmap",
      "histogram",
      "boxplot",
      "line-dual-axis",
      "scatter",
      "area-stacked",
      "bar-stacked",
      "bar-grouped",
      "bar-horizontal",
      "gauge",
    ] as const) {
      try {
        buildOption(input(c, [A]));
        throw new Error("no throw");
      } catch (e) {
        expect(e).toBeInstanceOf(MiravizError);
        expect((e as MiravizError).diagnostics[0]?.code).toBe("E_INTERNAL");
      }
    }
  });

  it("keeps hostile names verbatim as data (escaped at render and in tooltips)", () => {
    const d = metric(HOSTILE.map((h) => ({ labels: { x: h }, values: [1, 2] })));
    const o = buildOption(input("line", [d])) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(HOSTILE);
    expect(o.legend.data).toEqual(HOSTILE);
  });
});
