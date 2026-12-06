// contracts §5.4: metric summary.
import {
  MiravizError,
  formatNumber,
  roundSig,
  sanitizeText,
  type LabelSummary,
  type MetricData,
  type MetricSummary,
  type SummarySource,
} from "@miraviz/core";
import type { Caps } from "./caps.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round1 = (n: number): number => Number(formatNumber(n, 1));
const MAX_MS = 8.64e15; // Date's range
const iso = (ms: number): string => {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_MS) {
    throw new MiravizError("E_PARSE", "timestamp is outside the supported range");
  }
  return new Date(ms).toISOString();
};
/** Label text is sanitized once, up front, at the initial caps (names 64, values 40); the ladder only shortens further. */
const NAME_CAP = 64;
const VALUE_CAP = 40;

/** Everything derived from the data, computed once; the caps only decide how much of it is shown. */
interface Stats {
  name?: string;
  labels: Array<{
    name: string;
    cardinality: number;
    sample: string[];
    role?: "bucket" | "quantile";
  }>;
  startMs: number;
  endMs: number;
  empty: boolean;
  maxPoints: number;
  gapsPct: number;
  min: number | null;
  max: number | null;
  spanOrders: number;
}

function stats(d: MetricData): Stats {
  const values = new Map<string, Set<string>>();
  let name: string | undefined;
  let uniform = true;
  let first = true;
  let startMs = Infinity;
  let endMs = -Infinity;
  let maxPoints = 0;
  let min: number | null = null;
  let max: number | null = null;
  let minAbsNonZero = Infinity;
  let maxAbs = 0;
  for (const s of d.series) {
    const n = Object.hasOwn(s.labels, "__name__") ? s.labels["__name__"] : undefined;
    if (first) name = n;
    else if (n !== name) uniform = false;
    first = false;
    for (const raw of Object.keys(s.labels)) {
      if (raw === "__name__") continue;
      const k = sanitizeText(raw, NAME_CAP);
      if (k === "") continue;
      let set = values.get(k);
      if (set === undefined) values.set(k, (set = new Set()));
      set.add(sanitizeText(s.labels[raw] as string, VALUE_CAP));
    }
    if (s.points.length > maxPoints) maxPoints = s.points.length;
    for (const [ts, v] of s.points) {
      if (ts < startMs) startMs = ts;
      if (ts > endMs) endMs = ts;
      if (v === null) continue;
      if (min === null || v < min) min = v;
      if (max === null || v > max) max = v;
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
      if (a !== 0 && a < minAbsNonZero) minAbsNonZero = a;
    }
  }
  const empty = startMs === Infinity;
  if (empty) startMs = endMs = 0;

  let gapsPct = 0;
  const step = d.meta.step;
  if (step !== undefined && step > 0 && endMs >= startMs) {
    const expected = Math.floor((endMs - startMs) / step) + 1;
    let exp = 0;
    let missing = 0;
    for (const s of d.series) {
      let present = 0;
      for (const p of s.points) if (p[1] !== null) present++;
      exp += expected;
      missing += Math.max(0, expected - present);
    }
    gapsPct = exp > 0 ? round1((100 * missing) / exp) : 0;
  }

  const labels = [...values.keys()].sort(cmp).map((k) => {
    const set = values.get(k) as Set<string>;
    const sample =
      set.size > 50
        ? []
        : [...set]
            .filter((v) => v !== "")
            .sort(cmp)
            .slice(0, 3);
    const role = k === "le" ? "bucket" : k === "quantile" ? "quantile" : undefined;
    return {
      name: k,
      cardinality: set.size,
      sample,
      ...(role ? { role } : {}),
    } as Stats["labels"][number];
  });

  const spanOrders =
    maxAbs === 0 || minAbsNonZero === Infinity
      ? 0
      : round1(Math.log10(maxAbs) - Math.log10(minAbsNonZero));

  return {
    ...(uniform && name !== undefined ? { name } : {}),
    labels,
    startMs,
    endMs,
    empty,
    maxPoints,
    gapsPct,
    min: min === null ? null : roundSig(min, 12),
    max: max === null ? null : roundSig(max, 12),
    spanOrders,
  };
}

const ZONED_ISO = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/;

