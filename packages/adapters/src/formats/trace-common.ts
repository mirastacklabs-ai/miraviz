// Shared helpers for the trace adapters (contracts §2, §5.1.2): ids, attrs, truncation, tolerant detection.
import { MiravizError, nullProtoRecord } from "@miraviz/core";
import type { AttrValue, FetchLimits, LimitName, Span, TraceData, Truncation } from "@miraviz/core";

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseFail(format: string, detail: string): MiravizError {
  return new MiravizError("E_PARSE", `not valid ${format}: ${detail}`);
}

const HEX = /^[0-9a-fA-F]+$/;
const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

/** Contract §5.1.2 ids: exactly `hexLen` hex chars → lowercased as-is; otherwise base64 (standard or URL-safe,
 *  padding optional) that decodes to `hexLen / 2` bytes → lowercase hex. `lenientHex` (Jaeger, Zipkin: hex-only
 *  wire formats) also keeps shorter hex ids (64-bit trace ids) as-is, lowercased, without padding. */
export function normalizeId(
  raw: unknown,
  hexLen: 16 | 32,
  what: string,
  format: string,
  lenientHex = false,
): string {
  if (typeof raw !== "string" || raw === "") throw parseFail(format, `${what} is missing`);
  if (HEX.test(raw) && (raw.length === hexLen || (lenientHex && raw.length < hexLen))) {
    return raw.toLowerCase();
  }
  if (B64.test(raw)) {
    const bytes = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (bytes.length === hexLen / 2) return bytes.toString("hex");
  }
  throw parseFail(
    format,
    `${what} is neither ${hexLen} hex characters nor base64 of ${hexLen / 2} bytes`,
  );
}

/** Fixed-point µs (number or digit string) → ns. */
export function microsToNs(raw: unknown, what: string, format: string): bigint {
  if (typeof raw === "string" && /^\d+$/.test(raw)) return BigInt(raw) * 1000n;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0)
    return BigInt(Math.round(raw)) * 1000n;
  throw parseFail(format, `${what} is not a non-negative number`);
}

export function attrRecord(entries: Iterable<[string, AttrValue]>): Record<string, AttrValue> {
  return nullProtoRecord(entries);
}

/** Collects spans under the §2 truncation rules: first N traces in input order, first N spans per trace. */
export class TraceCollector {
  readonly spans: Span[] = [];
  private readonly perTrace = new Map<string, number>();
  private readonly hits = new Set<LimitName>();

  constructor(private readonly limits: FetchLimits) {}

  add(span: Span): void {
    const seen = this.perTrace.get(span.traceId);
    if (seen === undefined) {
      if (this.perTrace.size >= this.limits.maxTracesPerSearch) {
        this.hits.add("maxTracesPerSearch");
        return;
      }
      this.perTrace.set(span.traceId, 1);
    } else if (seen >= this.limits.maxSpansPerTrace) {
      this.hits.add("maxSpansPerTrace");
      return;
    } else {
      this.perTrace.set(span.traceId, seen + 1);
    }
    this.spans.push(span);
  }

  finish(): TraceData {
    const names = [...this.hits].sort();
    const truncation: Truncation = {
      truncated: names.length > 0,
      hits: names.map((limit) => ({ limit, max: this.limits[limit] })),
    };
    return { kind: "trace", spans: this.spans, truncation };
  }
}

// ---------- tolerant prefix scanning for detect() (contracts §5.1.1) ----------

const WS = /\s/;
function skipWs(t: string, i: number): number {
  while (i < t.length && WS.test(t.charAt(i))) i++;
  return i;
}
function skipString(t: string, i: number): number {
  for (i++; i < t.length; i++) {
    const c = t.charAt(i);
    if (c === "\\") i++;
    else if (c === '"') return i + 1;
  }
  return -1;
}
/** Index just past the value starting at `i`, or -1 when the head ends inside it. */
function skipValue(t: string, i: number): number {
  const c = t.charAt(i);
  if (c === '"') return skipString(t, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    for (; i < t.length; i++) {
      const ch = t.charAt(i);
      if (ch === '"') {
        i = skipString(t, i) - 1;
        if (i < 0) return -1;
      } else if (ch === "{" || ch === "[") depth++;
      else if ((ch === "}" || ch === "]") && --depth === 0) return i + 1;
    }
    return -1;
  }
  while (i < t.length && !",}] \t\r\n".includes(t.charAt(i))) i++;
  return i >= t.length ? -1 : i;
}

/** Keys of the object starting at `start` (its `{`), each with the index of its value; stops where the head ends. */
export function scanObject(t: string, start: number): Map<string, number> {
  const keys = new Map<string, number>();
  if (t.charAt(start) !== "{") return keys;
  let i = skipWs(t, start + 1);
  while (i < t.length && t.charAt(i) === '"') {
    const end = skipString(t, i);
    if (end < 0) break;
    let key: string;
    try {
      key = JSON.parse(t.slice(i, end)) as string;
    } catch {
      break;
    }
    i = skipWs(t, end);
    if (t.charAt(i) !== ":") break;
    i = skipWs(t, i + 1);
    if (i >= t.length) break;
    keys.set(key, i);
    const after = skipValue(t, i);
    if (after < 0) break;
    i = skipWs(t, after);
    if (t.charAt(i) !== ",") break;
    i = skipWs(t, i + 1);
  }
  return keys;
}

/** Decodes the head and returns the index of its first non-blank character (after a BOM), plus the text. */
export function headText(head: Uint8Array): { t: string; at: number } {
  const t = new TextDecoder("utf-8").decode(head);
  return { t, at: skipWs(t, 0) };
}
export { skipWs };
