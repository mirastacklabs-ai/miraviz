import { getTheme } from "@miraviz/themes";
import type { EChartsPanelInput, MetricData, Panel } from "@miraviz/core";

export const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
export const STEP = 60_000;

export function metric(
  series: Array<{ labels: Record<string, string>; values: Array<number | null> }>,
  unit?: string,
): MetricData {
  return {
    kind: "metric",
    series: series.map((s) => ({
      labels: s.labels,
      points: s.values.map((v, i) => [T0 + i * STEP, v] as [number, number | null]),
    })),
    meta: { type: "gauge", ...(unit ? { unit } : {}), step: STEP },
    truncation: { truncated: false, hits: [] },
  };
}

/** Series with explicit timestamps (ms) per point. */
export function metricAt(
  series: Array<{ labels: Record<string, string>; points: Array<[number, number | null]> }>,
  unit?: string,
): MetricData {
  return {
    kind: "metric",
    series: series.map((s) => ({ labels: s.labels, points: s.points })),
    meta: { type: "gauge", ...(unit ? { unit } : {}), step: STEP },
    truncation: { truncated: false, hits: [] },
  };
}

export function input(
  chart: Panel["chart"],
  datas: MetricData[],
  opts: {
    target?: "html" | "svg";
    theme?: "light" | "dark";
    encoding?: Panel["encoding"];
    intent?: Panel["intent"];
  } = {},
): EChartsPanelInput {
  const panel: Panel = {
    id: "p",
    title: "t",
    intent: opts.intent ?? "trend",
    data: datas.map((_, i) => `d${i}`),
    chart,
    rationale: "r",
    ...(opts.encoding ? { encoding: opts.encoding } : {}),
  };
  return {
    panel,
    inputs: datas.map((data, i) => ({ dataId: `d${i}`, data })),
    theme: getTheme(opts.theme ?? "light"),
    target: opts.target ?? "html",
    size: { width: 600, height: 320 },
  };
}

export const HOSTILE = [
  "<img src=x onerror=alert(1)>",
  "</script><script>alert(2)</script>",
  "&amp; \"q\" 'q'",
  "line sep",
];
