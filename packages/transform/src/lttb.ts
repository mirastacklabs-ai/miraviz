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

function downsampleSeries(s: MetricSeries, maxPoints: number): MetricSeries {
  if (s.points.length <= maxPoints) return s;
  const segments: MetricPoint[][] = [];
  let cur: MetricPoint[] = [];
  let nulls = 0;
  let nonNull = 0;
  for (const p of s.points) {
    if (p[1] === null) {
      nulls++;
      if (cur.length > 0) segments.push(cur);
      cur = [];
      segments.push([p]);
    } else {
      nonNull++;
      cur.push(p);
    }
  }
  if (cur.length > 0) segments.push(cur);
  const budget = Math.max(maxPoints - nulls, 0);
  const points: MetricPoint[] = [];
  for (const seg of segments) {
    if (seg.length === 1 && seg[0]?.[1] === null) {
      points.push(seg[0]);
      continue;
    }
    const share = Math.max(2, Math.floor((budget * seg.length) / Math.max(nonNull, 1)));
    for (const p of lttb(seg, share)) points.push(p);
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
