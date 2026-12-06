import { MiravizError, type EChartsOptionJson, type EChartsPanelInput } from "@miraviz/core";
import { buildCartesian } from "./cartesian.js";
import { notImplemented } from "./common.js";
import { buildStat } from "./stat.js";

/** Pure, deterministic option builder (contracts §5.5). line, area, bar (log-volume) and stat only for now;
 *  the other charts throw E_INTERNAL until their tasks land (M7a, LG3). */
export function buildOption(input: EChartsPanelInput): EChartsOptionJson {
  switch (input.panel.chart) {
    case "line":
    case "area":
    case "bar":
      return buildCartesian(input);
    case "stat":
      return buildStat(input);
    case "area-stacked":
    case "bar-horizontal":
    case "bar-grouped":
    case "bar-stacked":
    case "line-dual-axis":
    case "scatter":
    case "histogram":
    case "heatmap":
    case "boxplot":
    case "gauge":
      return notImplemented(input.panel.chart);
    default:
      throw new MiravizError("E_INTERNAL", `chart ${input.panel.chart} is not an ECharts chart`);
  }
}
