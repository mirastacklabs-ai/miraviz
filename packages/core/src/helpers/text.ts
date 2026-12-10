// contracts §1.4, §11: text helpers.
import type { NormalizedLevel } from "@miraviz/themes";
import type { Labels, MetricSeries } from "../contracts/index.js";

const LEVELS: Record<string, NormalizedLevel> = {
  trace: "trace",
  debug: "debug",
  dbug: "debug",
  dbg: "debug",
  info: "info",
  information: "info",
  informational: "info",
  notice: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
  err: "error",
  eror: "error",
  fatal: "fatal",
  crit: "fatal",
  critical: "fatal",
  panic: "fatal",
  alert: "fatal",
  emerg: "fatal",
  emergency: "fatal",
};

/** §3.7 level table (case-insensitive); anything else, or absent → 'unknown'. */
export function normalizeLevel(raw: string | undefined): NormalizedLevel {
  if (raw === undefined) return "unknown";
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(LEVELS, key) ? (LEVELS[key] as NormalizedLevel) : "unknown";
}

/** Canonical `{k="v",…}`: keys sorted (UTF-16 order), values JSON-escaped. */
export function labelKey(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  return `{${keys.map((k) => `${k}=${JSON.stringify(labels[k])}`).join(",")}}`;
}

/** §3.6 naming rule. `ctx.varying` = label names whose values differ across the series being named. */
export function seriesName(
  labels: Labels,
  ctx: { color?: string; varying: string[]; metricName?: string },
): string {
  if (ctx.color !== undefined) {
    const v = labels[ctx.color];
    if (v !== undefined) return v;
  }
  if (ctx.varying.length === 1) {
    return labels[ctx.varying[0] as string] ?? "";
  }
  const rest = nullProtoRecord(
    Object.keys(labels)
      .filter((k) => k !== "__name__")
      .map((k): [string, string] => [k, labels[k] as string]),
  );
  if (Object.keys(rest).length === 0) return ctx.metricName ?? labels["__name__"] ?? "{}";
  return labelKey(rest);
}

/** Label names whose values differ across the series; a label missing on a series counts as a distinct value
 *  ("absent", D-17). `absentOnSome` is true when one of the differing labels is absent on some series. */
function differingLabels(series: MetricSeries[]): { differing: string[]; absentOnSome: boolean } {
  const keys = new Set<string>();
  for (const s of series) for (const k of Object.keys(s.labels)) keys.add(k);
  const differing: string[] = [];
  let absentOnSome = false;
  for (const k of [...keys].sort()) {
    const vals = new Set(series.map((s) => (Object.hasOwn(s.labels, k) ? `v${s.labels[k]}` : "a")));
    if (vals.size > 1) {
      differing.push(k);
      if (vals.has("a")) absentOnSome = true;
    }
  }
  return { differing, absentOnSome };
}

/** The label that names the series (D-17): `color` when given, else the single label that differs across the
 *  series, else undefined (series are then named by labelKey). Renderers use it to colour by level consistently. */
export function namingLabel(series: MetricSeries[], color?: string): string | undefined {
  if (color !== undefined) return color;
  const { differing } = differingLabels(series);
  return differing.length === 1 ? differing[0] : undefined;
}

/** Applies `seriesName` to a set of series. */
export function seriesNames(series: MetricSeries[], color?: string): string[] {
  // D-17: a label missing on a series counts as a distinct value ("absent"). If the single label that differs (or
  // the color label) is absent on any series, every series is named by labelKey so names never collide or go empty.
  const { differing, absentOnSome } = differingLabels(series);
  const colorAbsent = color !== undefined && series.some((s) => !Object.hasOwn(s.labels, color));
  const names = new Set(series.map((s) => s.labels["__name__"]));
  const only = names.size === 1 ? [...names][0] : undefined;
  const forceKey = colorAbsent || (differing.length === 1 && absentOnSome);
  const ctx: { color?: string; varying: string[]; metricName?: string } = {
    varying: forceKey ? [] : differing,
  };
  if (color !== undefined && !colorAbsent) ctx.color = color;
  if (only !== undefined) ctx.metricName = only;
  return series.map((s) => seriesName(s.labels, ctx));
}

