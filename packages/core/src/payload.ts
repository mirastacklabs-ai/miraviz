// Browser-safe (no Node APIs). contracts §6: moving series data out of an ECharts option and back.
import type { EChartsOptionJson, JsonValue } from "./contracts/render.js";

/** Removes `series[i].data` into `seriesData[i]` (an absent `data` becomes `[]`). Does not mutate the input. */
export function splitOption(o: EChartsOptionJson): {
  option: EChartsOptionJson;
  seriesData: JsonValue[][];
} {
  const series = o["series"];
  if (!Array.isArray(series)) return { option: o, seriesData: [] };
  const seriesData: JsonValue[][] = [];
  const stripped = series.map((s) => {
    if (s === null || typeof s !== "object" || Array.isArray(s)) {
      seriesData.push([]);
      return s;
    }
    const { data, ...rest } = s;
    seriesData.push(Array.isArray(data) ? data : []);
    return rest;
  });
  return { option: { ...o, series: stripped }, seriesData };
}

/** Inverse of `splitOption`: puts `seriesData[i]` back as `series[i].data`. Does not mutate the input. */
export function joinOption(o: EChartsOptionJson, seriesData: JsonValue[][]): EChartsOptionJson {
  const series = o["series"];
  if (!Array.isArray(series)) return o;
  return {
    ...o,
    series: series.map((s, i) =>
      s !== null && typeof s === "object" && !Array.isArray(s)
        ? { ...s, data: seriesData[i] ?? [] }
        : s,
    ),
  };
}
