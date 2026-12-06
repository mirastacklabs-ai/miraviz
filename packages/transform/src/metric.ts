// Metric transforms (contracts §3.7).
import {
  labelKey,
  nullProtoRecord,
  parseDuration,
  parseTimeExpr,
  roundSig,
  type Labels,
  type MetricData,
  type MetricPoint,
  type MetricSeries,
  type Transform,
} from "@miraviz/core";
import {
  bucketStart,
  boundText,
  cmp,
  fin,
  groupSeries,
  lab,
  metric,
  pick,
  pointsOf,
  quantile7,
  withMeta,
} from "./util.js";

type P<O extends Transform["op"]> = Extract<Transform, { op: O }>;

function deltas(d: MetricData, perSecond: boolean): MetricData {
  const series = d.series.map((s): MetricSeries => {
    const points: MetricPoint[] = [];
    for (let i = 1; i < s.points.length; i++) {
      const [t0, v0] = s.points[i - 1] as MetricPoint;
      const [t1, v1] = s.points[i] as MetricPoint;
      const dt = (t1 - t0) / 1000;
      if (dt <= 0) continue;
      if (v0 === null || v1 === null) {
        points.push([t1, null]);
        continue;
      }
      const inc = v1 < v0 ? v1 : v1 - v0;
      points.push([t1, fin(perSecond ? inc / dt : inc)]);
    }
    return { labels: s.labels, points };
  });
  const unit = perSecond && d.meta.unit !== undefined ? `${d.meta.unit}/s` : d.meta.unit;
  return metric(series, withMeta(d.meta, { type: "gauge", unit }), d.truncation);
}
export const rate = (d: MetricData): MetricData => deltas(d, true);
export const increase = (d: MetricData): MetricData => deltas(d, false);

interface Acc {
  sum: number;
  n: number;
  min: number;
  max: number;
}

export function aggregate(d: MetricData, p: P<"sum" | "avg" | "min" | "max">): MetricData {
  const groups = groupSeries(d.series, (s) => pick(s.labels, p.by), labelKey);
  const series = groups.map((g): MetricSeries => {
    const acc = new Map<number, Acc | null>();
    for (const s of g.members) {
      for (const [t, v] of s.points) {
        if (!acc.has(t)) acc.set(t, null);
        if (v === null) continue;
        const a = acc.get(t) ?? { sum: 0, n: 0, min: Infinity, max: -Infinity };
        a.sum += v;
        a.n++;
        if (v < a.min) a.min = v;
        if (v > a.max) a.max = v;
        acc.set(t, a);
      }
    }
    const out = new Map<number, number | null>();
    for (const [t, a] of acc) {
      out.set(
        t,
        a === null
          ? null
          : fin(
              p.op === "sum"
                ? a.sum
                : p.op === "avg"
                  ? a.sum / a.n
                  : p.op === "min"
                    ? a.min
                    : a.max,
            ),
      );
    }
    return { labels: g.labels, points: pointsOf(out) };
  });
  const lostLe = d.meta.type === "histogram" && !p.by.includes("le");
  return metric(series, withMeta(d.meta, { type: lostLe ? "unknown" : d.meta.type }), d.truncation);
}

/**
 * `le` text to a number. "+Inf"/"Inf" (any case) is Infinity. Anything else that is not a plain decimal number
 * (e.g. "-Inf", "NaN", "") yields NaN and the series is ignored by histogram_quantile.
 */
function parseLe(s: string): number {
  const lower = s.toLowerCase();
  if (lower === "+inf" || lower === "inf") return Infinity;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return NaN;
  return Number(s);
}

