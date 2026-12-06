// contracts §5.1.3 (metric type) and §5.1.4 (unit).
import type { InferMetricTypeFn, MetricMeta, MetricSeries, MetricType } from "@miraviz/core";

function uniformName(series: MetricSeries[]): string | undefined {
  let name: string | undefined;
  for (const s of series) {
    const n = s.labels["__name__"];
    if (n === undefined) return undefined;
    if (name === undefined) name = n;
    else if (name !== n) return undefined;
  }
  return name;
}

/** Counts decreases between consecutive non-null points and whether the series ever increases. */
function monotonicStats(s: MetricSeries): { n: number; decreases: number; increases: number } {
  let n = 0;
  let decreases = 0;
  let increases = 0;
  let prev: number | null = null;
  for (const p of s.points) {
    const v = p[1];
    if (v === null) continue;
    n++;
    if (prev !== null) {
      if (v < prev) decreases++;
      else if (v > prev) increases++;
    }
    prev = v;
  }
  return { n, decreases, increases };
}

/** The first rule that decides wins: override, source metadata, name, monotonic check, else unknown. */
export const inferMetricType: InferMetricTypeFn = (series, hints) => {
  if (hints.override !== undefined) return hints.override;
  if (hints.otlpType !== undefined) return hints.otlpType;
  if (series.length === 0) return "unknown";

  const name = uniformName(series);
  if (name !== undefined) {
    if (name.endsWith("_bucket") && series.every((s) => s.labels["le"] !== undefined)) {
      return "histogram";
    }
    if (series.every((s) => s.labels["quantile"] !== undefined)) return "summary";
    if (name.endsWith("_total") || name.endsWith("_count") || name.endsWith("_sum")) {
      return "counter";
    }
  }

  const stats = series.map(monotonicStats);
  if (stats.every((t) => t.n >= 3 && t.decreases <= 1 && t.increases >= 1)) return "counter";
  if (stats.some((t) => t.decreases > 1)) return "gauge";
  return "unknown";
};

const OTLP_UNITS: Record<string, string> = {
  s: "seconds",
  ms: "milliseconds",
  us: "microseconds",
  ns: "nanoseconds",
  By: "bytes",
  "%": "percent",
};

const NAME_UNITS: Array<[string, string]> = [
  ["_seconds", "seconds"],
  ["_milliseconds", "milliseconds"],
  ["_bytes", "bytes"],
  ["_ratio", "ratio"],
  ["_percent", "percent"],
];

/** §5.1.4. `otlpUnit` is the OTLP `unit` string when the source has one. */
export function inferUnit(series: MetricSeries[], otlpUnit?: string): string | undefined {
  if (otlpUnit !== undefined && otlpUnit !== "") {
    if (otlpUnit === "1") return undefined;
    const mapped = Object.hasOwn(OTLP_UNITS, otlpUnit) ? OTLP_UNITS[otlpUnit] : undefined;
    if (mapped !== undefined) return mapped;
  }
  let name = uniformName(series);
  if (name === undefined) return undefined;
  if (name.endsWith("_count")) return "count";
  for (const suffix of ["_total", "_bucket", "_sum"]) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  for (const [suffix, unit] of NAME_UNITS) if (name.endsWith(suffix)) return unit;
  return undefined;
}

/** Median delta (ms) of the first series, for files (§2 `MetricMeta.step`). */
export function medianStep(series: MetricSeries[]): number | undefined {
  const first = series[0];
  if (first === undefined || first.points.length < 2) return undefined;
  const deltas: number[] = [];
  for (let i = 1; i < first.points.length; i++) {
    deltas.push(
      (first.points[i] as [number, number | null])[0] -
        (first.points[i - 1] as [number, number | null])[0],
    );
  }
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

export function buildMeta(
  series: MetricSeries[],
  hints: { override?: MetricType; otlpType?: MetricType; otlpUnit?: string },
): MetricMeta {
  const meta: MetricMeta = { type: inferMetricType(series, hints) };
  const unit = inferUnit(series, hints.otlpUnit);
  if (unit !== undefined) meta.unit = unit;
  const step = medianStep(series);
  if (step !== undefined) meta.step = step;
  return meta;
}
