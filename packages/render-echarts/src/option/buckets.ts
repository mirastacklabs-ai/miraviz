import { MiravizError, labelKey, roundSig, type Labels, type MetricData } from "@miraviz/core";

export interface Bin {
  /** Upper bound as text (the first `le` seen for this bound; `+Inf` for the last). */
  le: string;
  bound: number;
}

/** De-cumulated bucket counts: `cells[bin][timeIndex]`, null where unknown. */
export interface BucketGrid {
  bins: Bin[];
  times: number[];
  cells: Array<Array<number | null>>;
}

/** C2-Q04 (D-149): at most this many grid cells (bins x distinct timestamps) are allocated; over it the chart fails with
 *  E_OUTPUT_TOO_LARGE before `cells` is built. 2 M cells is far above 100 buckets x 500 merged columns' worth of data. */
export const BUCKET_CELLS_MAX = 2_000_000;

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Numeric `le` (`+Inf`/`Inf` case-insensitive); null for anything else (the series is ignored, as in
 *  histogram_quantile). */
export function parseLe(le: string | undefined): number | null {
  if (le === undefined) return null;
  if (/^\+?inf$/i.test(le)) return Infinity;
  if (!NUM.test(le)) return null;
  const n = Number(le);
  return Number.isFinite(n) ? n : null;
}

const cmp = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** contracts §3.6 `histogram`/`heatmap`: cumulative `le` series (Prometheus convention) → per-bucket counts.
 *  Series are grouped into instances by their labels without `le` (and by input); each instance is de-cumulated per
 *  timestamp over its buckets sorted by bound (negative deltas clamp to 0; a null bucket makes itself and the next
 *  one null); instances are then summed per bucket and timestamp (null only when every contribution is null).
 *  The `+Inf` bin is dropped when it is 0 or null everywhere (D-89). Without a `+Inf` series there is no overflow bin: counts above the last bound are not invented. */
export function bucketGrid(inputs: MetricData[]): BucketGrid {
  const totals = new Map<number, Map<number, number | null>>(); // bound -> ts -> sum
  const texts = new Map<number, string>();
  const allTimes = new Set<number>();
  inputs.forEach((data, k) => {
    const groups = new Map<string, Map<number, Map<number, number | null>>>(); // key -> bound -> ts -> v
    for (const s of data.series) {
      const bound = parseLe(s.labels["le"]);
      if (bound === null) continue;
      const rest: Labels = {};
      for (const [name, v] of Object.entries(s.labels)) if (name !== "le") rest[name] = v;
      const key = `${k}\u0000${labelKey(rest)}`;
      let byBound = groups.get(key);
      if (byBound === undefined) groups.set(key, (byBound = new Map()));
      let byTs = byBound.get(bound);
      if (byTs === undefined) byBound.set(bound, (byTs = new Map()));
      if (!texts.has(bound))
        texts.set(bound, bound === Infinity ? "+Inf" : (s.labels["le"] as string));
      for (const [ts, v] of s.points) {
        allTimes.add(ts);
        const cur = byTs.get(ts);
        byTs.set(ts, v === null ? (cur ?? null) : (cur ?? 0) + v);
      }
    }
    for (const key of [...groups.keys()].sort()) {
      const byBound = groups.get(key) as Map<number, Map<number, number | null>>;
      const bounds = [...byBound.keys()].sort(cmp);
      const times = new Set<number>();
      for (const m of byBound.values()) for (const ts of m.keys()) times.add(ts);
      for (const ts of [...times].sort(cmp)) {
        let prev: number | null = 0;
        for (const b of bounds) {
          const v = (byBound.get(b) as Map<number, number | null>).get(ts) ?? null;
          const raw: number | null = v === null || prev === null ? null : v - prev;
          const delta = raw === null || raw < 0 ? null : raw; // a decrease (counter reset) is unknown, not 0 (Q04)
          prev = v;
          let t = totals.get(b);
          if (t === undefined) totals.set(b, (t = new Map()));
          const cur = t.get(ts);
          t.set(ts, delta === null ? (cur ?? null) : (cur ?? 0) + delta);
        }
      }
    }
  });
  const times = [...allTimes].sort(cmp);
  let bounds = [...totals.keys()].sort(cmp);
  const inf = totals.get(Infinity);
  if (inf !== undefined && ![...inf.values()].some((v) => v !== null && v > 0)) {
    bounds = bounds.filter((b) => b !== Infinity);
  }
  if (bounds.length * times.length > BUCKET_CELLS_MAX) {
    throw new MiravizError(
      "E_OUTPUT_TOO_LARGE",
      `histogram data has ${bounds.length} buckets x ${times.length} timestamps (more than ${BUCKET_CELLS_MAX} cells)`,
      { suggestion: "narrow the range, aggregate in the query or use a bucketize transform" },
    );
  }
  return {
    bins: bounds.map((bound) => ({ le: texts.get(bound) as string, bound })),
    times,
    cells: bounds.map((b) =>
      times.map((ts) => {
        const v = (totals.get(b) as Map<number, number | null>).get(ts);
        return v === undefined || v === null ? null : roundSig(v, 12);
      }),
    ),
  };
}