/** Prometheus bucketQuantile on ascending `[le, cumulativeCount]`; null when not computable. */
function bucketQuantile(buckets: Array<[number, number]>, q: number): number | null {
  if (buckets.length < 2) return null;
  if ((buckets[buckets.length - 1] as [number, number])[0] !== Infinity) return null;
  let run = 0;
  const b = buckets.map(([le, c]): [number, number] => {
    run = Math.max(run, c);
    return [le, run];
  });
  const total = (b[b.length - 1] as [number, number])[1];
  if (total <= 0) return null;
  const rank = q * total;
  let i = 0;
  while (i < b.length && (b[i] as [number, number])[1] < rank) i++;
  if (i >= b.length) return null;
  const [upper, count] = b[i] as [number, number];
  if (upper === Infinity) return (b[b.length - 2] as [number, number])[0];
  const prev = i === 0 ? 0 : (b[i - 1] as [number, number])[1];
  let lower = i === 0 ? (upper > 0 ? 0 : upper) : (b[i - 1] as [number, number])[0];
  if (i === 0 && upper <= 0) return upper;
  if (count === prev) return lower;
  lower = Math.min(lower, upper);
  return lower + ((upper - lower) * (rank - prev)) / (count - prev);
}

export function histogramQuantile(d: MetricData, p: P<"histogram_quantile">): MetricData {
  const keyOf = (s: MetricSeries): Labels =>
    p.by !== undefined
      ? pick(s.labels, p.by)
      : nullProtoRecord(
          Object.keys(s.labels)
            .filter((k) => k !== "le" && k !== "__name__")
            .map((k): [string, string] => [k, lab(s.labels, k)]),
        );
  const usable = d.series.filter((s) => !Number.isNaN(parseLe(lab(s.labels, "le"))));
  const groups = groupSeries(usable, keyOf, labelKey);
  const series = groups.map((g): MetricSeries => {
    const perTs = new Map<number, Map<number, number>>();
    const partial = new Set<number>(); // timestamps with a null in any bucket (D-40)
    for (const s of g.members) {
      const le = parseLe(lab(s.labels, "le"));
      for (const [t, v] of s.points) {
        let m = perTs.get(t);
        if (m === undefined) {
          m = new Map();
          perTs.set(t, m);
        }
        if (v === null) partial.add(t);
        else m.set(le, (m.get(le) ?? 0) + v);
      }
    }
    const out = new Map<number, number | null>();
    for (const [t, m] of perTs) {
      if (partial.has(t)) {
        out.set(t, null);
        continue;
      }
      const buckets = [...m.entries()].sort((a, b) => a[0] - b[0]);
      const v = bucketQuantile(buckets, p.q);
      out.set(t, v === null ? null : fin(v));
    }
    return { labels: g.labels, points: pointsOf(out) };
  });
  return metric(series, withMeta(d.meta, { type: "gauge" }), d.truncation);
}

export function percentile(d: MetricData, p: P<"percentile">): MetricData {
  const stepMs = p.step === undefined ? undefined : parseDuration(p.step);
  const groups = groupSeries(d.series, (s) => pick(s.labels, p.by ?? []), labelKey);
  const series = groups.map((g): MetricSeries => {
    const points: MetricPoint[] = [];
    if (stepMs === undefined) {
      let last = -Infinity;
      const vals: number[] = [];
      for (const s of g.members)
        for (const [t, v] of s.points) {
          if (t > last) last = t;
          if (v !== null) vals.push(v);
        }
      if (last !== -Infinity) {
        vals.sort((a, b) => a - b);
        points.push([last, vals.length === 0 ? null : fin(quantile7(vals, p.q))]);
      }
    } else {
      const buckets = new Map<number, number[]>();
      for (const s of g.members)
        for (const [t, v] of s.points) {
          if (v === null) continue;
          const b = bucketStart(t, stepMs);
          const arr = buckets.get(b);
          if (arr === undefined) buckets.set(b, [v]);
          else arr.push(v);
        }
      for (const [b, vals] of [...buckets.entries()].sort((x, y) => x[0] - y[0])) {
        vals.sort((x, y) => x - y);
        points.push([b, fin(quantile7(vals, p.q))]);
      }
    }
    return { labels: g.labels, points };
  });
  return metric(series, withMeta(d.meta, { type: "gauge", step: stepMs }), d.truncation);
}

