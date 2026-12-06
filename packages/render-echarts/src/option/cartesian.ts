import {
  normalizeLevel,
  seriesNames,
  type EChartsOptionJson,
  type EChartsPanelInput,
  type MetricPoint,
  type MetricSeries,
  type NormalizedLevel,
} from "@miraviz/core";
import { metricInputs, placeholder, unitOf, type Obj } from "./common.js";

/** Level order for the log-volume stack (contracts §3.6). */
const LEVEL_ORDER: readonly NormalizedLevel[] = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "unknown",
];

interface Planned {
  name: string;
  color: string;
  points: MetricPoint[];
}

/** The label that names the series, when there is exactly one (encoding.color, else the single varying label). */
function namingLabel(series: MetricSeries[], color: string | undefined): string | undefined {
  if (color !== undefined) return color;
  const keys = new Set<string>();
  for (const s of series) for (const k of Object.keys(s.labels)) keys.add(k);
  const differing = [...keys].sort().filter((k) => {
    const vals = new Set(series.map((s) => (Object.hasOwn(s.labels, k) ? `v${s.labels[k]}` : "a")));
    return vals.size > 1;
  });
  return differing.length === 1 ? differing[0] : undefined;
}

function planLines(input: EChartsPanelInput): Planned[] {
  const series = metricInputs(input).flatMap((i) => i.data.series);
  const color = input.panel.encoding?.color;
  const names = seriesNames(series, color);
  const label = namingLabel(series, color);
  const { palette, levels } = input.theme;
  return series.map((s, i) => {
    const lvl = label === "level" && Object.hasOwn(s.labels, "level");
    return {
      name: names[i] as string,
      color: lvl
        ? levels[normalizeLevel(s.labels["level"])]
        : (palette[i % palette.length] as string),
      points: s.points,
    };
  });
}

/** Sum points by timestamp (null only when every contribution is null); output sorted by time. */
function sumPoints(lists: MetricPoint[][]): MetricPoint[] {
  const acc = new Map<number, number | null>();
  for (const pts of lists) {
    for (const [ts, v] of pts) {
      const cur = acc.get(ts);
      acc.set(ts, v === null ? (cur ?? null) : (cur ?? 0) + v);
    }
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]);
}

/** `bar` (log-volume): one stacked series per level (or `encoding.color`) value. */
function planStack(input: EChartsPanelInput): Planned[] {
  const label = input.panel.encoding?.color ?? "level";
  const isLevel = label === "level";
  const groups = new Map<string, MetricPoint[][]>();
  for (const i of metricInputs(input)) {
    for (const s of i.data.series) {
      const raw = s.labels[label];
      const key = isLevel ? normalizeLevel(raw) : (raw ?? "");
      const g = groups.get(key);
      if (g) g.push(s.points);
      else groups.set(key, [s.points]);
    }
  }
  const keys = isLevel
    ? LEVEL_ORDER.filter((l) => groups.has(l))
    : [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const { palette, levels } = input.theme;
  return keys.map((k, i) => ({
    name: k,
    color: isLevel ? levels[k as NormalizedLevel] : (palette[i % palette.length] as string),
    points: sumPoints(groups.get(k) as MetricPoint[][]),
  }));
}

/** line, area and bar (log-volume). */
export function buildCartesian(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const chart = panel.chart;
  const planned = chart === "bar" ? planStack(input) : planLines(input);
  const unit = unitOf(input, metricInputs(input));
  const html = target === "html";
  const showLegend = planned.length > 1;
  const text = {
    color: theme.color.textMuted,
    fontFamily: theme.font.sans,
    fontSize: theme.font.sizeSmall,
  };

  const series: Obj[] = planned.map((p, i) => {
    const data = p.points.map(([ts, v]) => [ts, v]);
    const base: Obj = {
      id: `s${i}`,
      name: p.name,
      data,
    };
    if (chart === "bar") {
      return {
        ...base,
        type: "bar",
        stack: "total",
        itemStyle: { color: p.color },
        emphasis: { focus: "series" },
      };
    }
    const line: Obj = {
      ...base,
      type: "line",
      showSymbol: p.points.length <= 1,
      symbolSize: 6,
      connectNulls: false,
      lineStyle: { color: p.color, width: 1.5 },
      itemStyle: { color: p.color },
    };
    if (chart === "area") line["areaStyle"] = { color: p.color, opacity: 0.2 };
    return line;
  });

  const option: Obj = {
    animation: false,
    useUTC: true,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: { left: 8, right: 16, top: showLegend ? 36 : 16, bottom: 8, containLabel: true },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { lineStyle: { color: theme.color.axis } },
      axisLabel: { ...text, formatter: placeholder("time", "min") },
      splitLine: { show: false },
    },
    yAxis: {
      type: panel.encoding?.y?.scale === "log" ? "log" : "value",
      axisLabel: { ...text, formatter: placeholder("value", unit) },
      splitLine: { lineStyle: { color: theme.color.grid } },
    },
    series,
  };
  if (showLegend) {
    option["legend"] = {
      type: "scroll",
      top: 4,
      left: 8,
      data: planned.map((p) => p.name),
      textStyle: text,
    };
  }
  if (html) {
    option["tooltip"] = {
      trigger: "axis",
      backgroundColor: theme.color.tooltipBg,
      borderColor: theme.color.border,
      textStyle: {
        color: theme.color.tooltipText,
        fontFamily: theme.font.sans,
        fontSize: theme.font.sizeSmall,
      },
      formatter: placeholder("tooltip", unit),
    };
    option["dataZoom"] = [{ type: "inside", xAxisIndex: 0, filterMode: "none" }];
    option["toolbox"] = {
      right: 8,
      top: 0,
      itemSize: 12,
      feature: { dataZoom: { yAxisIndex: "none", filterMode: "none" } },
    };
  }
  return option;
}
