/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { MiravizError, hydrateOption } from "@miraviz/core";
import { buildOption, renderOptionSvg } from "../src/index.js";
import { ALIGN_MAX_CELLS, alignTimes } from "../src/option/cartesian.js";
import { expectGolden } from "../../../tests/support/golden.js";
import { HOSTILE, STEP, T0, input, metric, metricAt } from "./fixtures.js";

const size = { width: 600, height: 320 };

describe("bar-horizontal", () => {
  const opts = { intent: "ranking" as const };
  it("sorts by last non-null value descending, ties by name, nulls last; largest on top", () => {
    const d = metric([
      { labels: { svc: "b" }, values: [1, 5, null] },
      { labels: { svc: "a" }, values: [9, 5] },
      { labels: { svc: "c" }, values: [null, null] },
      { labels: { svc: "d" }, values: [1, 7] },
    ]);
    const o = buildOption(input("bar-horizontal", [d], opts)) as any;
    expect(o.yAxis).toMatchObject({ type: "category", inverse: true, data: ["d", "a", "b", "c"] });
    expect(o.series).toHaveLength(1);
    expect(o.series[0]).toMatchObject({ id: "s0", type: "bar", data: [7, 5, 5, null] });
    expect(o.xAxis.type).toBe("value");
    expect(o.animation).toBe(false);
  });
  it("merges all entries, unit and log scale, html tooltip only", () => {
    const a = metric([{ labels: { s: "x" }, values: [2] }], "bytes");
    const b = metric([{ labels: { s: "y" }, values: [3] }], "bytes");
    const o = buildOption(
      input("bar-horizontal", [a, b], { ...opts, encoding: { y: { scale: "log" } } }),
    ) as any;
    expect(o.yAxis.data).toEqual(["y", "x"]);
    expect(o.xAxis.type).toBe("log");
    expect(o.xAxis.axisLabel.formatter).toBe("$mv:value:bytes");
    expect(o.tooltip).toMatchObject({ trigger: "axis", formatter: "$mv:tooltip:bytes" });
    const svg = buildOption(input("bar-horizontal", [a], { ...opts, target: "svg" })) as any;
    expect(svg.tooltip).toBeUndefined();
  });
  it("tied series give the same output in any input order (Q08)", () => {
    const ser = ["a", "b", "c", "d"].map((svc) => ({ labels: { svc }, values: [5] }));
    const base = JSON.stringify(buildOption(input("bar-horizontal", [metric(ser)], opts)));
    const perms = [
      [3, 2, 1, 0],
      [1, 3, 0, 2],
      [2, 0, 3, 1],
    ];
    for (const p of perms) {
      const d = metric(p.map((i) => ser[i] as (typeof ser)[number]));
      expect(JSON.stringify(buildOption(input("bar-horizontal", [d], opts)))).toBe(base);
    }
    expect((JSON.parse(base) as any).yAxis.data).toEqual(["a", "b", "c", "d"]);
  });
  it("empty data gives an empty chart", () => {
    const o = buildOption(input("bar-horizontal", [metric([])], opts)) as any;
    expect(o.yAxis.data).toEqual([]);
    expect(o.series[0].data).toEqual([]);
  });
});

describe("bar-grouped", () => {
  const opts = { intent: "comparison" as const };
  it("union of names in first-appearance order, one series per entry, null where missing", () => {
    const a = metric([
      { labels: { s: "x" }, values: [1, 2] },
      { labels: { s: "y" }, values: [3, null] },
    ]);
    const b = metric([
      { labels: { s: "z" }, values: [7] },
      { labels: { s: "x" }, values: [null, null] },
    ]);
    const o = buildOption(input("bar-grouped", [a, b], opts)) as any;
    expect(o.xAxis.data).toEqual(["x", "y", "z"]);
    expect(o.series.map((s: any) => [s.id, s.name, s.type])).toEqual([
      ["s0", "d0", "bar"],
      ["s1", "d1", "bar"],
    ]);
    expect(o.series[0].data).toEqual([2, 3, null]);
    expect(o.series[1].data).toEqual([null, null, 7]);
    expect(o.legend.data).toEqual(["d0", "d1"]);
    expect(o.series[0].itemStyle.color).not.toBe(o.series[1].itemStyle.color);
  });
  it("names are joint across entries: a 1-series and a multi-series entry share one category (Q01)", () => {
    const a = metric([
      { labels: { svc: "api" }, values: [1] },
      { labels: { svc: "db" }, values: [2] },
    ]);
    const b = metric([{ labels: { svc: "api" }, values: [5] }]);
    const o = buildOption(input("bar-grouped", [a, b], opts)) as any;
    expect(o.xAxis.data).toEqual(["api", "db"]);
    expect(o.series[0].data).toEqual([1, 2]);
    expect(o.series[1].data).toEqual([5, null]);
  });
  it("axis tooltip shows the escaped category in its header (Q04)", () => {
    const a = metric([{ labels: { svc: "<b>x</b>" }, values: [3] }]);
    const o = buildOption(input("bar-grouped", [a], opts)) as any;
    const h = hydrateOption(o) as any;
    const out = h.tooltip.formatter([
      { marker: "", seriesName: "d0", axisValue: "<b>x</b>", value: 3 },
    ]);
    expect(out.startsWith("&lt;b&gt;x&lt;/b&gt;<br/>")).toBe(true);
  });
  it("a single entry has no legend; a repeated name keeps the first series", () => {
    const a = metric([
      { labels: { s: "x" }, values: [1] },
      { labels: { s: "x" }, values: [9] },
    ]);
    const o = buildOption(input("bar-grouped", [a], opts)) as any;
    expect(o.legend).toBeUndefined();
    expect(o.series[0].data).toEqual([1]);
  });
});

