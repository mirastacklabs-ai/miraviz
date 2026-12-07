import { niceCeil, seriesNames } from "@miraviz/core";
import type { EChartsOptionJson, EChartsPanelInput } from "@miraviz/core";
import { metricInputs, placeholder, unitOf, type Obj } from "./common.js";
import {
  GLYPH,
  clamp,
  ellipsize,
  lastValue,
  textStyle,
  tileGrid,
  tooltipBox,
  valueAxis,
} from "./shared.js";

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Category axis labels are cut (ECharts `truncate`) at this share of the panel width. */
const LABEL_SHARE = 0.3;

/** `bar-horizontal` (D-125): one bar per series, sorted by the last non-null value descending (a null last), ties
 *  by name; the largest bar is at the top. */
export function buildBarHorizontal(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel, size } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, panel.encoding?.color);
  const unit = unitOf(input, inputs);
  const rows = series
    .map((s, i) => ({ name: names[i] as string, value: lastValue(s.points) }))
    .sort((a, b) =>
      a.value === b.value
        ? byName(a.name, b.name)
        : a.value === null
          ? 1
          : b.value === null
            ? -1
            : b.value - a.value,
    );
  const option: Obj = {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: { left: 8, right: 24, top: 16, bottom: 8, containLabel: true },
    xAxis: valueAxis(theme, unit, panel.encoding?.y?.scale),
    yAxis: {
      type: "category",
      inverse: true,
      data: rows.map((r) => r.name),
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { show: false },
      axisLabel: {
        ...textStyle(theme),
        width: Math.floor(size.width * LABEL_SHARE),
        overflow: "truncate",
      },
    },
    series: [
      {
        id: "s0",
        name: "value",
        type: "bar",
        data: rows.map((r) => r.value),
        itemStyle: { color: theme.palette[0] as string },
        emphasis: { focus: "series" },
      },
    ],
  };
  if (target === "html")
    option["tooltip"] = tooltipBox(theme, "axis", placeholder("tooltip", unit));
  return option;
}

/** `bar-grouped` (D-125): categories = the union of series names over all entries, in order of first appearance;
 *  one bar series per data entry (named by its data id), value = the last non-null point of the series of that
 *  name (the first such series if an entry repeats a name); a missing series is null. */
export function buildBarGrouped(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, target, panel, size } = input;
  const inputs = metricInputs(input);
  const unit = unitOf(input, inputs);
  // Names are computed jointly over every entry (like line/area/bar-horizontal), so one series gets one name
  // whatever the entry it is in; they are split back per entry by offset.
  const all = inputs.flatMap((i) => i.data.series);
  const allNames = seriesNames(all, panel.encoding?.color);
  let offset = 0;
  const per = inputs.map((i) => {
    const values = new Map<string, number | null>();
    i.data.series.forEach((s, k) => {
      const n = allNames[offset + k] as string;
      if (!values.has(n)) values.set(n, lastValue(s.points));
    });
    offset += i.data.series.length;
    return { dataId: i.dataId, values };
  });
  const categories: string[] = [];
  const seen = new Set<string>();
  for (const p of per) {
    for (const n of p.values.keys()) {
      if (!seen.has(n)) {
        seen.add(n);
        categories.push(n);
      }
    }
  }
  const showLegend = per.length > 1;
  const option: Obj = {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: { left: 8, right: 16, top: showLegend ? 36 : 16, bottom: 8, containLabel: true },
    xAxis: {
      type: "category",
      data: categories,
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { lineStyle: { color: theme.color.axis } },
      axisLabel: {
        ...textStyle(theme),
        hideOverlap: true,
        width: Math.max(24, Math.floor((size.width - 40) / Math.max(1, categories.length))),
        overflow: "truncate",
      },
    },
    yAxis: valueAxis(theme, unit, panel.encoding?.y?.scale),
    series: per.map((p, i) => ({
      id: `s${i}`,
      name: p.dataId,
      type: "bar",
      data: categories.map((c) => p.values.get(c) ?? null),
      itemStyle: { color: theme.palette[i % theme.palette.length] as string },
      emphasis: { focus: "series" },
    })),
  };
  if (showLegend) {
    option["legend"] = {
      type: "scroll",
      top: 4,
      left: 8,
      data: per.map((p) => p.dataId),
      textStyle: textStyle(theme),
    };
  }
  if (target === "html") {
    option["tooltip"] = tooltipBox(theme, "axis", placeholder("tooltip", unit));
  }
  return option;
}

