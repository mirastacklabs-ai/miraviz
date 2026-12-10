// Log, trace and profile transforms (contracts §3.7).
import {
  DEFAULT_LIMITS,
  MiravizError,
  autoStep,
  countFillNotice,
  nullProtoRecord,
  labelKey,
  normalizeLevel,
  parseDuration,
  parseTimeExpr,
  roundSig,
  type Labels,
  type LogData,
  type LogEntry,
  type MetricPoint,
  type MetricSeries,
  type ProfileData,
  type ProfileDiffData,
  type ProfileDiffSample,
  type TraceData,
  type Transform,
  type TransformContext,
  type Truncation,
} from "@miraviz/core";
import { StackIndex } from "./stack-index.js";
import { bucketStart, cmp, kindError, lab, metric } from "./util.js";

type P<O extends Transform["op"]> = Extract<Transform, { op: O }>;

function entryLabel(e: LogEntry, name: string): string {
  return name === "level" ? normalizeLevel(e.level) : lab(e.labels, name);
}

export function filterLog(d: LogData, p: { label: string }, test: (v: string) => boolean): LogData {
  return {
    kind: "log",
    entries: d.entries.filter((e) => test(entryLabel(e, p.label))),
    truncation: d.truncation,
  };
}

export function windowLog(d: LogData, p: P<"window">): LogData {
  const start = parseTimeExpr(p.start, null);
  const end = parseTimeExpr(p.end, null);
  return {
    kind: "log",
    entries: d.entries.filter((e) => e.ts >= start && e.ts < end),
    truncation: d.truncation,
  };
}

export function windowTrace(d: TraceData, p: P<"window">): TraceData {
  const start = BigInt(parseTimeExpr(p.start, null)) * 1_000_000n;
  const end = BigInt(parseTimeExpr(p.end, null)) * 1_000_000n;
  return {
    kind: "trace",
    spans: d.spans.filter((s) => s.startNs >= start && s.startNs < end),
    truncation: d.truncation,
  };
}

/** D-39: zero-fill cap on groups x buckets. */
const MAX_FILL_CELLS = 5_500_000;

export function countOverTime(
  op: "count_over_time" | "group_by_level",
  d: LogData,
  by: readonly string[],
  stepText: string | undefined,
  ctx: TransformContext,
): ReturnType<typeof metric> {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of d.entries) {
    if (e.ts < lo) lo = e.ts;
    if (e.ts > hi) hi = e.ts;
  }
  const rangeMs =
    ctx.range !== undefined ? ctx.range.toMs - ctx.range.fromMs : lo <= hi ? hi - lo : 0;
  const stepMs =
    stepText !== undefined ? parseDuration(stepText) : autoStep(Math.max(rangeMs, 0), 100);
  const groups = new Map<string, { labels: Labels; counts: Map<number, number> }>();
  if (by.length === 0) groups.set(labelKey({}), { labels: {}, counts: new Map() });
  for (const e of d.entries) {
    const labels = nullProtoRecord(by.map((k): [string, string] => [k, entryLabel(e, k)]));
    const key = labelKey(labels);
    let g = groups.get(key);
    if (g === undefined) {
      g = { labels, counts: new Map() };
      groups.set(key, g);
    }
    const b = bucketStart(e.ts, stepMs);
    g.counts.set(b, (g.counts.get(b) ?? 0) + 1);
  }
  // D-39: zero-fill empty buckets between the first and last entry bucket (so lines do not bridge gaps) only when
  // buckets <= maxPointsPerSeries and groups x buckets <= MAX_FILL_CELLS. Otherwise emit sparse (unfilled) buckets;
  // no data is lost, so no truncation flag.
  const first = lo <= hi ? bucketStart(lo, stepMs) : 0;
  const last = lo <= hi ? bucketStart(hi, stepMs) : -1;
  const buckets = lo <= hi ? (last - first) / stepMs + 1 : 0;
  const limit = DEFAULT_LIMITS.maxPointsPerSeries;
  // C3 Q06: only safe-integer bucket bounds are filled, and by index, so `t + stepMs === t` can never stall the loop.
  const fill =
    lo <= hi &&
    Number.isSafeInteger(first) &&
    Number.isSafeInteger(last) &&
    buckets <= limit &&
    groups.size * buckets <= MAX_FILL_CELLS;
  // D-188: a skipped fill that leaves an empty bucket is reported as a panel notice.
  if (lo <= hi && !fill && Number.isSafeInteger(first) && Number.isSafeInteger(last)) {
    let cells = 0;
    for (const g of groups.values()) cells += g.counts.size;
    if (cells < groups.size * buckets) ctx.notice?.(countFillNotice(op));
  }
  const series = [...groups.entries()]
    .sort((a, b) => cmp(a[0], b[0]))
    .map(([, g]): MetricSeries => {
      const points: MetricPoint[] = [];
      if (fill)
        for (let i = 0; i < buckets; i++) {
          const t = first + i * stepMs;
          points.push([t, g.counts.get(t) ?? 0]);
        }
      else
        for (const [t, c] of [...g.counts.entries()].sort((a, b) => a[0] - b[0]))
          points.push([t, c]);
      return { labels: g.labels, points };
    });
  return metric(series, { type: "gauge", unit: "count", step: stepMs }, d.truncation);
}

