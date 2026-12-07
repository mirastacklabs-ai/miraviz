// Browser-safe (no Node APIs). contracts §5.9 formatting, §11 numbers and timestamps.

/** §11: `Number(n.toPrecision(digits))`; `-0` → 0. NaN and ±Infinity throw (the model uses null). */
export function roundSig(n: number, digits: number): number {
  if (!Number.isFinite(n)) throw new RangeError(`roundSig: not a finite number: ${n}`);
  return Number(n.toPrecision(digits)) + 0;
}

/** §11: round half away from zero to `decimals`, trim trailing zeros and a trailing ".", `-0` → "0",
 *  never exponent notation. */
export function formatNumber(n: number, decimals: number): string {
  if (!Number.isFinite(n)) throw new RangeError(`formatNumber: not a finite number: ${n}`);
  const abs = Math.abs(n);
  let fixed: string;
  if (abs >= 1e15) {
    fixed = BigInt(Math.round(abs)).toString();
  } else if (String(abs).includes("e")) {
    fixed = abs.toFixed(decimals);
  } else {
    const rounded = Math.round(Number(`${abs}e${decimals}`));
    fixed = Number(`${rounded}e-${decimals}`).toFixed(decimals);
  }
  let out = fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
  if (out === "") out = "0";
  return n < 0 && out !== "0" ? `-${out}` : out;
}

/** §11 canonical JSON: keys sorted by UTF-16 code units at every level, no whitespace, `undefined` members
 *  omitted, `-0` → 0. NaN, ±Infinity and bigint throw. */
export function canonicalJson(v: unknown): string {
  const out = canon(v);
  if (out === undefined) throw new TypeError("canonicalJson: value is not serializable");
  return out;
}

function canon(v: unknown): string | undefined {
  if (v === null) return "null";
  switch (typeof v) {
    case "string":
      return JSON.stringify(v);
    case "boolean":
      return v ? "true" : "false";
    case "number":
      if (!Number.isFinite(v)) throw new TypeError(`canonicalJson: non-finite number ${v}`);
      return Object.is(v, -0) ? "0" : JSON.stringify(v);
    case "bigint":
      throw new TypeError("canonicalJson: bigint is not allowed");
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
  }
  const obj = v as { toJSON?: () => unknown };
  if (typeof obj.toJSON === "function") return canon(obj.toJSON());
  // Spreading turns holes into undefined (→ null); map alone would keep them and emit `[,1]` (C3a re-review Q06).
  if (Array.isArray(v)) return `[${[...v].map((x) => canon(x) ?? "null").join(",")}]`;
  const rec = v as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of Object.keys(rec).sort()) {
    const s = canon(rec[k]);
    if (s !== undefined) parts.push(`${JSON.stringify(k)}:${s}`);
  }
  return `{${parts.join(",")}}`;
}

// ---------- formatValue ----------

const round3 = (x: number): number => Number(x.toPrecision(3));

/** 3 significant digits as plain fixed-point text (never exponent notation). */
function fmt3(x: number): string {
  const n = round3(x);
  const text = String(n);
  if (!text.includes("e")) return text;
  const abs = Math.abs(n);
  if (abs >= 1) return BigInt(n).toString();
  const decimals = Math.min(100, 2 - Math.floor(Math.log10(abs)));
  return n.toFixed(decimals).replace(/0+$/, "").replace(/\.$/, "");
}

interface Step {
  suffix: string;
  /** Ratio to the next step up (Infinity for the last). */
  next: number;
}

function scaled(abs: number, steps: Step[]): string {
  let v = abs;
  let i = 0;
  // Carry when the value reaches the next unit, or only rounds up to it at 3 digits (59.96 s -> 1 min).
  // In the second case the quotient is just below 1 (0.999), so it is clamped to 1.
  while (i < steps.length - 1) {
    const next = (steps[i] as Step).next;
    if (v < next && round3(v) < next) break;
    v = Math.max(v / next, 1);
    i++;
  }
  return `${fmt3(v)}${(steps[i] as Step).suffix}`;
}

const TIME_STEPS: Step[] = [
  { suffix: " ns", next: 1000 },
  { suffix: " µs", next: 1000 },
  { suffix: " ms", next: 1000 },
  { suffix: " s", next: 60 },
  { suffix: " min", next: 60 },
  { suffix: " h", next: Infinity },
];
const TIME_TO_NS: Record<string, number> = {
  nanoseconds: 1,
  microseconds: 1e3,
  milliseconds: 1e6,
  seconds: 1e9,
};
const TIME_SHORT: Record<string, string> = {
  nanoseconds: "ns",
  microseconds: "µs",
  milliseconds: "ms",
  seconds: "s",
};
const IEC_STEPS = (unit: string): Step[] =>
  ["B", "KiB", "MiB", "GiB", "TiB"].map((s, i, a) => ({
    suffix: ` ${s}${unit}`,
    next: i === a.length - 1 ? Infinity : 1024,
  }));
const BIT_STEPS: Step[] = ["bit/s", "kbit/s", "Mbit/s", "Gbit/s", "Tbit/s"].map((s, i, a) => ({
  suffix: ` ${s}`,
  next: i === a.length - 1 ? Infinity : 1000,
}));
const SI_STEPS = (tail: string): Step[] =>
  ["", "k", "M", "G", "T"].map((s, i, a) => ({
    suffix: `${s}${tail}`,
    next: i === a.length - 1 ? Infinity : 1000,
  }));

/** §5.9: null → "–"; time units auto-scale; bytes IEC; percent/ratio; SI suffixes otherwise;
 *  values print with 3 significant digits, trailing zeros trimmed. */
export function formatValue(v: number | null, unit?: string): string {
  if (v === null || !Number.isFinite(v)) return "–";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  const body = ((): string => {
    if (unit !== undefined && Object.hasOwn(TIME_TO_NS, unit)) {
      return abs === 0
        ? `0 ${TIME_SHORT[unit]}`
        : scaled(abs * (TIME_TO_NS[unit] as number), TIME_STEPS);
    }
    switch (unit) {
      case "bytes":
        return scaled(abs, IEC_STEPS(""));
      case "bytes/s":
        return scaled(abs, IEC_STEPS("/s"));
      case "bits/s":
        return scaled(abs, BIT_STEPS);
      case "percent":
        return `${fmt3(abs)}%`;
      case "ratio":
        return `${fmt3(abs * 100)}%`;
      case undefined:
      case "":
      case "count":
        return scaled(abs, SI_STEPS(""));
      default:
        return `${scaled(abs, SI_STEPS(""))} ${unit}`;
    }
  })();
  return `${sign}${body}`;
}

// ---------- formatTime ----------

const pad = (n: number, w: number): string => String(n).padStart(w, "0");

/** UTC display (§11): ms `YYYY-MM-DD HH:mm:ss.SSS`, s `YYYY-MM-DD HH:mm:ss`, min `MM-DD HH:mm`, day `YYYY-MM-DD`. */
export function formatTime(tsMs: number, precision: "ms" | "s" | "min" | "day"): string {
  if (!Number.isFinite(tsMs)) throw new RangeError(`formatTime: not a finite number: ${tsMs}`);
  const d = new Date(tsMs);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
  const hm = `${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}`;
  switch (precision) {
    case "day":
      return date;
    case "min":
      return `${date.slice(5)} ${hm}`;
    case "s":
      return `${date} ${hm}:${pad(d.getUTCSeconds(), 2)}`;
    case "ms":
      return `${date} ${hm}:${pad(d.getUTCSeconds(), 2)}.${pad(d.getUTCMilliseconds(), 3)}`;
  }
}
