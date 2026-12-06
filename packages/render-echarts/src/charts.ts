import type { Chart } from "@miraviz/core";

/** Every chart ECharts draws (contracts §5.5): all except table, waterfall and flamegraph. */
export const ECHARTS_CHARTS: readonly Chart[] = [
  "line",
  "area",
  "area-stacked",
  "bar",
  "bar-horizontal",
  "bar-grouped",
  "bar-stacked",
  "line-dual-axis",
  "scatter",
  "histogram",
  "heatmap",
  "boxplot",
  "stat",
  "gauge",
];
