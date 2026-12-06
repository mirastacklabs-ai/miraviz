/* eslint-disable @typescript-eslint/no-explicit-any */
// LG3 / M6: the volume-by-level chart counts ALL log lines (D-11) while the table is capped.
import { describe, expect, it } from "vitest";
import type { EChartsPanelInput, LogData, MetricData, Panel } from "../packages/core/src/index.js";
import { buildOption } from "../packages/render-echarts/src/index.js";
import { applyTransforms } from "../packages/transform/src/index.js";
import { logTableData } from "../packages/html/src/index.js";
import { getTheme } from "../packages/themes/src/index.js";

const N = 100_000;
const T0 = Date.UTC(2026, 0, 1);
const LEVELS = ["ERROR", "warn", "INFO", "debug", "fatal"];

function bigLog(): LogData {
  const entries = [];
  for (let i = 0; i < N; i++)
    entries.push({
      ts: T0 + (N - i) * 10,
      level: LEVELS[i % 5] as string,
      labels: { app: "x" },
      message: `m${i}`,
    });
  return { kind: "log", entries, truncation: { truncated: false, hits: [] } as never };
}

describe("log volume by level over all lines", () => {
  const log = bigLog();
  const r = applyTransforms(log, [{ op: "group_by_level", step: "1m" } as never], {} as never);
  it("stacked bars sum to every line, one series per level in level order, level colours", () => {
    if (!r.ok) throw new Error("transform failed");
    const m = r.output as MetricData;
    const panel: Panel = {
      id: "v",
      title: "t",
      intent: "log-volume",
      data: ["d"],
      chart: "bar",
      rationale: "r",
    };
    const theme = getTheme("light");
    const inp: EChartsPanelInput = {
      panel,
      inputs: [{ dataId: "d", data: m }],
      theme,
      target: "html",
      size: { width: 600, height: 320 },
    };
    const o = buildOption(inp) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(["fatal", "error", "warn", "info", "debug"]);
    expect(new Set(o.series.map((s: any) => s.stack)).size).toBe(1);
    const total = o.series.reduce(
      (a: number, s: any) => a + s.data.reduce((b: number, p: any) => b + (p[1] ?? 0), 0),
      0,
    );
    expect(total).toBe(N);
    expect(o.series[1].itemStyle.color).toBe(theme.levels.error);
    // the table of the same log is capped, the chart is not
    expect(logTableData(log, { maxRows: 10_000, messageMax: 500 }).rows).toHaveLength(10_000);
  });
});
