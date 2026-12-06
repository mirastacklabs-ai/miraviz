import type {
  Dataset,
  Labels,
  LogData,
  MetricData,
  MetricType,
  ProfileData,
  Transform,
  TransformContext,
  TransformOutcome,
} from "@miraviz/core";
import { applyTransforms } from "../src/index.js";

export const TR = { truncated: false, hits: [] };

export function deepFreeze<T>(o: T): T {
  if (o !== null && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

export function ser(labels: Labels, vals: Array<number | null>, t0 = 0, dt = 1000) {
  return { labels, points: vals.map((v, i): [number, number | null] => [t0 + i * dt, v]) };
}

export function met(
  series: Array<{ labels: Labels; points: Array<[number, number | null]> }>,
  type: MetricType = "gauge",
  extra: { unit?: string; step?: number } = {},
): MetricData {
  return { kind: "metric", series, meta: { type, ...extra }, truncation: TR };
}

export function logs(
  entries: Array<{ ts: number; level?: string; labels?: Labels; message?: string }>,
): LogData {
  return {
    kind: "log",
    entries: entries.map((e) => ({
      ts: e.ts,
      ...(e.level !== undefined ? { level: e.level } : {}),
      labels: e.labels ?? {},
      message: e.message ?? "m",
    })),
    truncation: TR,
  };
}

export function prof(
  samples: Array<[string[], number]>,
  unit: ProfileData["unit"] = "cpu-ns",
): ProfileData {
  return {
    kind: "profile",
    unit,
    samples: samples.map(([stack, value]) => ({ stack, value })),
    truncation: TR,
  };
}

export const CTX: TransformContext = { entries: {} };

/** Applies ops on a deep-frozen input; throws if the outcome is an error. */
export function run(input: Dataset, ops: Transform[], ctx: TransformContext = CTX) {
  const out = applyTransforms(deepFreeze(structuredClone(input)), ops, deepFreeze({ ...ctx }));
  if (!out.ok) throw new Error(`unexpected error ${out.error.code}`);
  return out.output;
}
export function runMetric(
  input: Dataset,
  ops: Transform[],
  ctx: TransformContext = CTX,
): MetricData {
  const o = run(input, ops, ctx);
  if (o.kind !== "metric") throw new Error("not metric");
  return o;
}
export function outcome(
  input: Dataset,
  ops: Transform[],
  ctx: TransformContext = CTX,
): TransformOutcome {
  return applyTransforms(deepFreeze(structuredClone(input)), ops, ctx);
}
export const vals = (s: { points: Array<[number, number | null]> }) => s.points.map((p) => p[1]);
