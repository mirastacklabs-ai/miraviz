import {
  labelKey,
  namingLabel,
  normalizeLevel,
  roundSig,
  seriesNames,
  type EChartsOptionJson,
  type EChartsPanelInput,
  type JsonValue,
  type Labels,
  type MetricData,
  type MetricPoint,
} from "@miraviz/core";
import {
  metricInputs,
  placeholder,
  precisionForSpan,
  timeAxisLabelLayout,
  type Obj,
} from "./common.js";
import { pairOf, textStyle, tooltipBox, valueAxis } from "./shared.js";

/** D-30: a scatter series whose colour label is missing is named this. It is grouped under the key `null`, so a
 *  literal "(none)" label value is a separate series (Q06). */
const NONE = "(none)";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function withoutName(labels: Labels): string {
  const rest: Labels = {};
  for (const [k, v] of Object.entries(labels)) if (k !== "__name__") rest[k] = v;
  return labelKey(rest);
}

function metricName(d: MetricData): string | undefined {
  return d.series[0]?.labels["__name__"];
}

/** `scatter` (metric, intent correlation): x = data[0] value, y = data[1] value, points joined on equal `tsMs` and
 *  equal labels (ignoring `__name__`, D-89); one series per `encoding.color` value (contracts §3.6). */
export function buildScatter(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const [xd, yd] = pairOf(input, metricInputs(input));
  const color = panel.encoding?.color;

  const ySeries = new Map<string, Map<number, number>>();
  for (const s of yd.series) {
    const key = withoutName(s.labels);
    let m = ySeries.get(key);
    if (m === undefined) ySeries.set(key, (m = new Map()));
    for (const [ts, v] of s.points) if (v !== null && !m.has(ts)) m.set(ts, v);
  }
  const groups = new Map<string | null, Array<[number, number, number]>>(); // colour value (null = missing) -> [ts, x, y]
  const seen = new Set<string>();
  for (const s of xd.series) {
    const key = withoutName(s.labels);
    if (seen.has(key)) continue; // a repeated label set joins once (first series wins)
    seen.add(key);
    const m = ySeries.get(key);
    if (m === undefined) continue;
    const g = color === undefined ? "" : (s.labels[color] ?? null);
    let list = groups.get(g);
    if (list === undefined) groups.set(g, (list = []));
    for (const [ts, v] of s.points) {
      const y = m.get(ts);
      if (v !== null && y !== undefined) list.push([ts, v, y]);
    }
  }
  const keys: Array<string | null> =
    color === undefined
      ? [""]
      : [
          ...[...groups.keys()].filter((k): k is string => k !== null).sort(cmp),
          ...(groups.has(null) ? [null] : []),
        ];
  const fallback =
    metricName(xd) !== undefined && metricName(yd) !== undefined
      ? `${metricName(yd)} vs ${metricName(xd)}`
      : "points";
  const planned = keys.map((k, i) => ({
    name: color === undefined ? fallback : (k ?? NONE),
    color: theme.palette[i % theme.palette.length] as string,
    data: (groups.get(k) ?? [])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
      .map(([, x, y]): JsonValue => [roundSig(x, 12), roundSig(y, 12)]),
  }));
  const showLegend = color !== undefined && planned.length > 1;
  const enc = panel.encoding;
  const axis = (unit: string | undefined, scale: "linear" | "log" | undefined): Obj =>
    valueAxis(theme, unit, scale, { scale: scale !== "log" });
  const option: Obj = {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: { left: 8, right: 16, top: showLegend ? 36 : 16, bottom: 8, containLabel: true },
    xAxis: {
      ...axis(enc?.x?.unit ?? xd.meta.unit, enc?.x?.scale),
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { lineStyle: { color: theme.color.axis } },
    },
    yAxis: axis(enc?.y?.unit ?? yd.meta.unit, enc?.y?.scale),
    series: planned.map((p, i): Obj => ({
      id: `s${i}`,
      name: p.name,
      type: "scatter",
      symbolSize: 6,
      data: p.data,
      itemStyle: { color: p.color, opacity: 0.8 },
    })),
  };
  if (showLegend) {
    option["legend"] = {
      type: "scroll",
      top: 4,
      left: 8,
      data: planned.map((p) => p.name),
      textStyle: textStyle(theme),
    };
  }
  if (target === "html") option["tooltip"] = tooltipBox(theme, "item");
  return option;
}

/** Same rule as line: a point with no connected neighbour carries its own symbol. */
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

function extent(inputs: MetricData[]): { span: number; precision: "s" | "min" | "day" } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const d of inputs) {
    for (const s of d.series) {
      for (const [ts] of s.points) {
        if (ts < lo) lo = ts;
        if (ts > hi) hi = ts;
      }
    }
  }
  const span = hi > lo ? hi - lo : 0;
  return { span, precision: precisionForSpan(span) };
}

/** `line-dual-axis`: data[0] on the left axis (`encoding.y`), data[1] on the right axis (`encoding.y2`). */
export function buildDualAxis(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel } = input;
  const [left, right] = pairOf(input, metricInputs(input));
  const all = [...left.series, ...right.series];
  const names = seriesNames(all, panel.encoding?.color);
  const label = namingLabel(all, panel.encoding?.color);
  const text = textStyle(theme);
  const enc = panel.encoding;
  const series: Obj[] = all.map((s, i) => {
    const lvl = label === "level" && Object.hasOwn(s.labels, "level");
    const c = lvl
      ? theme.levels[normalizeLevel(s.labels["level"])]
      : (theme.palette[i % theme.palette.length] as string);
    return {
      id: `s${i}`,
      name: names[i] as string,
      type: "line",
      yAxisIndex: i < left.series.length ? 0 : 1,
      symbol: "none",
      connectNulls: false,
      data: lineData(s.points),
      lineStyle: { color: c, width: 1.5 },
      itemStyle: { color: c },
    };
  });
  const showLegend = series.length > 1;
  const { span, precision } = extent([left, right]);
  const layout = timeAxisLabelLayout(precision, input.size.width, theme.font.sizeSmall, span);
  const option: Obj = {
    animation: false,
    useUTC: true,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: {
      left: layout.left,
      right: layout.right,
      top: showLegend ? 36 : 16,
      bottom: 8,
      containLabel: true,
    },
    xAxis: {
      type: "time",
      splitNumber: layout.splitNumber,
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { lineStyle: { color: theme.color.axis } },
      axisLabel: { ...text, formatter: placeholder("time", precision), hideOverlap: true },
      splitLine: { show: false },
    },
    yAxis: [
      valueAxis(theme, enc?.y?.unit ?? left.meta.unit, enc?.y?.scale, { position: "left" }),
      valueAxis(theme, enc?.y2?.unit ?? right.meta.unit, enc?.y2?.scale, {
        position: "right",
        splitLine: { show: false },
      }),
    ],
    series,
  };
  if (showLegend) {
    option["legend"] = { type: "scroll", top: 4, left: 8, data: names, textStyle: text };
  }
  if (target === "html") {
    option["tooltip"] = {
      ...tooltipBox(theme, "axis", placeholder("tooltip")),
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
