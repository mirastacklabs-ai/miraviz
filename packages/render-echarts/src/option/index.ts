import { MiravizError, type EChartsOptionJson, type EChartsPanelInput } from "@miraviz/core";
import { buildBarGrouped, buildBarHorizontal, buildGauge } from "./categorical.js";
import { buildCartesian } from "./cartesian.js";
import { buildDualAxis, buildScatter } from "./correlation.js";
import { buildBoxplot, buildHeatmap, buildHistogram } from "./distribution.js";
import { buildStat } from "./stat.js";

/** Pure, deterministic option builder (contracts §5.5) for every ECharts chart; any other chart is E_INTERNAL. */
export function buildOption(input: EChartsPanelInput): EChartsOptionJson {
  switch (input.panel.chart) {
    case "line":
    case "area":
    case "area-stacked":
    case "bar":
    case "bar-stacked":
      return buildCartesian(input);
    case "stat":
      return buildStat(input);
    case "line-dual-axis":
      return buildDualAxis(input);
    case "scatter":
      return buildScatter(input);
    case "histogram":
      return buildHistogram(input);
    case "heatmap":
      return buildHeatmap(input);
    case "boxplot":
      return buildBoxplot(input);
    case "bar-horizontal":
      return buildBarHorizontal(input);
    case "bar-grouped":
      return buildBarGrouped(input);
    case "gauge":
      return buildGauge(input);
    default:
      throw new MiravizError("E_INTERNAL", `chart ${input.panel.chart} is not an ECharts chart`);
  }
}
