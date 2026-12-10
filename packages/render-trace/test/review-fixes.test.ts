import { describe, expect, it } from "vitest";
import { serializeSvg } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import {
  WATERFALL_WIDGET_JS,
  buildWaterfall,
  renderWaterfallSvg,
  traceList,
  traceListScatterOption,
  traceListTable,
  waterfallSvgHeight,
} from "../src/index.js";
import { runWidget } from "./fake-dom.js";
import { smallTrace, span, trace } from "./helpers.js";

const theme = getTheme("light");
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("review fixes (PR #23)", () => {
  it("Q01: conflicting duplicate spanIds resolve independently of input order", () => {
    const a = span({ id: "01", name: "alpha", startUs: 5, durUs: 10 });
    const b = span({ id: "01", name: "beta", startUs: 0, durUs: 10 });
    const c = span({ id: "01", name: "beta", startUs: 0, durUs: 10, svc: "zzz" });
    const root = span({ id: "00", startUs: 0, durUs: 100 });
    const orders = [
      [a, b, c, root],
      [c, b, a, root],
      [root, b, a, c],
      [b, root, c, a],
    ];
    const outs = orders.map((o) => JSON.stringify(buildWaterfall(trace(o))));
    expect(new Set(outs).size).toBe(1);
  });

  it("Q02: caps names, attribute keys and ids at 256 units; 1k fat spans stay under 2 MB", () => {
    const fat = "n".repeat(100_000);
    const spans = Array.from({ length: 1000 }, (_, i) =>
      span({
        id: `${i}`.padStart(4, "0"),
        ...(i > 0 ? { parent: "0000" } : {}),
        name: fat,
        startUs: i,
        durUs: 10,
        attrs: Object.fromEntries(
          Array.from({ length: 3 }, (_, k) => [`k${k}`.padEnd(5000, "k"), fat]),
        ),
      }),
    );
    const w = buildWaterfall(trace(spans));
    expect(w.spans[0]!.name.length).toBe(256);
    expect(w.spans[0]!.attrs[0]![0].length).toBe(256);
    expect(w.spans[0]!.attrs[0]![0].endsWith("…")).toBe(false); // keys are cut plainly
    expect(w.spans[0]!.name.endsWith("…")).toBe(false);
    expect(w.spans[0]!.attrs[0]![1]).toBe(`${"n".repeat(255)}…`);
    expect(JSON.stringify(w).length).toBeLessThan(2 * 1024 * 1024);
  });

  it("Q02: caps span and trace ids at 256 units", () => {
    const w = buildWaterfall(
      trace([span({ id: "i".repeat(9000), trace: "t".repeat(9000), startUs: 0, durUs: 1 })]),
    );
    expect(w.traceId.length).toBe(256);
    expect(w.spans[0]!.id.length).toBe(256);
  });

  it("Q02/Q04: truncation never leaves a lone surrogate", () => {
    const emoji = "\u{1F600}".repeat(200);
    const w = buildWaterfall(trace([span({ id: "01", name: "x" + emoji, startUs: 0, durUs: 5 })]));
    expect(lone.test(w.spans[0]!.name)).toBe(false);
    for (const width of [150, 200, 333, 801]) {
      const svg = serializeSvg(renderWaterfallSvg(w, theme, width));
      expect(lone.test(svg)).toBe(false);
    }
  });

  it("Q03: 'trace 1 of N' in widget head and SVG header when traceCount > 1", () => {
    const d = trace([
      ...smallTrace().spans,
      span({ id: "x1", trace: "bbbb", startUs: 0, durUs: 1 }),
      span({ id: "x2", trace: "cccc", startUs: 0, durUs: 1 }),
    ]);
    const w = buildWaterfall(d);
    expect(w.traceCount).toBe(3);
    const { body } = runWidget(WATERFALL_WIDGET_JS, { notices: [], widget: w }, theme);
    expect(body.text()).toContain("trace 1 of 3");
    const svg = serializeSvg(renderWaterfallSvg(w, theme, 800));
    expect(svg).toContain("trace 1 of 3");
    const one = buildWaterfall(smallTrace());
    expect(waterfallSvgHeight(w, theme)).toBe(
      waterfallSvgHeight(one, theme) + theme.size.waterfallRowHeight,
    );
    expect(serializeSvg(renderWaterfallSvg(one, theme, 800))).not.toContain("1 of");
  });

  it("Q05: out-of-range timestamps fall back to the epoch", () => {
    const s = span({ id: "01", startUs: 0, durUs: 5 });
    const w = buildWaterfall(trace([{ ...s, startNs: 10n ** 30n, endNs: 10n ** 30n + 5n }]));
    expect(w.start).toBe("1970-01-01T00:00:00.000Z");
  });

  it("Q06/Q10: widget caps indent at 240 px", () => {
    const spans = Array.from({ length: 40 }, (_, i) =>
      span({
        id: `${i}`.padStart(2, "0"),
        ...(i > 0 ? { parent: `${i - 1}`.padStart(2, "0") } : {}),
        startUs: i,
        durUs: 1,
      }),
    );
    const { body } = runWidget(
      WATERFALL_WIDGET_JS,
      { notices: [], widget: buildWaterfall(trace(spans)) },
      theme,
    );
    const styles = body.all().map((e) => e.attrs["style"] ?? "");
    expect(styles.some((s) => s.includes("padding-left:240px"))).toBe(true);
    expect(styles.some((s) => /padding-left:(2[5-9]\d|[3-9]\d\d)px/.test(s))).toBe(false);
  });

  it("Q07/Q08: item tooltip, '(unknown)' for an empty service everywhere", () => {
    const d = trace([span({ id: "01", svc: "", startUs: 0, durUs: 5 })]);
    const rows = traceList(d);
    const opt = traceListScatterOption(rows, theme, "html") as unknown as {
      tooltip: { trigger: string };
      series: Array<{ name: string }>;
    };
    expect(opt.tooltip.trigger).toBe("item");
    expect(opt.series[0]!.name).toBe("(unknown)");
    expect(traceListTable(rows).rows[0]![2]).toBe("(unknown)");
  });

  it("Q09: critical path never revisits a span on a cycle", () => {
    const d = trace([
      span({ id: "01", startUs: 0, durUs: 10 }),
      span({ id: "02", parent: "01", startUs: 1, durUs: 5 }),
      span({ id: "03", parent: "02", startUs: 2, durUs: 2 }),
    ]);
    expect(buildWaterfall(d).spans.filter((s) => s.critical)).toHaveLength(3);
  });
});

