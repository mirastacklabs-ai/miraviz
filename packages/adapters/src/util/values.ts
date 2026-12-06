import { MiravizError, nullProtoRecord } from "@miraviz/core";
import type { Labels } from "@miraviz/core";

const NONFINITE = /^[+-]?(inf|infinity|nan)$/i;

/** Sample value → number, or null for NaN, ±Inf, null and empty text (contracts §2). Throws E_PARSE on
 *  anything else that is not numeric. */
export function sampleValue(v: unknown, what = "value"): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const t = v.trim();
    if (t === "" || NONFINITE.test(t)) return null;
    const n = Number(t);
    if (!Number.isNaN(n)) return Number.isFinite(n) ? n : null;
  }
  throw new MiravizError("E_PARSE", `${what} is not a number`);
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A JSON object of scalar label values → sorted null-prototype Labels. Throws E_PARSE. */
export function toLabels(v: unknown, what = "metric"): Labels {
  if (!isObject(v)) throw new MiravizError("E_PARSE", `${what} must be an object of labels`);
  const entries: Array<[string, string]> = [];
  for (const k of Object.keys(v)) {
    const x = v[k];
    if (typeof x === "string") entries.push([k, x]);
    else if (typeof x === "number" || typeof x === "boolean") entries.push([k, String(x)]);
    else throw new MiravizError("E_PARSE", `${what} label "${k}" must be a string`);
  }
  return nullProtoRecord(entries);
}
