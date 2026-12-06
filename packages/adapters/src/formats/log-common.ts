// Helpers shared by the log adapters. Kept private (not in util/*) because they carry behaviour the shared ones
// lack: `epochToMs` floors ms (util/time rounds), `parseLogTime` range-checks and parses ns digits via BigInt
// and never throws, `keyWatcher`, `topLevelKeys`/`startsWithObject` are tolerant head scans.
import { MAX_MS, MiravizError, canonicalJson, nullProtoRecord } from "@miraviz/core";
import type { Labels, LimitName, LogData, LogEntry } from "@miraviz/core";

/** One scalar of a flattened record. */
export type Scalar = string | number | boolean;

/** §5.1.2 epoch magnitude: < 1e11 s, < 1e14 ms, < 1e17 µs, else ns. Returns integer epoch ms. */
export function epochToMs(n: number): number {
  const a = Math.abs(n);
  if (a < 1e11) return Math.round(n * 1000);
  if (a < 1e14) return Math.floor(n);
  if (a < 1e17) return Math.floor(n / 1e3);
  return Math.floor(n / 1e6);
}

/** A ts that is not a safe integer or lies beyond Date's range is not a usable time. */
export function inRange(ms: number): number | undefined {
  return Number.isSafeInteger(ms) && Math.abs(ms) <= MAX_MS ? ms : undefined;
}

/** Digit-only string of >= 17 digits: exact BigInt division (same rule, no double rounding). */
function bigDigitsToMs(s: string): number | undefined {
  const n = BigInt(s);
  const a = n < 0n ? -n : n;
  const d = a < 100000000000000000n ? 1000n : 1000000n; // < 1e17 → µs, else ns
  let q = n / d;
  if (n < 0n && q * d !== n) q -= 1n; // floor
  const ms = Number(q);
  return Number.isFinite(ms) ? inRange(ms) : undefined;
}

const HAS_ZONE = /(?:Z|[+-]\d\d(?::?\d\d)?)$/i;
const ISO_LIKE = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?)?/;

/** Number (epoch magnitude rule), digits-only string (same), or ISO-8601 string (missing zone = UTC).
 *  Returns integer epoch ms, or undefined when the value is not a usable time. */
export function parseLogTime(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? inRange(epochToMs(v)) : undefined;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (/^-?\d{17,}$/.test(s)) return bigDigitsToMs(s);
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return inRange(epochToMs(Number(s)));
  if (!ISO_LIKE.test(s)) return undefined;
  let iso = s.replace(/^(\d{4}-\d\d-\d\d) /, "$1T").replace(",", ".");
  const hasTime = iso.includes("T");
  if (hasTime && !HAS_ZONE.test(iso)) iso += "Z";
  // eslint-disable-next-line no-restricted-properties -- zone-safe: the text is zone-checked or suffixed with Z above
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : inRange(Math.floor(ms));
}

export { isObject } from "../util/values.js";
import { isObject } from "../util/values.js";

/** Scalar → string; anything else → canonical JSON. */
export function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null || v === undefined) return "";
  try {
    return canonicalJson(v);
  } catch {
    return "";
  }
}

/** Flattens nested objects with dots into `out`; keeps scalars only (arrays and nulls are dropped).
 *  A Map, so keys such as `__proto__` are plain data. A one-element array of a scalar is also reported in
 *  `singles` (never in `out`), so callers can read it as a message or level without making it a label. */
export function flatten(
  obj: Record<string, unknown>,
  out: Map<string, Scalar> = new Map(),
  prefix = "",
  singles?: Map<string, Scalar>,
): Map<string, Scalar> {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    const key = prefix === "" ? k : `${prefix}.${k}`;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out.set(key, v);
    else if (isObject(v)) flatten(v, out, key, singles);
    else if (Array.isArray(v) && v.length === 1 && singles !== undefined) {
      const e: unknown = v[0];
      if (typeof e === "string" || typeof e === "number" || typeof e === "boolean")
        singles.set(key, e);
    }
  }
  return out;
}

export function labelsOf(entries: Iterable<[string, string]>): Labels {
  return nullProtoRecord(entries);
}

/** Collects entries as they stream by and keeps the newest `max` (compacting as it grows, so memory is
 *  bounded by about 2×max). Output: ts descending, ties in input order. */
export class LogCollector {
  private items: Array<{ e: LogEntry; seq: number }> = [];
  private seq = 0;
  private total = 0;
  constructor(private readonly max: number) {}

  add(e: LogEntry): void {
    this.total++;
    this.items.push({ e, seq: this.seq++ });
    if (this.items.length > Math.max(2 * this.max, 1024)) this.compact();
  }

  private compact(): void {
    this.items.sort((a, b) => b.e.ts - a.e.ts || a.seq - b.seq);
    if (this.items.length > this.max) this.items.length = this.max;
  }

  finish(): LogData {
    this.compact();
    const hits: Array<{ limit: LimitName; max: number }> =
      this.total > this.max ? [{ limit: "maxLogLines", max: this.max }] : [];
    return {
      kind: "log",
      entries: this.items.map((i) => i.e),
      truncation: { truncated: hits.length > 0, hits },
    };
  }
}

export function buildEntry(
  ts: number,
  level: string | undefined,
  labels: Labels,
  message: string,
): LogEntry {
  const e: LogEntry = { ts, labels, message };
  if (level !== undefined && level !== "") e.level = level;
  return e;
}

/** Depth-1 object keys of a (possibly truncated) JSON head. Tolerant: stops at the end of the text. */
export function topLevelKeys(head: Uint8Array): Set<string> {
  const text = new TextDecoder("utf-8").decode(head);
  const keys = new Set<string>();
  let depth = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (depth === 1) {
        let k = j + 1;
        while (k < n && /\s/.test(text[k] as string)) k++;
        if (text[k] === ":") keys.add(text.slice(i + 1, j));
      }
      i = j + 1;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    i++;
  }
  return keys;
}

export function startsWithObject(head: Uint8Array): boolean {
  let i = 0;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) i = 3; // exactly one leading BOM
  for (; i < head.length; i++) {
    const b = head[i] as number;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b;
  }
  return false;
}

/** `streamJsonArray` emits nothing for an empty array, so "array missing" and "array empty" look alike. This
 *  pass-through counts `"<name>"` followed by `:` (not preceded by a backslash) in the byte stream, which is
 *  enough to tell a missing key from an empty array. `seen()` is true once `min` occurrences were counted. */
export function keyWatcher(
  name: string,
  min = 1,
): {
  wrap: (input: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>;
  seen: () => boolean;
} {
  const re = new RegExp(`(?:^|[^\\\\])"${name}"\\s*:`, "g");
  let count = 0;
  async function* wrap(input: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
    let tail = "";
    for await (const chunk of input) {
      if (count < min) {
        const text = tail + Buffer.from(chunk).toString("latin1");
        re.lastIndex = 0;
        let end = 0;
        while (re.exec(text) !== null) {
          end = re.lastIndex;
          count++;
        }
        tail = text.slice(Math.max(end, text.length - (name.length + 64)));
      }
      yield chunk;
    }
  }
  return { wrap, seen: () => count >= min };
}

export function parseFail(format: string, detail: string): MiravizError {
  return new MiravizError("E_PARSE", `not valid ${format}: ${detail}`);
}
