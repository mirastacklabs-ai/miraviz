// LTTB downsampling (contracts §3.7, §5.3). Deterministic: ties pick the first candidate.
import {
  LTTB_MAX_POINTS,
  type Chart,
  type MetricPoint,
  type MetricSeries,
  type PanelDataset,
} from "@miraviz/core";

const TIME_AXIS_CHARTS: ReadonlySet<Chart> = new Set<Chart>([
  "line",
  "area",
  "area-stacked",
  "bar",
  "bar-stacked",
  "line-dual-axis",
]);

/** Largest-Triangle-Three-Buckets. Keeps the first and last points; a null value counts as 0 for the area. */
export function lttb(points: MetricPoint[], threshold: number): MetricPoint[] {
  const n = points.length;
  if (n === 0) return [];
  const t = Math.floor(threshold);
  if (t >= n || n <= 2) return points.slice();
  if (t < 3)
    return t <= 1
      ? [points[0] as MetricPoint]
      : [points[0] as MetricPoint, points[n - 1] as MetricPoint];
  const y = (p: MetricPoint): number => p[1] ?? 0;
  const out: MetricPoint[] = [points[0] as MetricPoint];
  const every = (n - 2) / (t - 2);
  let a = 0;
  for (let i = 0; i < t - 2; i++) {
    const nextStart = Math.floor((i + 1) * every) + 1;
    const nextEnd = Math.min(Math.floor((i + 2) * every) + 1, n);
    let avgX = 0;
    let avgY = 0;
    for (let j = nextStart; j < nextEnd; j++) {
      avgX += (points[j] as MetricPoint)[0];
      avgY += y(points[j] as MetricPoint);
    }
    const cnt = Math.max(nextEnd - nextStart, 1);
    avgX /= cnt;
    avgY /= cnt;
    const start = Math.floor(i * every) + 1;
    const end = Math.floor((i + 1) * every) + 1;
    const pa = points[a] as MetricPoint;
    let best = -1;
    let bestIdx = start;
    for (let j = start; j < end; j++) {
      const pj = points[j] as MetricPoint;
      const area = Math.abs((pa[0] - avgX) * (y(pj) - y(pa)) - (pa[0] - pj[0]) * (avgY - y(pa)));
      if (area > best) {
        best = area;
        bestIdx = j;
      }
    }
    out.push(points[bestIdx] as MetricPoint);
    a = bestIdx;
  }
  out.push(points[n - 1] as MetricPoint);
  return out;
}

/**
 * Hard cap: the output never exceeds `maxPoints`. A run of consecutive null points collapses to its first null (the
 * gap is preserved). If those nulls alone would use more than half the budget, an evenly spread subset is kept
 * (dropped nulls no longer split their neighbours). Each non-null segment then gets a share of the remaining budget:
 * minimum 2 points, 1 when segments outnumber half the budget, and when they outnumber the budget only an evenly
 * spread subset of segments keeps (their first point).
 */
function downsampleSeries(s: MetricSeries, maxPoints: number): MetricSeries {
  if (s.points.length <= maxPoints) return s;
  // 1. collapse null runs
  const items: MetricPoint[] = [];
  const nullAt: number[] = []; // indices into `items` that are collapsed nulls
  let prevNull = false;
  for (const p of s.points) {
    if (p[1] === null) {
      if (!prevNull) {
        nullAt.push(items.length);
        items.push(p);
      }
      prevNull = true;
    } else {
      items.push(p);
      prevNull = false;
    }
  }
  // 2. cap the nulls at half the budget
  const nullCap = Math.floor(maxPoints / 2);
  const keepNull = new Set<number>(nullAt);
  if (nullAt.length > nullCap) {
    keepNull.clear();
    for (let i = 0; i < nullCap; i++)
      keepNull.add(nullAt[Math.floor((i * nullAt.length) / nullCap)] as number);
  }
  // 3. segments of non-null points; kept nulls split, dropped nulls are skipped
  const nullSet = new Set<number>(nullAt);
  const segments: MetricPoint[][] = [];
  const order: Array<MetricPoint | number> = []; // MetricPoint = kept null, number = segment index
  let cur: MetricPoint[] = [];
  const flush = (): void => {
    if (cur.length > 0) {
      order.push(segments.length);
      segments.push(cur);
      cur = [];
    }
  };
  items.forEach((p, idx) => {
    const pt = p;
    if (nullSet.has(idx)) {
      if (keepNull.has(idx)) {
        flush();
        order.push(pt);
      }
    } else cur.push(pt);
  });
  flush();
  const budget = maxPoints - keepNull.size;
  const total = segments.reduce((n, g) => n + g.length, 0);
  const shares = new Array<number>(segments.length).fill(0);
  if (total <= budget) segments.forEach((g, i) => (shares[i] = g.length));
  else if (segments.length > budget) {
    for (let i = 0; i < budget; i++) shares[Math.floor((i * segments.length) / budget)] = 1;
  } else {
    const min = segments.length * 2 <= budget ? 2 : 1;
    const rem = budget - segments.length * min;
    segments.forEach((g, i) => {
      shares[i] = Math.min(g.length, min + Math.floor((rem * g.length) / total));
    });
  }
  const points: MetricPoint[] = [];
  for (const o of order) {
    if (typeof o === "number") {
      const share = shares[o] as number;
      if (share > 0) for (const p of lttb(segments[o] as MetricPoint[], share)) points.push(p);
    } else points.push(o);
  }
  return { labels: s.labels, points };
}

/** Downsamples every metric series above `maxPoints` on a time-axis chart; anything else is returned unchanged. */
export function downsample(
  d: PanelDataset,
  chart: Chart,
  maxPoints: number = LTTB_MAX_POINTS,
): PanelDataset {
  if (d.kind !== "metric" || !TIME_AXIS_CHARTS.has(chart)) return d;
  if (!d.series.some((s) => s.points.length > maxPoints)) return d;
  return { ...d, series: d.series.map((s) => downsampleSeries(s, maxPoints)) };
}