/** Gauge range (D-126): [0,100] for `percent`, [0,1] for `ratio`, else [0, niceCeil(max of the series' non-null
 *  points)] (1 when there is none or the max is <= 0). */
export function gaugeRange(
  unit: string | undefined,
  points: Array<[number, number | null]>,
): number {
  if (unit === "percent") return 100;
  if (unit === "ratio") return 1;
  let max = -Infinity;
  for (const [, v] of points) if (v !== null && v > max) max = v;
  return niceCeil(max);
}

/** `gauge`: one gauge per series, the last non-null value on [0, gaugeRange]. Tiles use the same grid as `stat`. */
export function buildGauge(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, size } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, input.panel.encoding?.color);
  const unit = unitOf(input, inputs);
  const n = series.length;
  const { cols, rows } = tileGrid(Math.max(1, n), size.width, size.height);
  const tileW = size.width / cols;
  const tileH = size.height / rows;
  const radius = Math.max(16, Math.floor(Math.min(tileW * 0.42, tileH * 0.5)));
  const nameFont = clamp(Math.floor(tileH * 0.1), 9, theme.font.sizeBase);
  const valueFont = clamp(Math.floor(radius * 0.4), 10, theme.font.sizeTitle * 2);
  const tickFont = clamp(Math.floor(radius * 0.18), 8, theme.font.sizeSmall);
  const maxChars = Math.max(3, Math.floor((tileW - 8) / (nameFont * GLYPH)));
  const hidden = { show: false };
  const gauges: Obj[] = series.map((s, i) => {
    const cx = (((i % cols) + 0.5) / cols) * 100;
    const cy = ((Math.floor(i / cols) + 0.5) / rows) * 100;
    return {
      id: `s${i}`,
      name: names[i] as string,
      type: "gauge",
      center: [`${Number(cx.toFixed(3))}%`, `${Number((cy + 6).toFixed(3))}%`],
      radius,
      min: 0,
      max: gaugeRange(unit, s.points),
      startAngle: 210,
      endAngle: -30,
      splitNumber: 1,
      axisLine: {
        lineStyle: {
          width: Math.max(4, Math.round(radius * 0.12)),
          color: [[1, theme.color.grid]],
        },
      },
      progress: {
        show: true,
        width: Math.max(4, Math.round(radius * 0.12)),
        itemStyle: { color: theme.palette[i % theme.palette.length] as string },
      },
      pointer: hidden,
      anchor: hidden,
      axisTick: hidden,
      splitLine: hidden,
      axisLabel: {
        distance: 4,
        color: theme.color.textMuted,
        fontFamily: theme.font.sans,
        fontSize: tickFont,
        formatter: placeholder("value", unit),
      },
      title: {
        show: true,
        offsetCenter: [0, Math.round(radius * 0.55)],
        color: theme.color.textMuted,
        fontFamily: theme.font.sans,
        fontSize: nameFont,
      },
      detail: {
        show: true,
        offsetCenter: [0, 0],
        color: theme.color.text,
        fontFamily: theme.font.sans,
        fontSize: valueFont,
        fontWeight: "bold",
        formatter: placeholder("value", unit),
      },
      data: [{ name: ellipsize(names[i] as string, maxChars), value: lastValue(s.points) }],
    };
  });
  return {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    series: gauges,
  };
}