export function topk(d: MetricData, p: P<"topk" | "bottomk">): MetricData {
  const top = p.op === "topk";
  const scored = d.series.map((s) => {
    const vals = s.points.map((pt) => pt[1]).filter((v): v is number => v !== null);
    let score: number | null = null;
    if (vals.length > 0) {
      let mx = -Infinity;
      for (const v of vals) if (v > mx) mx = v;
      score =
        p.by === "max"
          ? mx
          : p.by === "last"
            ? (vals[vals.length - 1] as number)
            : vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    return { s, score, key: labelKey(s.labels) };
  });
  // D-41: series without any non-null point carry no ranking signal and are excluded.
  const ranked = scored.filter((x): x is typeof x & { score: number } => x.score !== null);
  ranked.sort((a, b) => {
    if (a.score !== b.score) return top ? b.score - a.score : a.score - b.score;
    return cmp(a.key, b.key);
  });
  return metric(
    ranked.slice(0, p.k).map((x) => x.s),
    d.meta,
    d.truncation,
  );
}

export function resample(d: MetricData, p: P<"resample">): MetricData {
  const stepMs = parseDuration(p.step);
  const series = d.series.map((s): MetricSeries => {
    const acc = new Map<number, [number, number]>();
    for (const [t, v] of s.points) {
      if (v === null) continue;
      const b = bucketStart(t, stepMs);
      const a = acc.get(b);
      if (a === undefined) acc.set(b, [v, 1]);
      else {
        a[0] += v;
        a[1]++;
      }
    }
    const points = [...acc.entries()]
      .sort((x, y) => x[0] - y[0])
      .map(([b, [sum, n]]): MetricPoint => [b, fin(sum / n)]);
    return { labels: s.labels, points };
  });
  return metric(series, withMeta(d.meta, { step: stepMs }), d.truncation);
}

export function windowMetric(d: MetricData, p: P<"window">): MetricData {
  const start = parseTimeExpr(p.start, null);
  const end = parseTimeExpr(p.end, null);
  const series = d.series.map((s) => ({
    labels: s.labels,
    points: s.points.filter(([t]) => t >= start && t < end),
  }));
  return metric(series, d.meta, d.truncation);
}

export function bucketize(d: MetricData, p: P<"bucketize">): MetricData {
  const n = p.buckets ?? 20;
  let min = Infinity;
  let max = -Infinity;
  const perTs = new Map<number, number[]>();
  for (const s of d.series)
    for (const [t, v] of s.points) {
      let arr = perTs.get(t);
      if (arr === undefined) {
        arr = [];
        perTs.set(t, arr);
      }
      if (v === null || !Number.isFinite(v)) continue; // NaN / ±Infinity are skipped (Q05)
      arr.push(v);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  const meta = withMeta(d.meta, { type: "histogram", unit: "count" });
  if (min === Infinity) return metric([], meta, d.truncation);
  const log = p.scale === "log" && min > 0;
  const bounds: number[] = [];
  for (let i = 1; i <= n; i++) {
    const b = i === n ? max : log ? min * Math.pow(max / min, i / n) : min + ((max - min) * i) / n;
    // The larger of the raw float and the printed (12 significant digits) bound, so a value equal to the label is
    // counted (1000^(1/3) = 9.999999999999998 prints as 10) and no value the raw bound counted is lost.
    bounds.push(i === n ? max : Math.min(Math.max(b, roundSig(b, 12)), max));
  }
  // Dedup on the rounded text, keeping the last duplicate (its bound is the largest, so counts stay cumulative).
  const texts: Array<{ text: string; bound: number }> = [];
  for (const b of bounds) {
    const text = boundText(b);
    const last = texts[texts.length - 1];
    if (last !== undefined && last.text === text) last.bound = b;
    else texts.push({ text, bound: b });
  }
  const tsList = [...perTs.keys()].sort((a, b) => a - b);
  const series: MetricSeries[] = texts.map(({ text, bound }) => ({
    labels: { le: text },
    points: tsList.map((t): MetricPoint => [
      t,
      (perTs.get(t) as number[]).filter((v) => v <= bound).length,
    ]),
  }));
  series.push({
    labels: { le: "+Inf" },
    points: tsList.map((t): MetricPoint => [t, (perTs.get(t) as number[]).length]),
  });
  return metric(series, meta, d.truncation);
}

export function filterMetric(
  d: MetricData,
  p: { label: string; operator: string },
  test: (v: string) => boolean,
): MetricData {
  return metric(
    d.series.filter((s) => test(lab(s.labels, p.label))),
    d.meta,
    d.truncation,
  );
}