describe("C3c render-trace fixes", () => {
  it("C2-Q06: service names (waterfall, legend, list) are cut to 256 units", () => {
    const long = "s".repeat(5000);
    const t = trace([span({ id: "01", name: "root", svc: long, startUs: 0, durUs: 10 })]);
    const w = buildWaterfall(t);
    expect(w.services[0]!.length).toBe(256);
    const row = traceList(t)[0]!;
    expect(row.rootService.length).toBe(256);
    const root = trace([span({ id: "01", name: "n".repeat(5000), startUs: 0, durUs: 10 })]);
    expect(traceList(root)[0]!.rootName.length).toBe(256);
  });

  it("C2-Q02: the static waterfall is a sized <svg> whose height is waterfallSvgHeight (legend, header, more row)", () => {
    for (const n of [1, 3, 520]) {
      const spans = Array.from({ length: n }, (_, i) =>
        span({
          id: `${i}`.padStart(4, "0"),
          ...(i > 0 ? { parent: "0000" } : {}),
          startUs: i,
          durUs: 1,
        }),
      );
      const w = buildWaterfall(trace(spans));
      const node = renderWaterfallSvg(w, theme, 800) as {
        tag: string;
        attrs: Record<string, number>;
      };
      expect(node.tag).toBe("svg");
      expect(node.attrs["height"]).toBe(waterfallSvgHeight(w, theme));
    }
  });
});
