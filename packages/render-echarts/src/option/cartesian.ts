import {
  MiravizError,
  namingLabel,
  normalizeLevel,
  seriesNames,
  type EChartsOptionJson,
  type EChartsPanelInput,
  type JsonValue,
  type MetricPoint,
  type NormalizedLevel,
} from "@miraviz/core";
import {
  metricInputs,
  placeholder,
  precisionForSpan,
  timeAxisLabelLayout,
  timeTickValues,
  unitOf,
  type Obj,
} from "./common.js";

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

/** Sum points by timestamp (null only when every contribution is null). */
function sumPoints(lists: MetricPoint[][]): Map<number, number | null> {
  const acc = new Map<number, number | null>();
  for (const pts of lists) {
    for (const [ts, v] of pts) {
      const cur = acc.get(ts);
      acc.set(ts, v === null ? (cur ?? null) : (cur ?? 0) + v);
    }
  }
  return acc;
}

/** D-30: a bar series whose (non-level) colour label is missing is grouped and named this. */
const NONE = "(none)";

/** `bar` (log-volume): one stacked series per level (or `encoding.color`) value. Every series carries the same
 *  sorted timestamps (null where it has no point), so stacking aligns by time, not by index. */
function planStack(input: EChartsPanelInput): Planned[] {
  const label = input.panel.encoding?.color ?? "level";
  const isLevel = label === "level";
  const groups = new Map<string, MetricPoint[][]>();
  for (const i of metricInputs(input)) {
    for (const s of i.data.series) {
      const raw = s.labels[label];
      const key = isLevel ? normalizeLevel(raw) : (raw ?? NONE);
      const g = groups.get(key);
      if (g) g.push(s.points);
      else groups.set(key, [s.points]);
    }
  }
  const keys = isLevel
    ? LEVEL_ORDER.filter((l) => groups.has(l))
    : [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sums = keys.map((k) => sumPoints(groups.get(k) as MetricPoint[][]));
  const times = [...new Set(sums.flatMap((m) => [...m.keys()]))].sort((a, b) => a - b);
  const { palette, levels } = input.theme;
  return keys.map((k, i) => ({
    name: k,
    color: isLevel ? levels[k as NormalizedLevel] : (palette[i % palette.length] as string),
    points: times.map((t): MetricPoint => [
      t,
      (sums[i] as Map<number, number | null>).get(t) ?? null,
    ]),
  }));
}

/** D-128: hard bound on the aligned grid (series x union of timestamps). The validator caps stacked charts at 20
 *  series (E_TOO_MANY_SERIES), each of at most LTTB_MAX_POINTS (2000) points, so a legitimate grid is at most
 *  20 x (20 x 2000) = 800 000 cells; anything larger is a pipeline bug. */
export const ALIGN_MAX_CELLS = 800_000;

/** D-127: stacked charts give every series the same sorted timestamps (null where it has no point), so ECharts stacks
 *  by time, not by index. Fails (E_INTERNAL) before allocating when the grid would exceed `ALIGN_MAX_CELLS`. */
export function alignTimes<T extends { points: MetricPoint[] }>(planned: T[]): T[] {
  const set = new Set<number>();
  for (const p of planned) for (const [ts] of p.points) set.add(ts);
  if (planned.length * set.size > ALIGN_MAX_CELLS) {
    throw new MiravizError(
      "E_INTERNAL",
      `stacked chart grid of ${planned.length} series x ${set.size} timestamps exceeds ${ALIGN_MAX_CELLS} cells`,
    );
  }
  const times = [...set].sort((a, b) => a - b);
  return planned.map((p) => {
    const at = new Map(p.points);
    return { ...p, points: times.map((t): MetricPoint => [t, at.get(t) ?? null]) };
  });
}

/** Time extent (ms) of the planned series; 0 when there are fewer than two distinct timestamps. */
function spanMs(planned: Planned[]): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of planned) {
    for (const [ts] of p.points) {
      if (ts < lo) lo = ts;
      if (ts > hi) hi = ts;
    }
  }
  return hi > lo ? hi - lo : 0;
}

