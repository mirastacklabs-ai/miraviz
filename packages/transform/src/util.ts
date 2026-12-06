// Shared helpers for the transform ops (contracts §3.7, §11).
import {
  MiravizError,
  formatNumber,
  nullProtoRecord,
  roundSig,
  type Labels,
  type LogData,
  type MetricData,
  type MetricMeta,
  type MetricPoint,
  type MetricSeries,
  type PanelDataset,
  type ProfileData,
  type Truncation,
} from "@miraviz/core";

/** A missing label reads as "" (§3.7). Own-property read, safe for `__proto__`. */
export function lab(labels: Labels, name: string): string {
  return Object.hasOwn(labels, name) ? (labels[name] as string) : "";
}

/** Labels object with the given names only (sorted, null-prototype); missing names read as "". */
export function pick(labels: Labels, names: readonly string[]): Labels {
  return nullProtoRecord(names.map((n): [string, string] => [n, lab(labels, n)]));
}

export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function kindError(op: string, kind: string): MiravizError {
  return new MiravizError("E_TRANSFORM_KIND", `${op} does not apply to ${kind} data`);
}

export function asMetric(op: string, d: PanelDataset): MetricData {
  if (d.kind !== "metric") throw kindError(op, d.kind);
  return d;
}
export function asLog(op: string, d: PanelDataset): LogData {
  if (d.kind !== "log") throw kindError(op, d.kind);
  return d;
}
export function asProfile(op: string, d: PanelDataset): ProfileData {
  if (d.kind !== "profile") throw kindError(op, d.kind);
  return d;
}

export function metric(
  series: MetricSeries[],
  meta: MetricMeta,
  truncation: Truncation,
): MetricData {
  return { kind: "metric", series, meta, truncation };
}

/** `meta` with the given overrides; `unit`/`step` of `undefined` remove the field. */
export function withMeta(
  meta: MetricMeta,
  over: { type?: MetricMeta["type"]; unit?: string | undefined; step?: number | undefined },
): MetricMeta {
  const out: MetricMeta = { type: over.type ?? meta.type };
  const unit = "unit" in over ? over.unit : meta.unit;
  const step = "step" in over ? over.step : meta.step;
  if (unit !== undefined) out.unit = unit;
  if (step !== undefined) out.step = step;
  return out;
}

/** Finite numbers only: anything else is a null point value. */
export function fin(x: number): number | null {
  return Number.isFinite(x) ? x : null;
}

/** Epoch-aligned bucket start. */
export function bucketStart(ts: number, stepMs: number): number {
  return Math.floor(ts / stepMs) * stepMs;
}

/** Quantile type 7 (linear interpolation between closest ranks) of an ascending-sorted, non-empty array. */
export function quantile7(sorted: readonly number[], q: number): number {
  const h = (sorted.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, sorted.length - 1);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (h - lo);
}

/** §11 number text for a bucket bound: 12 significant digits, never exponent notation. */
export function boundText(n: number): string {
  const v = roundSig(n, 12);
  const s = String(v);
  return s.includes("e") ? formatNumber(v, 20) : s;
}

/** Groups series by canonical key, keeping each group's first-seen order; groups are returned sorted by key. */
export function groupSeries(
  series: readonly MetricSeries[],
  keyOf: (s: MetricSeries) => Labels,
  keyString: (l: Labels) => string,
): Array<{ labels: Labels; members: MetricSeries[] }> {
  const map = new Map<string, { labels: Labels; members: MetricSeries[] }>();
  for (const s of series) {
    const labels = keyOf(s);
    const k = keyString(labels);
    let g = map.get(k);
    if (g === undefined) {
      g = { labels, members: [] };
      map.set(k, g);
    }
    g.members.push(s);
  }
  return [...map.entries()].sort((a, b) => cmp(a[0], b[0])).map((e) => e[1]);
}

export function pointsOf(map: Map<number, number | null>): MetricPoint[] {
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]): MetricPoint => [t, v]);
}
