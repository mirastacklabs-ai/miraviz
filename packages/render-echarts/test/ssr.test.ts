/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { hydrateOption } from "@miraviz/core";
import { buildOption, renderOptionSvg } from "../src/index.js";
import { rewriteSvgIds } from "../src/ssr.js";
import { expectGolden } from "../../../tests/support/golden.js";
import { HOSTILE, input, metric } from "./fixtures.js";

const size = { width: 600, height: 320 };
const A = metric(
  [
    { labels: { host: "a" }, values: [1, 2, null, 4] },
    { labels: { host: "b" }, values: [2, 2, 2, 2] },
  ],
  "bytes",
);

describe("renderOptionSvg", () => {
  it("renders valid-looking SVG for line, area, bar and stat", () => {
    for (const chart of ["line", "area", "bar", "stat"] as const) {
      const svg = renderOptionSvg(
        buildOption(
          input(chart, [A], { target: "svg", intent: chart === "bar" ? "log-volume" : "trend" }),
        ),
        size,
        0,
      );
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg.endsWith("</svg>")).toBe(true);
    }
  });

  it("renders the same bytes twice in one process, and ids are namespaced", () => {
    const o = buildOption(input("area", [A], { target: "svg" }));
    const a = renderOptionSvg(o, size, 3);
    const b = renderOptionSvg(o, size, 3);
    expect(b).toBe(a);
    const ids = [...a.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    for (const id of ids) expect(id).toMatch(/^p3-\d+$/);
    expect(a).not.toMatch(/zr\d+-/);
    expect(a).toContain("p3-cls-");
    expect(renderOptionSvg(o, size, 4)).not.toBe(a);
  });

  it("stat shows the last value with its unit", () => {
    const svg = renderOptionSvg(
      buildOption(input("stat", [A], { target: "svg", intent: "single-value" })),
      size,
      0,
    );
    expect(svg).toContain("4 B");
  });

  it("stat with only null values shows the null placeholder", () => {
    const d = metric([{ labels: {}, values: [null, null] }], "bytes");
    const svg = renderOptionSvg(buildOption(input("stat", [d], { target: "svg" })), size, 0);
    expect(svg).toContain("–");
    expectGolden("render-echarts/svg/stat-all-null.svg", svg);
  });

  it("isolated points are drawn on line and area", () => {
    const iso = metric([{ labels: {}, values: [1, null, 2, null, 3] }]);
    const conn = metric([{ labels: {}, values: [1, 1, 2, 2, 3] }]);
    for (const chart of ["line", "area"] as const) {
      const symbols = (d: typeof iso) =>
        (
          renderOptionSvg(buildOption(input(chart, [d], { target: "svg" })), size, 0).match(
            /ecmeta_series_index=/g,
          ) ?? []
        ).length;
      expect(symbols(conn)).toBe(0);
      expect(symbols(iso)).toBe(3);
    }
    expectGolden(
      "render-echarts/svg/line-isolated.svg",
      renderOptionSvg(buildOption(input("line", [iso], { target: "svg" })), size, 0),
    );
  });

  it("many stat tiles with long names fit and stay stable", () => {
    const many = metric(
      Array.from({ length: 24 }, (_, i) => ({
        labels: { svc: `service-with-a-very-long-name-number-${i}` },
        values: [i, i * 1000 + 0.5],
      })),
      "bytes",
    );
    const o = buildOption(input("stat", [many], { target: "svg", intent: "single-value" }));
    const svg = renderOptionSvg(o, size, 0);
    expect(renderOptionSvg(o, size, 0)).toBe(svg);
    expect(svg).toContain("\u2026");
    expectGolden("render-echarts/svg/stat-many.svg", svg);
  });

  it("hostile unit and hostile bar-chart labels are escaped", () => {
    const bad = (svg: string) => {
      expect(svg).not.toContain("<img");
      expect(svg).not.toContain("<script");
      for (const tag of svg.match(/<[^<>]*>/g) ?? []) expect(tag).not.toMatch(/onerror|alert\(/);
    };
    const u = metric([{ labels: {}, values: [1, 2, 3] }], HOSTILE[0]);
    const lineSvg = renderOptionSvg(buildOption(input("line", [u], { target: "svg" })), size, 0);
    bad(lineSvg);
    expect(lineSvg).toContain("&lt;img src=x onerror=alert(1)&gt;");
    const statSvg = renderOptionSvg(buildOption(input("stat", [u], { target: "svg" })), size, 0);
    bad(statSvg);
    const d = metric(HOSTILE.map((h) => ({ labels: { svc: h }, values: [1, 2] })));
    const barSvg = renderOptionSvg(
      buildOption(
        input("bar", [d], { target: "svg", intent: "log-volume", encoding: { color: "svc" } }),
      ),
      size,
      0,
    );
    bad(barSvg);
    expect(barSvg).toContain("&lt;/script&gt;");
    expect(barSvg).toContain("&amp;amp;");
    expectGolden("render-echarts/svg/line-hostile-unit.svg", lineSvg);
    expectGolden("render-echarts/svg/bar-hostile.svg", barSvg);
  });

  it("hostile labels appear literally, never as elements or attributes", () => {
    const d = metric(HOSTILE.map((h) => ({ labels: { x: h }, values: [1, 2] })));
    for (const chart of ["line", "stat"] as const) {
      const svg = renderOptionSvg(buildOption(input(chart, [d], { target: "svg" })), size, 0);
      expect(svg).not.toContain("<img");
      expect(svg).not.toContain("<script");
      for (const tag of svg.match(/<[^<>]*>/g) ?? []) expect(tag).not.toMatch(/onerror|alert\(/);
      // stat tiles truncate long names with an ellipsis, so only a prefix is guaranteed there
      expect(svg).toContain(
        chart === "stat" ? "&lt;img src=x" : "&lt;img src=x onerror=alert(1)&gt;",
      );
      expect(svg).toContain("&lt;/script&gt;");
      expect(svg).toContain("&amp;amp;");
      // every tag in the output is a known SVG element
      const tags = new Set([...svg.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1]));
      for (const t of tags)
        expect([
          "svg",
          "g",
          "path",
          "text",
          "rect",
          "circle",
          "defs",
          "clipPath",
          "linearGradient",
          "stop",
          "line",
          "polyline",
          "tspan",
          "title",
          "style",
          "image",
          "use",
          "mask",
          "pattern",
          "ellipse",
          "polygon",
        ]).toContain(t);
    }
  });

  it("tooltip formatter escapes series names and values", () => {
    const o = hydrateOption(buildOption(input("line", [A], { target: "html" }))) as any;
    const out = o.tooltip.formatter([
      { seriesName: HOSTILE[0], value: [0, 1], axisValue: 0, marker: "" },
      { seriesName: HOSTILE[1], value: [0, 1], axisValue: 0, marker: "" },
    ]);
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;img");
  });
});

describe("SVG goldens", () => {
  for (const chart of ["line", "area", "bar", "stat"] as const) {
    for (const theme of ["light", "dark"] as const) {
      it(`${chart} ${theme}`, () => {
        const intent = chart === "bar" ? "log-volume" : chart === "stat" ? "single-value" : "trend";
        const svg = renderOptionSvg(
          buildOption(input(chart, [A], { target: "svg", theme, intent })),
          size,
          0,
        );
        expectGolden(`render-echarts/svg/${chart}-${theme}.svg`, svg);
      });
    }
  }
});

describe("rewriteSvgIds", () => {
  it("renumbers class names inside <style> blocks, with or without CDATA and with > in selectors", () => {
    const svg =
      '<svg><style>.zr7-cls-3 > .zr7-cls-9:hover{opacity:.5}</style><g class="zr7-cls-9"/>' +
      '<path class="zr7-cls-3"/><style><![CDATA[.zr8-cls-1{x:y}]]></style><text>.zr7-cls-3</text></svg>';
    expect(rewriteSvgIds(svg, 1)).toBe(
      '<svg><style>.p1-cls-0 > .p1-cls-1:hover{opacity:.5}</style><g class="p1-cls-1"/>' +
        '<path class="p1-cls-0"/><style><![CDATA[.p1-cls-2{x:y}]]></style><text>.zr7-cls-3</text></svg>',
    );
  });

  it("rewrites ids and every reference form", () => {
    const svg =
      '<svg><defs><clipPath id="zr0-c0"><rect/></clipPath><linearGradient id="zr0-g1"/></defs>' +
      '<g clip-path="url(#zr0-c0)"><path fill="url(#zr0-g1)"/><use href="#zr0-c0"/><use xlink:href="#zr0-g1"/></g>' +
      '<path class="zr5-cls-30"/><path class="zr6-cls-7"/><style><![CDATA[.zr5-cls-30:hover{}.zr6-cls-7:hover{}]]></style>' +
      "<text>url(#zr0-c0) id=&quot;zr0-c0&quot;</text></svg>";
    expect(rewriteSvgIds(svg, 2)).toBe(
      '<svg><defs><clipPath id="p2-0"><rect/></clipPath><linearGradient id="p2-1"/></defs>' +
        '<g clip-path="url(#p2-0)"><path fill="url(#p2-1)"/><use href="#p2-0"/><use xlink:href="#p2-1"/></g>' +
        '<path class="p2-cls-0"/><path class="p2-cls-1"/><style><![CDATA[.p2-cls-0:hover{}.p2-cls-1:hover{}]]></style>' +
        "<text>url(#zr0-c0) id=&quot;zr0-c0&quot;</text></svg>",
    );
  });
});
