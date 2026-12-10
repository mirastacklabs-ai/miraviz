import {
  formatTime,
  formatValue,
  heatmapColumnsNotice,
  roundSig,
  seriesNames,
  type EChartsOptionJson,
  type EChartsPanelInput,
  type JsonValue,
} from "@miraviz/core";
import { bucketGrid } from "./buckets.js";
import { metricInputs, precisionForSpan, unitOf, type Obj } from "./common.js";
import { textStyle, tooltipBox, valueAxis } from "./shared.js";

/** D-90: at most this many heatmap columns; longer series are averaged in consecutive groups. */
export const HEATMAP_MAX_COLUMNS = 500;
/** D-169: id of the heatmap's x dataZoom (the page bootstrap dispatches to it by this id). */
export const HEATMAP_ZOOM_ID = "mv-heatmap-x";

const COUNT = "count";

function base(input: EChartsPanelInput): Obj {
  const { theme } = input;
  return {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
  };
}

function categoryAxis(input: EChartsPanelInput, data: string[], extra: Obj = {}): Obj {
  const { theme } = input;
  return {
    type: "category",
    data,
    axisLine: { lineStyle: { color: theme.color.axis } },
    axisTick: { alignWithLabel: true, lineStyle: { color: theme.color.axis } },
    axisLabel: { ...textStyle(theme), hideOverlap: true },
    splitLine: { show: false },
    ...extra,
  };
}

function yUnit(input: EChartsPanelInput): string {
  return input.panel.encoding?.y?.unit ?? COUNT;
}

/** `histogram`: x = bucket upper bound, y = per-bucket count averaged over time (contracts §3.6). */
export function buildHistogram(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const grid = bucketGrid(metricInputs(input).map((i) => i.data));
  const log = panel.encoding?.y?.scale === "log";
  const data: JsonValue[] = grid.cells.map((row) => {
    const vals = row.filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    const mean = roundSig(vals.reduce((a, b) => a + b, 0) / vals.length, 12);
    return log && mean <= 0 ? null : mean;
  });
  const option: Obj = {
    ...base(input),
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    xAxis: categoryAxis(
      input,
      grid.bins.map((b) => b.le),
    ),
    yAxis: valueAxis(theme, yUnit(input), panel.encoding?.y?.scale),
    series: [
      {
        id: "s0",
        name: COUNT,
        type: "bar",
        barCategoryGap: "10%",
        data,
        itemStyle: { color: theme.palette[0] as string },
      },
    ],
  };
  if (target === "html") {
    option["tooltip"] = {
      ...tooltipBox(theme, "axis"),
      axisPointer: { type: "shadow" },
    };
  }
  return option;
}

function timeLabels(times: number[]): string[] {
  const span = times.length > 0 ? (times[times.length - 1] as number) - (times[0] as number) : 0;
  const precision = precisionForSpan(span);
  return times.map((t) => formatTime(t, precision));
}

/** `heatmap`: x = time, y = bucket, colour = de-cumulated count summed over series (contracts §3.6). The x axis is a
 *  category axis of pre-formatted UTC labels (D-90): ECharts sizes heatmap cells reliably only on category axes. */
export function buildHeatmap(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target } = input;
  const grid = bucketGrid(metricInputs(input).map((i) => i.data));
  const group = Math.max(1, Math.ceil(grid.times.length / HEATMAP_MAX_COLUMNS));
  const cols: number[] = [];
  for (let c = 0; c * group < grid.times.length; c++) cols.push(c);
  if (group > 1) input.notice?.(heatmapColumnsNotice(grid.times.length, cols.length, group)); // D-188
  const times = cols.map((c) => grid.times[c * group] as number);
  const data: JsonValue[] = [];
  let max = 0;
  cols.forEach((c, xi) => {
    grid.cells.forEach((row, yi) => {
      const part = row.slice(c * group, (c + 1) * group).filter((v): v is number => v !== null);
      if (part.length === 0) return;
      const v = roundSig(part.reduce((a, b) => a + b, 0) / part.length, 12);
      if (v > max) max = v;
      data.push([xi, yi, v]);
    });
  });
  const top = max > 0 ? max : 1;
  const option: Obj = {
    ...base(input),
    grid: { left: 8, right: 16, top: 16, bottom: 64, containLabel: true },
    xAxis: categoryAxis(input, timeLabels(times), target === "html" ? { mvTimes: times } : {}),
    yAxis: categoryAxis(
      input,
      grid.bins.map((b) => b.le),
    ),
    visualMap: {
      type: "continuous",
      min: 0,
      max: top,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 8,
      itemWidth: 12,
      itemHeight: 140,
      textStyle: textStyle(theme),
      text: [formatValue(top, yUnit(input)), formatValue(0, yUnit(input))],
      inRange: { color: [...theme.sequential] },
    },
    series: [
      {
        id: "s0",
        name: COUNT,
        type: "heatmap",
        data,
        itemStyle: { borderWidth: 0 },
      },
    ],
  };
  if (target === "html") {
    option["tooltip"] = tooltipBox(theme, "item");
    // D-167/D-169: the zoom has its own id, so ECharts' percent sync between connected charts never reaches it;
    // the page bootstrap syncs it with the other time panels by time (`xAxis.mvTimes` maps column -> epoch ms).
    option["dataZoom"] = [
      { type: "inside", id: HEATMAP_ZOOM_ID, xAxisIndex: 0, filterMode: "none" },
    ];
    // No brush toolbox on heatmaps (D-169): toolbox dataZoom models get the same auto id on every chart, so ECharts'
    // connect would re-dispatch a line's brush (epoch ms) onto the heatmap's category axis. Wheel zoom stays.
  }
  return option;
}

/** Linear interpolation between closest ranks (type 7) on sorted values. */
function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return roundSig(a + (b - a) * (pos - lo), 12);
}

/** `boxplot`: one box per series (min, q1, median, q3, max of the non-null points). One ECharts series holds all
 *  boxes (D-90): several boxplot series would be laid out side by side inside each category slot. */
export function buildBoxplot(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, panel.encoding?.color);
  const cats: string[] = [];
  const boxes: JsonValue[] = [];
  series.forEach((s, i) => {
    const vals = s.points
      .map((p) => p[1])
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    if (vals.length === 0) return;
    const color = theme.palette[i % theme.palette.length] as string;
    cats.push(names[i] as string);
    boxes.push({
      value: [0, 0.25, 0.5, 0.75, 1].map((q) => quantile(vals, q)),
      itemStyle: { color: theme.color.surface, borderColor: color, borderWidth: 1.5 },
    });
  });
  const option: Obj = {
    ...base(input),
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    xAxis: categoryAxis(input, cats, { axisTick: { show: false } }),
    yAxis: valueAxis(theme, unitOf(input, inputs), panel.encoding?.y?.scale),
    series: [{ id: "s0", name: "box", type: "boxplot", data: boxes }],
  };
  if (target === "html") option["tooltip"] = tooltipBox(theme, "item");
  return option;
}