describe("area-stacked / bar-stacked", () => {
  const A = metricAt([
    {
      labels: { s: "a" },
      points: [
        [T0, 1],
        [T0 + STEP, 2],
      ],
    },
    {
      labels: { s: "b" },
      points: [
        [T0 + STEP, 5],
        [T0 + 2 * STEP, 6],
      ],
    },
  ]);
  it("area-stacked: one stacked line series per series on the union of timestamps", () => {
    const o = buildOption(input("area-stacked", [A], { intent: "composition" })) as any;
    expect(o.xAxis.type).toBe("time");
    expect(o.series.map((s: any) => [s.name, s.type, s.stack])).toEqual([
      ["a", "line", "total"],
      ["b", "line", "total"],
    ]);
    expect(o.series[0].areaStyle.opacity).toBe(0.6);
    expect(o.series[0].data.map((p: any) => (Array.isArray(p) ? p : p.value))).toEqual([
      [T0, 1],
      [T0 + STEP, 2],
      [T0 + 2 * STEP, null],
    ]);
    expect(o.series[1].data[0]).toEqual([T0, null]);
    expect(o.legend.data).toEqual(["a", "b"]);
  });
  it("bar-stacked: stacked bars aligned by time, series per series (not per level)", () => {
    const o = buildOption(input("bar-stacked", [A], { intent: "composition" })) as any;
    expect(o.series.map((s: any) => [s.name, s.type, s.stack])).toEqual([
      ["a", "bar", "total"],
      ["b", "bar", "total"],
    ]);
    expect(o.series[0].data).toEqual([
      [T0, 1],
      [T0 + STEP, 2],
      [T0 + 2 * STEP, null],
    ]);
    expect(o.series[1].data).toEqual([
      [T0, null],
      [T0 + STEP, 5],
      [T0 + 2 * STEP, 6],
    ]);
  });
});

describe("alignTimes bound (D-128)", () => {
  it("fails with E_INTERNAL before allocating when series x timestamps exceed the cap", () => {
    // 1 000 series x 1 000 distinct timestamps each = 1e9 cells; must throw without building anything.
    const planned = Array.from({ length: 1000 }, (_, k) => ({
      points: Array.from({ length: 1000 }, (_, j): [number, number | null] => [k * 1000 + j, 1]),
    }));
    expect(() => alignTimes(planned)).toThrow(MiravizError);
    try {
      alignTimes(planned);
    } catch (e) {
      expect((e as MiravizError).diagnostics[0]?.code).toBe("E_INTERNAL");
    }
  });
  it("accepts the legitimate maximum", () => {
    expect(ALIGN_MAX_CELLS).toBe(20 * 20 * 2000);
    const planned = [{ points: [[1, 1]] as Array<[number, number | null]> }];
    expect(alignTimes(planned)[0]?.points).toEqual([[1, 1]]);
  });
});

describe("gauge", () => {
  const g = (unit: string | undefined, values: Array<number | null>) =>
    (
      buildOption(
        input("gauge", [metric([{ labels: {}, values }], unit)], { intent: "single-value" }),
      ) as any
    ).series[0];
  it("percent [0,100], ratio [0,1], else [0, niceCeil(max)]", () => {
    expect(g("percent", [10, 40])).toMatchObject({ min: 0, max: 100 });
    expect(g("ratio", [0.2, 0.4])).toMatchObject({ min: 0, max: 1 });
    expect(g("bytes", [3, 70, 40])).toMatchObject({ min: 0, max: 100 });
    expect(g(undefined, [1.2, 0.5])).toMatchObject({ max: 2 });
    expect(g(undefined, [2.1])).toMatchObject({ max: 2.5 });
    expect(g(undefined, [-3, null])).toMatchObject({ max: 1 });
    expect(g(undefined, [null])).toMatchObject({ max: 1 });
  });
  it("shows the last non-null value, one gauge per series, with the unit formatter", () => {
    const d = metric(
      [
        { labels: { s: "a" }, values: [1, 7, null] },
        { labels: { s: "b" }, values: [null, null] },
      ],
      "percent",
    );
    const o = buildOption(input("gauge", [d], { intent: "single-value" })) as any;
    expect(o.series).toHaveLength(2);
    expect(o.series.map((s: any) => [s.id, s.type, s.data[0].name, s.data[0].value])).toEqual([
      ["s0", "gauge", "a", 7],
      ["s1", "gauge", "b", null],
    ]);
    expect(o.series[0].detail.formatter).toBe("$mv:value:percent");
    expect(o.series[0].pointer.show).toBe(false);
  });
  it("encoding.y.unit overrides the dataset unit for the range", () => {
    const d = metric([{ labels: {}, values: [3] }], "bytes");
    const o = buildOption(
      input("gauge", [d], { intent: "single-value", encoding: { y: { unit: "ratio" } } }),
    ) as any;
    expect(o.series[0].max).toBe(1);
  });
});

