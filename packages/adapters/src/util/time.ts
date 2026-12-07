import { MAX_MS, MiravizError } from "@miraviz/core";

/** C3 Q07: a metric time must be a safe integer within Date's range (the logs path's `inRange`), else E_PARSE. */
function checked(ms: number, what: string): number {
  if (Number.isSafeInteger(ms) && Math.abs(ms) <= MAX_MS) return ms;
  throw new MiravizError("E_PARSE", `${what} is out of range`);
}

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/** Epoch magnitude rule (contracts §5.1.2): < 1e11 seconds, < 1e14 ms, < 1e17 µs, else ns. → integer ms. */
// Rounding: seconds are rounded to the nearest ms (fractional seconds are a decimal approximation, e.g. 1.0005 s);
// µs and ns are floored, so a sub-millisecond remainder never moves a point into the next millisecond.
export function epochToMs(n: number): number {
  const a = Math.abs(n);
  if (a < 1e11) return Math.round(n * 1000);
  if (a < 1e14) return Math.round(n);
  if (a < 1e17) return Math.floor(n / 1000);
  return Math.floor(n / 1e6);
}

/** ISO-8601 → epoch ms; a missing zone means UTC. Null when the text is not a real date. */
export function isoToMs(s: string): number | null {
  const m = ISO.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = m[4] === undefined ? 0 : Number(m[4]);
  const mi = m[5] === undefined ? 0 : Number(m[5]);
  const sec = m[6] === undefined ? 0 : Number(m[6]);
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, "0").slice(0, 3));
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, sec, ms);
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d ||
    dt.getUTCHours() !== h ||
    dt.getUTCMinutes() !== mi ||
    dt.getUTCSeconds() !== sec
  ) {
    return null;
  }
  let offset = 0;
  const z = m[8];
  if (z !== undefined && z.toUpperCase() !== "Z") {
    const digits = z.slice(1).replace(":", "");
    const oh = Number(digits.slice(0, 2));
    const om = digits.length > 2 ? Number(digits.slice(2, 4)) : 0;
    if (oh > 23 || om > 59) return null;
    offset = (oh * 60 + om) * 60_000 * (z[0] === "-" ? -1 : 1);
  }
  return dt.getTime() - offset;
}

/** A timestamp cell or JSON field (number or string) → epoch ms. Numeric text follows the magnitude rule,
 *  anything else must be an ISO string. Throws E_PARSE. */
export function toEpochMs(v: unknown, what = "timestamp"): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new MiravizError("E_PARSE", `${what} is not finite`);
    return checked(epochToMs(v), what);
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (NUMERIC.test(t)) {
      // Integer ns beyond 2^53: keep precision.
      if (/^\d{17,}$/.test(t) && BigInt(t) >= 100000000000000000n) {
        return checked(Number(BigInt(t) / 1000000n), what);
      }
      return checked(epochToMs(Number(t)), what);
    }
    const ms = isoToMs(t);
    if (ms !== null) return checked(ms, what);
  }
  throw new MiravizError("E_PARSE", `${what} is not a valid time`);
}

/** Unix nanoseconds (decimal string or number, OTLP) → ms, floor. Throws E_PARSE, also when out of range. */
export function nanosToMs(v: unknown, what: string): number {
  let ms: number | undefined;
  try {
    if (typeof v === "string" && /^\d+$/.test(v)) ms = Number(BigInt(v) / 1000000n);
    else if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      ms = Number(BigInt(Math.trunc(v)) / 1000000n);
    }
  } catch {
    // fall through
  }
  if (ms === undefined) {
    throw new MiravizError("E_PARSE", `${what} is not a valid nanosecond timestamp`);
  }
  return checked(ms, what);
}