/** Smallest gap (ms) between two distinct timestamps over all series: the width of one bar slot on a time axis. */
function barSlotMs(planned: Planned[]): number {
  const all = new Set<number>();
  for (const p of planned) for (const [ts] of p.points) all.add(ts);
  const sorted = [...all].sort((a, b) => a - b);
  let min = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const d = (sorted[i] as number) - (sorted[i - 1] as number);
    if (d < min) min = d;
  }
  return Number.isFinite(min) ? min : 0;
}

/** x-axis label precision from the data span: < 5 min seconds, < 2 days minutes, else day. */
function timePrecision(planned: Planned[]): "s" | "min" | "day" {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of planned) {
    for (const [ts] of p.points) {
      if (ts < lo) lo = ts;
      if (ts > hi) hi = ts;
    }
  }
  return precisionForSpan(hi - lo);
}

/** Line/area point data: a point with no connected neighbour (null or missing on both sides) is invisible as a
 *  line, so it becomes a data item that carries its own symbol; all other points stay plain `[ts, value]`. */
function lineData(points: MetricPoint[]): JsonValue[] {
  return points.map((p, i): JsonValue => {
    const [ts, v] = p;
    const prev = points[i - 1]?.[1] ?? null;
    const next = points[i + 1]?.[1] ?? null;
    return v !== null && prev === null && next === null
      ? { value: [ts, v], symbol: "emptyCircle", symbolSize: 6 }
      : [ts, v];
  });
}

/** line, area, area-stacked, bar (log-volume) and bar-stacked. */
export function buildCartesian(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const chart = panel.chart;
  const stacked = chart === "area-stacked" || chart === "bar-stacked";
  const bars = chart === "bar" || chart === "bar-stacked";
  const planned =
    chart === "bar" ? planStack(input) : stacked ? alignTimes(planLines(input)) : planLines(input);
  const unit = unitOf(input, metricInputs(input));
  const html = target === "html";
  const showLegend = planned.length > 1;
  const text = {
    color: theme.color.textMuted,
    fontFamily: theme.font.sans,
    fontSize: theme.font.sizeSmall,
  };

  const precision = timePrecision(planned);
  const labels = timeAxisLabelLayout(
    precision,
    input.size.width,
    theme.font.sizeSmall,
    // Bars: ECharts widens the extent by half a bar slot on each side, which the ticks must fit into (C-Q01).
    spanMs(planned) > 0 && bars ? spanMs(planned) + barSlotMs(planned) : spanMs(planned),
  );

  // Bars: ECharts pads the time extent by half a bar, which can make its own tick generation collapse to one tick (C-Q01),
  // so ticks and labels are explicit values from the same nice step.
  let tickValues: number[] = [];
  if (bars) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of planned) {
      for (const [ts] of p.points) {
        if (ts < lo) lo = ts;
        if (ts > hi) hi = ts;
      }
    }
    tickValues = timeTickValues(lo, hi, labels.step);
  }

  const series: Obj[] = planned.map((p, i) => {
    const base: Obj = {
      id: `s${i}`,
      name: p.name,
      data: bars ? p.points.map(([ts, v]) => [ts, v]) : lineData(p.points),
    };
    if (bars) {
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
      symbol: "none",
      connectNulls: false,
      lineStyle: { color: p.color, width: 1.5 },
      itemStyle: { color: p.color },
    };
    if (chart === "area") line["areaStyle"] = { color: p.color, opacity: 0.2 };
    if (chart === "area-stacked") {
      line["stack"] = "total";
      line["areaStyle"] = { color: p.color, opacity: 0.6 };
    }
    return line;
  });

  const option: Obj = {
    animation: false,
    useUTC: true,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: {
      left: labels.left,
      right: labels.right,
      top: showLegend ? 36 : 16,
      bottom: 8,
      containLabel: true,
    },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: {
        lineStyle: { color: theme.color.axis },
        ...(tickValues.length > 0 ? { customValues: tickValues } : {}),
      },
      axisLabel: {
        ...text,
        formatter: placeholder("time", precision),
        hideOverlap: true,
        ...(tickValues.length > 0 ? { customValues: tickValues } : {}),
      },
      splitNumber: labels.splitNumber,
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