describe("M7c goldens and determinism", () => {
  const RANK = metric(
    [
      { labels: { svc: "api" }, values: [3, 4] },
      { labels: { svc: "db" }, values: [9, 8] },
      { labels: { svc: "cache" }, values: [4, 4] },
      { labels: { svc: "auth" }, values: [4, null] },
    ],
    "seconds",
  );
  const OTHER = metric([{ labels: { svc: "api" }, values: [2] }], "seconds");
  const COMP = metric(
    [
      { labels: { s: "a" }, values: [1, 2, 3, 4] },
      { labels: { s: "b" }, values: [4, 3, null, 1] },
      { labels: { s: "c" }, values: [2, 2, 2, 2] },
    ],
    "bytes",
  );
  const PCT = metric(
    [
      { labels: { host: "a" }, values: [10, 40, 85] },
      { labels: { host: "b" }, values: [50, 20, 20] },
      { labels: { host: "c" }, values: [null, null] },
    ],
    "percent",
  );
  const cases: Array<
    [string, (t: "html" | "svg", th: "light" | "dark") => ReturnType<typeof input>]
  > = [
    [
      "bar-horizontal",
      (target, theme) => input("bar-horizontal", [RANK], { target, theme, intent: "ranking" }),
    ],
    [
      "bar-grouped",
      (target, theme) =>
        input("bar-grouped", [RANK, OTHER], { target, theme, intent: "comparison" }),
    ],
    [
      "area-stacked",
      (target, theme) => input("area-stacked", [COMP], { target, theme, intent: "composition" }),
    ],
    [
      "bar-stacked",
      (target, theme) => input("bar-stacked", [COMP], { target, theme, intent: "composition" }),
    ],
    ["gauge", (target, theme) => input("gauge", [PCT], { target, theme, intent: "single-value" })],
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

  it("hostile labels are escaped in every new chart's SVG (golden)", () => {
    const d = metric(HOSTILE.map((h) => ({ labels: { x: h }, values: [1, 2] })));
    const intents = {
      "bar-horizontal": "ranking",
      "bar-grouped": "comparison",
      "area-stacked": "composition",
      "bar-stacked": "composition",
      gauge: "single-value",
    } as const;
    for (const [chart, intent] of Object.entries(intents) as Array<
      [keyof typeof intents, (typeof intents)[keyof typeof intents]]
    >) {
      const svg = renderOptionSvg(
        buildOption(input(chart, [d], { target: "svg", intent })),
        size,
        0,
      );
      expect(svg, chart).not.toContain("<img");
      expect(svg, chart).not.toContain("<script");
      for (const tag of svg.match(/<[^<>]*>/g) ?? []) {
        expect(tag, chart).not.toMatch(/onerror|alert\(/);
      }
      expectGolden(`render-echarts/svg/${chart}-hostile.svg`, svg);
    }
  });

  it("hydration guard: names equal to placeholders stay literal strings (Q09)", () => {
    const evil = ["$mv:time", "$mv:value:s"];
    const d = metric(evil.map((h) => ({ labels: { x: h }, values: [1, 2] })));
    const intents = {
      "bar-horizontal": "ranking",
      "bar-grouped": "comparison",
      "area-stacked": "composition",
      "bar-stacked": "composition",
      gauge: "single-value",
    } as const;
    for (const [chart, intent] of Object.entries(intents) as Array<
      [keyof typeof intents, (typeof intents)[keyof typeof intents]]
    >) {
      const h = hydrateOption(buildOption(input(chart, [d], { target: "html", intent }))) as any;
      const names = [
        ...(h.series as any[]).map((s) => s.name),
        ...(h.series as any[]).flatMap((s) => (s.data ?? []).map((x: any) => x?.name)),
        ...((h.yAxis?.data as unknown[]) ?? []),
        ...((h.xAxis?.data as unknown[]) ?? []),
        ...((h.legend?.data as unknown[]) ?? []),
      ].filter((x) => typeof x !== "undefined");
      for (const n of names) expect(typeof n, chart).not.toBe("function");
      for (const e of evil)
        expect(
          names.some((n) => n === e),
          chart,
        ).toBe(true);
    }
  });

  it("html formatters are only $mv: placeholders", () => {
    for (const [, mk] of cases) {
      const s = JSON.stringify(buildOption(mk("html", "light")));
      for (const m of s.matchAll(/"formatter":"([^"]*)"/g)) {
        expect(m[1]).toMatch(/^\$mv:(value|time|tooltip)(:[^:]*)?$/);
      }
    }
  });
});