/** Snapshot range strings are unchecked input: re-emit as ISO when they parse, else sanitize (Q01). */
export function isoOrSanitized(text: string): string {
  // Only a calendar date or a date-time that carries Z or an offset is zone-safe; anything else would be read as
  // local time by Date.parse (plan §10.3), so it is sanitized instead.
  // eslint-disable-next-line no-restricted-properties -- zone-safe: the text is zone-checked or suffixed with Z above
  const ms = ZONED_ISO.test(text) ? Date.parse(text) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_MS
    ? new Date(ms).toISOString()
    : sanitizeText(text, 40);
}

export function sourceOf(source: SummarySource, caps: Readonly<Caps>): SummarySource {
  const file = sanitizeText(source.file, caps.file);
  if (!("source" in source)) return { file, format: source.format };
  return {
    file,
    format: "miraviz-snapshot",
    source: sanitizeText(source.source, caps.source),
    connector: source.connector,
    query: sanitizeText(source.query, caps.query),
    time:
      source.time === null
        ? null
        : { from: isoOrSanitized(source.time.from), to: isoOrSanitized(source.time.to) },
  };
}

/** Returns a builder: stats are computed once, then re-shaped for each set of caps. */
export function metricBuilder(
  d: MetricData,
  source: SummarySource,
): (caps: Readonly<Caps>) => MetricSummary {
  const st = stats(d);
  const range = "source" in source ? source.time : null;
  const type = d.meta.type;
  const unit = d.meta.unit === undefined ? undefined : sanitizeText(d.meta.unit, 32);

  return (caps) => {
    const label = (n: string): string => sanitizeText(n, caps.labelName);
    const shown = st.labels.slice(0, caps.labels);
    const labels: LabelSummary[] = shown.map((l) => {
      const out: LabelSummary = { name: label(l.name), cardinality: l.cardinality };
      if (l.role === undefined && l.cardinality <= 50 && caps.sampleItems > 0) {
        out.sample = l.sample
          .slice(0, caps.sampleItems)
          .map((v) => sanitizeText(v, caps.sampleChars));
      }
      if (l.role !== undefined) out.role = l.role;
      if (l.cardinality > 50) out.highCardinality = true;
      return out;
    });

    const hints: string[] = [];
    if (st.empty) hints.push("no data points");
    if (type === "counter") hints.push("counter: use rate");
    if (type === "histogram") hints.push("histogram: use percentile or heatmap");
    [...st.labels]
      .filter((l) => l.cardinality > 50)
      .sort((a, b) => b.cardinality - a.cardinality || cmp(a.name, b.name))
      .forEach((l) => hints.push(`${label(l.name)} is high-cardinality: group or top-k`));
    if (d.series.length > 20) hints.push(`${d.series.length} series: use topk or sum by`);
    if (st.spanOrders > 3) {
      hints.push(`values span ${st.spanOrders} orders of magnitude: consider log scale`);
    }
    if (st.gapsPct > 5) hints.push(`${st.gapsPct}% gaps`);
    for (const h of d.truncation.hits) hints.push(`truncated at ${h.limit}=${h.max}`);
    const uniqueHints = [...new Set(hints.map((h) => sanitizeText(h, 120)))].slice(0, caps.hints);

    const time: MetricSummary["metric"]["time"] = {
      start: st.empty && range !== null ? isoOrSanitized(range.from) : iso(st.startMs),
      end: st.empty && range !== null ? isoOrSanitized(range.to) : iso(st.endMs),
      points: st.maxPoints,
      gapsPct: st.gapsPct,
    };
    if (d.meta.step !== undefined && d.meta.step > 0)
      time.stepSec = roundSig(d.meta.step / 1000, 12);

    const metric: MetricSummary["metric"] = {
      inferredType: type,
      seriesCount: d.series.length,
      labels,
      time,
      value: { min: st.min, max: st.max, spanOrders: st.spanOrders },
    };
    if (st.name !== undefined) {
      const n = sanitizeText(st.name, caps.name);
      if (n !== "") metric.name = n;
    }
    if (unit !== undefined && unit !== "") metric.unit = sanitizeText(unit, caps.unit);
    if (st.labels.length > labels.length) metric.labelsOmitted = st.labels.length - labels.length;

    return {
      kind: "metric",
      source: sourceOf(source, caps),
      truncated: d.truncation.truncated,
      hints: uniqueHints,
      metric,
    };
  };
}