const PROFILE_UNIT = { "cpu-ns": "nanoseconds", bytes: "bytes", count: "count" } as const;

export function frameTime(d: ProfileData, self: boolean): ReturnType<typeof metric> {
  const sums = new Map<string, number>();
  for (const s of d.samples) {
    if (s.stack.length === 0) continue;
    const frames = self ? [s.stack[s.stack.length - 1] as string] : new Set(s.stack);
    for (const f of frames) sums.set(f, (sums.get(f) ?? 0) + s.value);
  }
  const series = [...sums.entries()]
    .sort((a, b) => cmp(a[0], b[0]))
    .map(([frame, v]): MetricSeries => ({ labels: { frame }, points: [[0, roundSig(v, 12)]] }));
  return metric(series, { type: "gauge", unit: PROFILE_UNIT[d.unit] }, d.truncation);
}

function mergeTruncation(a: Truncation, b: Truncation): Truncation {
  const hits = new Map<string, number>();
  for (const h of [...a.hits, ...b.hits])
    hits.set(h.limit, Math.max(hits.get(h.limit) ?? 0, h.max));
  return {
    truncated: a.truncated || b.truncated,
    hits: [...hits.entries()]
      .sort((x, y) => cmp(x[0], y[0]))
      .map(([limit, max]) => ({ limit: limit as Truncation["hits"][number]["limit"], max })),
  };
}

export function diff(d: ProfileData, p: P<"diff">, ctx: TransformContext): ProfileDiffData {
  if (!Object.hasOwn(ctx.entries, p.baseline))
    throw new MiravizError(
      "E_UNKNOWN_DATA_REF",
      `diff baseline "${p.baseline}" is not a loaded data entry`,
    );
  const base = ctx.entries[p.baseline];
  if (base === undefined || base.kind !== "profile")
    throw kindError("diff", base?.kind ?? "missing");
  if (base.unit !== d.unit)
    throw new MiravizError(
      "E_TRANSFORM_KIND",
      `diff baseline has unit ${base.unit}, expected ${d.unit}`,
    );
  // Stacks are matched by identity of their frame sequence (StackIndex, no string keys) and shared, not copied.
  const ix = new StackIndex();
  const merged: ProfileDiffSample[] = [];
  const add = (stack: string[], v: number, side: "value" | "baseline"): void => {
    const i = ix.indexOf(stack);
    let m = merged[i];
    if (m === undefined) {
      m = { stack, value: 0, baseline: 0 };
      merged[i] = m;
    }
    m[side] += v;
  };
  let tv = 0;
  let tb = 0;
  for (const s of d.samples) {
    add(s.stack, s.value, "value");
    tv += s.value;
  }
  for (const s of base.samples) {
    add(s.stack, s.value, "baseline");
    tb += s.value;
  }
  return {
    kind: "profile-diff",
    unit: d.unit,
    samples: merged.map((m) => ({
      ...m,
      value: roundSig(m.value, 12),
      baseline: roundSig(m.baseline, 12),
    })),
    totals: { value: roundSig(tv, 12), baseline: roundSig(tb, 12) },
    truncation: mergeTruncation(d.truncation, base.truncation),
  };
}
