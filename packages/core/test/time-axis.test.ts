import { describe, expect, it } from "vitest";
import { isTimeAxis } from "../src/pipeline/panel-payload.js";

describe("isTimeAxis (D-167)", () => {
  it("is true for time-axis charts, the heatmap and the trace-list scatter only", () => {
    for (const chart of [
      "line",
      "area",
      "area-stacked",
      "bar",
      "bar-stacked",
      "line-dual-axis",
      "heatmap",
    ] as const)
      expect(isTimeAxis({ chart, intent: "trend" }), chart).toBe(true);
    expect(isTimeAxis({ chart: "scatter", intent: "trace-list" })).toBe(true);
    for (const chart of ["histogram", "boxplot", "stat", "gauge", "table", "scatter"] as const)
      expect(isTimeAxis({ chart, intent: "trend" }), chart).toBe(false);
  });
});
