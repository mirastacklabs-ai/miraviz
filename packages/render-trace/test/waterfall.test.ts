import { describe, expect, it } from "vitest";
import { serializeSvg, type TraceData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { expectGolden } from "../../../tests/support/golden.js";
import {
  buildWaterfall,
  renderWaterfallSvg,
  waterfallSvgHeight,
  SVG_MAX_ROWS,
} from "../src/index.js";
import { HOSTILE, bigTrace, smallTrace, span, trace } from "./helpers.js";

const light = getTheme("light");
const dark = getTheme("dark");
const svg = (d: TraceData, theme = light, width = 800): string =>
  serializeSvg({
    tag: "svg",
    attrs: { width, height: waterfallSvgHeight(buildWaterfall(d), theme) },
    children: [renderWaterfallSvg(buildWaterfall(d), theme, width)],
  });

describe("buildWaterfall (§5.7, §6)", () => {
  it("keeps the derived OTLP attrs (span.kind, otel.scope.*) outside the 32-attr cap, listed last", () => {
    const attrs: Record<string, string> = { "span.kind": "server", "otel.scope.name": "lib" };
    for (let i = 0; i < 40; i++) attrs[`k${String(i).padStart(2, "0")}`] = "v";
    const w = buildWaterfall(trace([span({ id: "01", startUs: 0, durUs: 100, attrs })]));
    const keys = w.spans[0]!.attrs.map(([k]) => k);
    expect(keys).toHaveLength(34);
    expect(keys.slice(0, 32)).toEqual(
      Array.from({ length: 32 }, (_, i) => `k${String(i).padStart(2, "0")}`),
    );
    expect(keys.slice(32)).toEqual(["otel.scope.name", "span.kind"]);
  });

  it("orders spans in DFS pre-order, children by start then spanId", () => {
    const w = buildWaterfall(smallTrace());
    expect(w.spans.map((s) => s.id)).toEqual(["01", "02", "03", "04", "05"]);
    expect(w.spans.map((s) => s.depth)).toEqual([0, 1, 2, 2, 1]);
    expect(w.spans.map((s) => s.parent)).toEqual([-1, 0, 1, 1, 0]);
    expect(w.services).toEqual(["api", "cache", "db", "web"]);
    expect(w.spans.map((s) => w.services[s.service])).toEqual(["web", "api", "db", "cache", "web"]);
    expect(w.traceId).toBe("aaaa");
    expect(w.start).toBe("2023-11-14T22:13:20.000Z");
    expect(w.durationUs).toBe(12000);
    expect(w.traceCount).toBe(1);
    expect(w.spans[2]).toMatchObject({ startUs: 1000, durationUs: 3000, status: "unset" });
    expect(w.spans[2]!.attrs).toEqual([
      ["db.system", "postgres"],
      ["rows", "12"],
    ]);
  });

  it("marks the critical path: latest-ending child at each step, ties by smallest spanId", () => {
    const w = buildWaterfall(smallTrace());
    // root -> 05 (ends 11.8ms, after 02 at 9.5ms)
    expect(w.spans.filter((s) => s.critical).map((s) => s.id)).toEqual(["01", "05"]);
    const tie = buildWaterfall(
      trace([
        span({ id: "10", startUs: 0, durUs: 100 }),
        span({ id: "12", parent: "10", startUs: 0, durUs: 100 }),
        span({ id: "11", parent: "10", startUs: 0, durUs: 100 }),
      ]),
    );
    expect(tie.spans.filter((s) => s.critical).map((s) => s.id)).toEqual(["10", "11"]);
  });

  it("picks the longest trace (ties: smallest traceId) and reports traceCount", () => {
    const d = trace([
      span({ id: "01", trace: "bb", startUs: 0, durUs: 500 }),
      span({ id: "02", trace: "aa", startUs: 0, durUs: 500 }),
      span({ id: "03", trace: "cc", startUs: 0, durUs: 100 }),
    ]);
    const w = buildWaterfall(d);
    expect(w.traceId).toBe("aa");
    expect(w.traceCount).toBe(3);
    const longer = trace([...d.spans, span({ id: "04", trace: "cc", startUs: 0, durUs: 900 })]);
    expect(buildWaterfall(longer).traceId).toBe("cc");
  });

  it("handles orphan spans (parent not in trace) as extra roots, primary root first", () => {
    const w = buildWaterfall(
      trace([
        span({ id: "01", startUs: 0, durUs: 1000 }),
        span({ id: "02", parent: "01", startUs: 100, durUs: 100 }),
        span({ id: "09", parent: "missing", startUs: 50, durUs: 100 }),
        span({ id: "08", parent: "missing", startUs: 50, durUs: 100 }),
      ]),
    );
    expect(w.spans.map((s) => [s.id, s.depth, s.parent])).toEqual([
      ["01", 0, -1],
      ["02", 1, 0],
      ["08", 0, -1],
      ["09", 0, -1],
    ]);
    expect(w.spans.filter((s) => s.critical).map((s) => s.id)).toEqual(["01", "02"]);
  });

  it("keeps spans in a parent cycle and ignores duplicate span ids", () => {
    const w = buildWaterfall(
      trace([
        span({ id: "01", startUs: 0, durUs: 10 }),
        span({ id: "01", name: "dup", startUs: 5, durUs: 10 }),
        span({ id: "0a", parent: "0b", startUs: 1, durUs: 10 }),
        span({ id: "0b", parent: "0a", startUs: 2, durUs: 10 }),
        span({ id: "0c", parent: "0c", startUs: 3, durUs: 10 }),
      ]),
    );
    expect(w.spans.map((s) => s.id).sort()).toEqual(["01", "0a", "0b", "0c"]);
    expect(w.spans.find((s) => s.id === "01")!.name).toBe("op-01");
  });

  it("clamps clock-skewed spans to zero duration (D-25) and never produces negative offsets", () => {
    const skew = span({ id: "02", parent: "01", startUs: 200, durUs: 0 });
    skew.endNs = skew.startNs - 5000n; // end before start
    const w = buildWaterfall(trace([span({ id: "01", startUs: 0, durUs: 1000 }), skew]));
    expect(w.spans[1]).toMatchObject({ id: "02", startUs: 200, durationUs: 0 });
    expect(w.durationUs).toBe(1000);
    for (const s of w.spans) {
      expect(s.startUs).toBeGreaterThanOrEqual(0);
      expect(s.durationUs).toBeGreaterThanOrEqual(0);
    }
  });

  it("caps attrs at 32 (keys sorted) and values at 256 chars", () => {
    const attrs: Record<string, string> = {};
    for (let i = 0; i < 40; i++) attrs[`k${String(i).padStart(2, "0")}`] = "v".repeat(300);
    const w = buildWaterfall(trace([span({ id: "01", startUs: 0, durUs: 10, attrs })]));
    const a = w.spans[0]!.attrs;
    expect(a).toHaveLength(32);
    expect(a[0]![0]).toBe("k00");
    expect(a[31]![0]).toBe("k31");
    expect(a[0]![1]).toHaveLength(256);
    expect(a[0]![1]).toBe(`${"v".repeat(255)}…`); // D-188: cut values end with an ellipsis
    expect(a[0]![0]).toBe("k00"); // keys unchanged
  });

  it("returns an empty waterfall for no spans", () => {
    const w = buildWaterfall(trace([]));
    expect(w).toMatchObject({ traceId: "", traceCount: 0, spans: [], services: [], durationUs: 0 });
  });

  it("is identical for the same trace regardless of input order (Jaeger vs VictoriaTraces order)", () => {
    const d = smallTrace();
    const rev = trace([...d.spans].reverse());
    expect(buildWaterfall(rev)).toEqual(buildWaterfall(d));
    expect(svg(rev)).toBe(svg(d));
  });
});

describe("renderWaterfallSvg goldens (§5.7, §11)", () => {
  it("small trace, light and dark", () => {
    expectGolden("render-trace/waterfall-small-light.svg", svg(smallTrace()));
    expectGolden("render-trace/waterfall-small-dark.svg", svg(smallTrace(), dark));
  });
  it("nested, orphan and cyclic spans", () => {
    const d = trace([
      span({ id: "01", name: "root", startUs: 0, durUs: 5000 }),
      span({ id: "02", parent: "01", name: "child", svc: "api", startUs: 100, durUs: 2000 }),
      span({ id: "03", parent: "02", name: "grandchild", svc: "db", startUs: 200, durUs: 500 }),
      span({
        id: "04",
        parent: "03",
        name: "great-grandchild",
        svc: "db",
        startUs: 300,
        durUs: 100,
      }),
      span({ id: "09", parent: "gone", name: "orphan", svc: "queue", startUs: 3000, durUs: 1500 }),
    ]);
    expectGolden("render-trace/waterfall-nested-orphan.svg", svg(d));
  });
  it("clock-skewed spans (D-25 clamped)", () => {
    const skew = span({
      id: "02",
      parent: "01",
      name: "skewed",
      svc: "api",
      startUs: 200,
      durUs: 0,
    });
    skew.endNs = skew.startNs - 5000n;
    const d = trace([
      span({ id: "01", name: "root", startUs: 0, durUs: 1000 }),
      skew,
      span({ id: "03", parent: "01", name: "late child", svc: "api", startUs: 900, durUs: 400 }),
    ]);
    expectGolden("render-trace/waterfall-skewed.svg", svg(d));
  });
  it("hostile labels are escaped, never injected (§5.8)", () => {
    const d = trace([
      span({
        id: "01",
        name: HOSTILE,
        svc: HOSTILE,
        startUs: 0,
        durUs: 1000,
        attrs: { [HOSTILE]: HOSTILE },
      }),
      span({
        id: "02",
        parent: "01",
        name: HOSTILE,
        svc: `${HOSTILE}2`,
        startUs: 10,
        durUs: 100,
        status: "error",
      }),
    ]);
    const out = svg(d, light, 400);
    expectGolden("render-trace/waterfall-hostile.svg", out);
    expect(out).not.toContain("<img");
    expect(out).not.toContain("</script>");
    expect(out.match(/<[a-zA-Z]+/g)!.every((t) => /^<(svg|g|title|text|rect|line)$/.test(t))).toBe(
      true,
    );
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("draws at most 500 span rows, then one '+N more spans' row", () => {
    const w = buildWaterfall(bigTrace(520));
    const out = svg(bigTrace(520));
    expect(out.match(/<title>/g)).toHaveLength(SVG_MAX_ROWS);
    expect(out).toContain("+20 more spans");
    expect(waterfallSvgHeight(w, light)).toBe(light.size.waterfallRowHeight * (501 + 2) + 8);
  });
  it("critical-path spans are stroked with color.criticalPath; the rest are not", () => {
    const out = svg(smallTrace());
    expect(out.match(new RegExp(`stroke="${light.color.criticalPath}"`, "g"))).toHaveLength(2);
  });
  it("renders byte-identically across runs", () => {
    expect(svg(smallTrace())).toBe(svg(smallTrace()));
    expect(svg(bigTrace(300))).toBe(svg(bigTrace(300)));
  });
});
