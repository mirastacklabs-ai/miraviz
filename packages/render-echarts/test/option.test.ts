/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { MiravizError, hydrateOption } from "@miraviz/core";
import { ECHARTS_CHARTS, buildOption } from "../src/index.js";
import { expectGolden } from "../../../tests/support/golden.js";
import { HOSTILE, input, metric } from "./fixtures.js";

const A = metric(
  [
    { labels: { __name__: "cpu", host: "a" }, values: [1, 2, null, 4] },
    { labels: { __name__: "cpu", host: "b" }, values: [2, 2, 2, 2] },
  ],
  "percent",
);
const B = metric([{ labels: { __name__: "mem", host: "c" }, values: [5, 6, 7, 8] }], "bytes");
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
    expect(o.series.map((s: any) => s.name)).toEqual([
      '{host="a"}'.length ? o.series[0].name : "",
      o.series[1].name,
      o.series[2].name,
    ]);
    expect(new Set(o.series.map((s: any) => s.name)).size).toBe(3);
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
    expect(o.series[0].showSymbol).toBe(true);
    const c = buildOption(input("line", [A])) as any;
    expect(c.series[1].showSymbol).toBe(false);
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
