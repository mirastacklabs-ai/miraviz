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

/** Applies `seriesName` to a set of series. */
export function seriesNames(series: MetricSeries[], color?: string): string[] {
  // A label "differs across the series" (§3.6) only when every series carries it, with more than one value;
  // a label present on just some series would name the others "".
  const values = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const s of series) {
    for (const k of Object.keys(s.labels)) {
      if (!values.has(k)) values.set(k, new Set());
      (values.get(k) as Set<string>).add(s.labels[k] as string);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const varying = [...values.entries()]
    .filter(([k, set]) => set.size > 1 && counts.get(k) === series.length)
    .map(([k]) => k)
    .sort();
  const names = new Set(series.map((s) => s.labels["__name__"]));
  const only = names.size === 1 ? [...names][0] : undefined;
  const ctx: { color?: string; varying: string[]; metricName?: string } = { varying };
  if (color !== undefined) ctx.color = color;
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

/** §11 "Untrusted text": strip ESC sequences, controls and bidi overrides, collapse whitespace, cut to `max`. */
export function sanitizeText(s: string, max: number): string {
  const clean = s
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESC_ANY, "")
    .replace(CONTROLS, "")
    .replace(BIDI, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  if (max <= 0) return "";
  let cut = clean.slice(0, max - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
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
