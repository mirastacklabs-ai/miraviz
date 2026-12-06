import { MiravizError, type EChartsOptionJson, type EChartsPanelInput } from "@miraviz/core";
import { buildCartesian } from "./cartesian.js";
import { buildDualAxis, buildScatter } from "./correlation.js";
import { buildBoxplot, buildHeatmap, buildHistogram } from "./distribution.js";
import { notImplemented } from "./common.js";
import { buildStat } from "./stat.js";

/** Pure, deterministic option builder (contracts §5.5). line, area, bar (log-volume), stat, line-dual-axis, scatter, histogram, heatmap and boxplot;
 *  the other charts throw E_INTERNAL until their tasks land (M7a, LG3). */
export function buildOption(input: EChartsPanelInput): EChartsOptionJson {
  switch (input.panel.chart) {
    case "line":
    case "area":
    case "bar":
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
    case "area-stacked":
    case "bar-horizontal":
    case "bar-grouped":
    case "bar-stacked":
    case "gauge":
      return notImplemented(input.panel.chart);
    default:
      throw new MiravizError("E_INTERNAL", `chart ${input.panel.chart} is not an ECharts chart`);
  }
}