/** Smallest of {1, 2, 2.5, 5}×10^k that is ≥ n; 0 (or any n ≤ 0 or non-finite) → 1. */
export function niceCeil(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 1;
  const k = Math.floor(Math.log10(n));
  for (const e of [k - 1, k, k + 1]) {
    for (const m of [1, 2, 2.5, 5]) {
      const c = Number((m * 10 ** e).toPrecision(12));
      if (c >= n) return c;
    }
  }
  return Number((10 ** (k + 2)).toPrecision(12));
}

/* eslint-disable no-control-regex */
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]?/g;
const ESC_ANY = /\x1b[\s\S]?/gu;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/* eslint-enable no-control-regex */
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;
/** Zero-width and directional marks (U+200B-U+200F, U+2060, U+061C) and Unicode tag characters (U+E0000-U+E007F). */
const INVISIBLE = /[\u200b-\u200f\u2060\u061c\u{e0000}-\u{e007f}]/gu;

/** At most `max` UTF-16 units INCLUDING a trailing `…` (D-188): the first `max - 1` units, never ending inside a
 *  surrogate pair, then `…`. Unchanged when it fits; "" when `max <= 0`. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 0) return "";
  let cut = s.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** §11 "Untrusted text": strip ESC sequences, controls and bidi overrides, collapse whitespace, cut to `max`. */
export function sanitizeText(s: string, max: number): string {
  const clean = s
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESC_ANY, "")
    .replace(CONTROLS, "")
    .replace(BIDI, "")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
  return cutText(clean, max);
}

/** `Object.create(null)` record with keys inserted in sorted (UTF-16) order; safe for `__proto__`. */
export function nullProtoRecord<V>(entries: Iterable<[string, V]>): Record<string, V> {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = Object.create(null) as Record<string, V>;
  for (const [k, v] of sorted) {
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

const thousands = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** W_TRUNCATED advice when the only "hit" is the skipped-Zipkin-spans count (D-189): not a cap, so no query advice. */
export const SKIPPED_SPANS_ADVICE =
  "the source emitted spans without a timestamp; they were skipped";

/** Page notice for one truncation hit (D-189): `data truncated at X=Y`, or the skipped-Zipkin-spans count. */
export function truncationNotice(hit: { limit: string; max: number }): string {
  if (hit.limit === "spansWithoutTimestamp") {
    return `skipped ${hit.max} ${hit.max === 1 ? "span" : "spans"} without a timestamp`;
  }
  return `data truncated at ${hit.limit}=${hit.max}`;
}

/**
 * Panel notice for a capped log table (§6, D-76): "showing 10,000 of 100,000 lines", plus " (fetch hit a limit)" when
 * the LogData itself was truncated by a fetch limit. `null` when no row was cut.
 */
export function logTableNotice(
  t: { rows: readonly unknown[]; totalRows: number; truncated: boolean },
  fetchTruncated = false,
): string | null {
  if (!t.truncated) return null;
  return `showing ${thousands(t.rows.length)} of ${thousands(t.totalRows)} lines${fetchTruncated ? " (fetch hit a limit)" : ""}`;
}

/** Page notice for a heatmap whose timestamps were averaged into at most 500 columns (D-188). */
export function heatmapColumnsNotice(total: number, columns: number, group: number): string {
  return `${thousands(total)} timestamps averaged into ${thousands(columns)} columns of up to ${thousands(group)}`;
}

/** Page notice for a log count transform that skipped zero-filling (D-188). */
export function countFillNotice(op: "count_over_time" | "group_by_level"): string {
  return `${op}: too many buckets to zero-fill; empty buckets are not shown as 0`;
}
