import { describe, expect, it } from "vitest";
import { ECHARTS_BUNDLE_JS } from "../src/index.js";
import { GENERATED_PATH, buildEchartsBundle, generatedSource } from "../scripts/bundle.mjs";
import { readFileSync } from "node:fs";

describe("ECHARTS_BUNDLE_JS (D-14)", () => {
  it("is a non-trivial minified script that defines the global echarts", () => {
    expect(ECHARTS_BUNDLE_JS.length).toBeGreaterThan(100_000);
    expect(ECHARTS_BUNDLE_JS.startsWith("var echarts=")).toBe(true);
  });

  it("can be inlined in a script element: no </script and no <!-- (case-insensitive)", () => {
    expect(ECHARTS_BUNDLE_JS).not.toMatch(/<\/script/i);
    expect(ECHARTS_BUNDLE_JS).not.toMatch(/<!--/);
  });

  it("is ASCII only (no U+2028/U+2029 or encoding surprises)", () => {
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7f]*$/.test(ECHARTS_BUNDLE_JS)).toBe(true);
  });

  it("makes no network calls of its own", () => {
    expect(ECHARTS_BUNDLE_JS).not.toMatch(/XMLHttpRequest|\bfetch\(|WebSocket|EventSource/);
  });

  it("builds twice to identical bytes, and matches the committed generated file", async () => {
    const a = await buildEchartsBundle();
    const b = await buildEchartsBundle();
    expect(a).toBe(b);
    expect(a).toBe(ECHARTS_BUNDLE_JS);
    expect(readFileSync(GENERATED_PATH, "utf8")).toBe(generatedSource(a));
  }, 60_000);

  it("registers every chart type and component miraviz uses", () => {
    for (const t of ["line", "bar", "scatter", "heatmap", "boxplot", "gauge"]) {
      expect(ECHARTS_BUNDLE_JS, t).toContain(`"${t}"`);
    }
    for (const c of ["tooltip", "legend", "dataZoom", "brush", "toolbox", "visualMap", "grid"]) {
      expect(ECHARTS_BUNDLE_JS, c).toContain(`"${c}"`);
    }
  });
});

describe("ECharts bundle runs", () => {
  it("evaluates and exposes init, connect, getInstanceByDom and a version", () => {
    const e = new Function(`${ECHARTS_BUNDLE_JS}; return echarts;`)() as Record<string, unknown>;
    for (const k of ["init", "connect", "disconnect", "getInstanceByDom", "use", "version"]) {
      expect(e[k], k).toBeDefined();
    }
    expect(e["version"]).toBe("5.6.0");
  });
});
