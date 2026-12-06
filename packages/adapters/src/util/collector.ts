import { labelKey } from "@miraviz/core";
import type {
  FetchLimits,
  Labels,
  LimitName,
  MetricPoint,
  MetricSeries,
  Truncation,
} from "@miraviz/core";

/** Accumulates one series' points with bounded memory: keeps the latest `max` unique-ts points. */
export class SeriesBuilder {
  points: MetricPoint[] = [];
  private sorted = true;
  hit = false;

  constructor(
    readonly labels: Labels,
    private readonly max: number,
  ) {}

  push(ts: number, value: number | null): void {
    const pts = this.points;
    const last = pts[pts.length - 1];
    if (last !== undefined) {
      if (ts === last[0]) {
        last[1] = value; // later wins
        return;
      }
      if (ts < last[0]) this.sorted = false;
    }
    pts.push([ts, value]);
    if (pts.length > 2 * this.max + 16) this.trim();
  }

  private normalize(): void {
    if (!this.sorted) {
      // Array.prototype.sort is stable, so equal timestamps keep input order and the last one wins below.
      this.points.sort((a, b) => a[0] - b[0]);
      const out: MetricPoint[] = [];
      for (const p of this.points) {
        const prev = out[out.length - 1];
        if (prev !== undefined && prev[0] === p[0]) prev[1] = p[1];
        else out.push(p);
      }
      this.points = out;
      this.sorted = true;
    }
  }

  private trim(): void {
    this.normalize();
    if (this.points.length > this.max) {
      this.points = this.points.slice(this.points.length - this.max);
      this.hit = true;
    }
  }

  finish(): MetricPoint[] {
    this.trim();
    return this.points;
  }
}

/** Collects series keyed by canonical label string and applies the §2 truncation rules:
 *  first `maxSeries` series in input order (then sorted canonically), latest `maxPointsPerSeries` points. */
export class MetricCollector {
  private readonly map = new Map<string, SeriesBuilder>();
  private overflow = false;

  constructor(private readonly limits: FetchLimits) {}

  /** The builder for `labels`, or null when the series cap is already reached. */
  series(labels: Labels): SeriesBuilder | null {
    const key = labelKey(labels);
    const existing = this.map.get(key);
    if (existing !== undefined) return existing;
    if (this.map.size >= this.limits.maxSeries) {
      this.overflow = true;
      return null;
    }
    const b = new SeriesBuilder(labels, this.limits.maxPointsPerSeries);
    this.map.set(key, b);
    return b;
  }

  finish(): { series: MetricSeries[]; truncation: Truncation } {
    const hits: Truncation["hits"] = [];
    if (this.overflow) hits.push({ limit: "maxSeries", max: this.limits.maxSeries });
    const keys = [...this.map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const series: MetricSeries[] = [];
    let pointsHit = false;
    for (const k of keys) {
      const b = this.map.get(k) as SeriesBuilder;
      const points = b.finish();
      if (b.hit) pointsHit = true;
      series.push({ labels: b.labels, points });
    }
    if (pointsHit) hits.push({ limit: "maxPointsPerSeries", max: this.limits.maxPointsPerSeries });
    return { series, truncation: makeTruncation(hits) };
  }
}

export function makeTruncation(hits: Truncation["hits"]): Truncation {
  const byLimit = new Map<LimitName, number>();
  for (const h of hits) if (!byLimit.has(h.limit)) byLimit.set(h.limit, h.max);
  const sorted = [...byLimit.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([limit, max]) => ({ limit, max }));
  return { truncated: sorted.length > 0, hits: sorted };
}
