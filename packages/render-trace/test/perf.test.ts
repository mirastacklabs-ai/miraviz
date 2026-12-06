import { describe, expect, it } from "vitest";
import { serializeSvg } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { buildWaterfall, renderWaterfallSvg, waterfallSvgHeight } from "../src/index.js";
import { bigTrace } from "./helpers.js";

describe("M5 acceptance: 1k-span trace (plan §13)", () => {
  it("builds, renders SVG in < 1 s and the payload stays far below 2 MB", () => {
    const d = bigTrace(1000);
    const theme = getTheme("light");
    const t0 = performance.now();
    const w = buildWaterfall(d);
    const svg = serializeSvg(renderWaterfallSvg(w, theme, 1200));
    const ms = performance.now() - t0;
    expect(w.spans).toHaveLength(1000);
    expect(ms).toBeLessThan(1000);
    const payload = JSON.stringify(w).length;
    console.log(
      `1k spans: build+svg ${ms.toFixed(1)} ms, svg ${svg.length} B, payload ${payload} B, height ${waterfallSvgHeight(w, theme)}`,
    );
    expect(payload + svg.length).toBeLessThan(2 * 1024 * 1024);
  });
  it("handles a 10k-span deep chain without stack overflow", () => {
    const spans = bigTrace(10000).spans.map((s, i) => ({
      ...s,
      parentId: i === 0 ? undefined : (i - 1).toString(16).padStart(8, "0"),
    }));
    const w = buildWaterfall({ kind: "trace", spans, truncation: { truncated: false, hits: [] } });
    expect(w.spans).toHaveLength(10000);
    expect(w.spans[9999]!.depth).toBe(9999);
  });
});
