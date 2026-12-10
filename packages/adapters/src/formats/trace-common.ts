// Shared helpers for the trace adapters (contracts §2, §5.1.2): ids, attrs, truncation, tolerant detection.
// Kept here, not in util/*: `forEachDocument` (D-21 one-document-or-NDJSON wrapper streaming), `scanObject` head
// scan and the D-22 id rules. `isObject` is the shared one.
import { MiravizError, nullProtoRecord, streamJsonArray } from "@miraviz/core";
import type {
  AttrValue,
  FetchLimits,
  JsonStreamEvent,
  FetchLimitName,
  LimitName,
  Span,
  TraceData,
  Truncation,
} from "@miraviz/core";

import { isObject } from "../util/values.js";
export { isObject };

export function parseFail(format: string, detail: string): MiravizError {
  return new MiravizError("E_PARSE", `not valid ${format}: ${detail}`);
}

const HEX = /^[0-9a-fA-F]+$/;
const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

/** Contract §5.1.2 ids: exactly `hexLen` hex chars → lowercased as-is; otherwise canonical base64 (standard or
 *  URL-safe, padding optional) that decodes to exactly `hexLen / 2` bytes → lowercase hex. `lenientHex` (Jaeger and
 *  Zipkin, D-22) also keeps shorter hex ids (64-bit trace ids) as-is, lowercased, without padding. */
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
    const std = raw.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    const bytes = Buffer.from(std, "base64");
    // Canonical only: re-encoding must give the input back (rejects stray bits and wrong lengths).
    if (bytes.length === hexLen / 2 && bytes.toString("base64").replace(/=+$/, "") === std) {
      return bytes.toString("hex");
    }
  }
  throw parseFail(
    format,
    `${what} is neither ${hexLen} hex characters nor base64 of ${hexLen / 2} bytes`,
  );
}

/** Fixed-point µs (safe-integer number or digit string of at most 20 digits) → ns. */
export function microsToNs(raw: unknown, what: string, format: string): bigint {
  if (typeof raw === "string" && /^\d{1,20}$/.test(raw)) return BigInt(raw) * 1000n;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw) * 1000n;
  throw parseFail(format, `${what} is not a non-negative integer`);
}

export function attrRecord(entries: Iterable<[string, AttrValue]>): Record<string, AttrValue> {
  return nullProtoRecord(entries);
}

/** Collects spans under the §2 truncation rules: first N traces in input order, first N spans per trace. */
export class TraceCollector {
  readonly spans: Span[] = [];
  private readonly perTrace = new Map<string, number>();
  private readonly hits = new Set<FetchLimitName>();
  private skipped = 0;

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

  /** D-189: a span dropped for lacking a timestamp; reported as the `spansWithoutTimestamp` count. */
  skip(): void {
    this.skipped++;
  }

  finish(): TraceData {
    const hits: Truncation["hits"] = [...this.hits]
      .map((limit) => ({ limit: limit as LimitName, max: this.limits[limit] }))
      .concat(this.skipped > 0 ? [{ limit: "spansWithoutTimestamp", max: this.skipped }] : [])
      .sort((a, b) => (a.limit < b.limit ? -1 : a.limit > b.limit ? 1 : 0));
    const truncation: Truncation = { truncated: hits.length > 0, hits };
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

// ---------- document splitting and shape tracking (streamed JSON, one or several documents) ----------

const MAX_NESTING = 512;
const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;

interface Frame {
  obj: boolean;
  key: string;
  expectKey: boolean;
}

/** Byte-level JSON scanner: finds top-level document ends and whether each document holds an array at one of
 *  `arrayPaths` (object-key chains of depth 1 or 2). An empty array counts, a `null` or a missing member does not. */
class ShapeScanner {
  private readonly stack: Frame[] = [];
  private inStr = false;
  private esc = false;
  private isKey = false;
  private keyOk = false;
  private keyBuf: number[] = [];
  private scalar = false;
  private started = false;
  private seen = false;

  constructor(
    private readonly paths: ReadonlySet<string>,
    private readonly format: string,
  ) {}

  /** A document has started and not yet ended. */
  get open(): boolean {
    return this.started;
  }
  get seenNow(): boolean {
    return this.seen;
  }

  /** Returns the end offsets (exclusive) of the documents that finish in `chunk`, each with its `seen` flag. */
  feed(chunk: Uint8Array): Array<{ end: number; seen: boolean }> {
    const ends: Array<{ end: number; seen: boolean }> = [];
    const finish = (end: number): void => {
      ends.push({ end, seen: this.seen });
      this.seen = false;
      this.started = false;
    };
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i] as number;
      const top = this.stack[this.stack.length - 1];
      if (this.inStr) {
        if (this.esc) {
          this.esc = false;
          this.keyOk = false;
        } else if (c === 0x5c) {
          this.esc = true;
          this.keyOk = false;
        } else if (c === 0x22) {
          this.inStr = false;
          if (this.isKey && top) {
            top.key = this.keyOk ? Buffer.from(this.keyBuf).toString("utf8") : "\u0000";
            top.expectKey = false;
          }
          if (this.stack.length === 0) finish(i + 1);
        } else if (this.keyOk) {
          if (this.keyBuf.length >= 32) this.keyOk = false;
          else this.keyBuf.push(c);
        }
        continue;
      }
      if (this.scalar) {
        if (!isWs(c)) continue;
        this.scalar = false;
        finish(i);
        continue;
      }
      if (isWs(c) || (this.stack.length === 0 && (c === 0xef || c === 0xbb || c === 0xbf)))
        continue;
      if (c === 0x22) {
        this.inStr = true;
        this.started = true;
        this.isKey = top?.obj === true && top.expectKey;
        this.keyOk = this.isKey && this.stack.length <= 2;
        this.keyBuf = [];
      } else if (c === 0x7b || c === 0x5b) {
        if (this.stack.length >= MAX_NESTING) throw parseFail(this.format, "nesting too deep");
        this.started = true;
        const obj = c === 0x7b;
        this.stack.push({ obj, key: "", expectKey: obj });
        if (!obj) this.noteArray();
      } else if ((c === 0x7d || c === 0x5d) && this.stack.length > 0) {
        this.stack.pop();
        if (this.stack.length === 0) finish(i + 1);
      } else if (c === 0x2c) {
        if (top?.obj) top.expectKey = true;
      } else if (c === 0x3a) {
        // key/value separator
      } else if (this.stack.length === 0) {
        this.started = true;
        this.scalar = true; // a stray top-level scalar: ends at whitespace, rejected later by the JSON reader
      }
    }
    return ends;
  }

  private noteArray(): void {
    const [a, b] = this.stack;
    const n = this.stack.length;
    let path: string[] | undefined;
    if (n === 2 && a?.obj) path = [a.key];
    else if (n === 3 && a?.obj && b?.obj) path = [a.key, b.key];
    if (path !== undefined && this.paths.has(JSON.stringify(path))) this.seen = true;
  }
}

interface DocPiece {
  bytes: Uint8Array;
  end: boolean;
  seen: boolean;
}

async function* splitDocuments(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
  scanner: ShapeScanner,
): AsyncGenerator<DocPiece> {
  let total = 0;
  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
    }
    let start = 0;
    for (const { end, seen } of scanner.feed(chunk)) {
      yield { bytes: chunk.subarray(start, end), end: true, seen };
      start = end;
    }
    if (scanner.open) yield { bytes: chunk.subarray(start), end: false, seen: false };
  }
  if (scanner.open) yield { bytes: new Uint8Array(0), end: true, seen: scanner.seenNow };
}

/** Streams every document of `input` (several only when `multi`, as NDJSON or concatenated) through
 *  `streamJsonArray` over `arrayPaths`, calling `handle` per event. A document without any array at those paths
 *  (a `null`, a missing member, another shape) is `E_PARSE`, as is empty input. */
export async function forEachDocument(
  input: AsyncIterable<Uint8Array>,
  cfg: { format: string; maxBytes: number; arrayPaths: string[][]; multi: boolean },
  handle: (ev: JsonStreamEvent) => void,
): Promise<void> {
  const scanner = new ShapeScanner(
    new Set(cfg.arrayPaths.map((p) => JSON.stringify(p))),
    cfg.format,
  );
  const it = splitDocuments(input, cfg.maxBytes, scanner);
  try {
    let docs = 0;
    for (;;) {
      let r = await it.next();
      if (r.done) break;
      if (++docs > 1 && !cfg.multi) {
        throw parseFail(cfg.format, "unexpected data after the JSON document");
      }
      let seen = false;
      const bytes = async function* (): AsyncGenerator<Uint8Array> {
        for (;;) {
          if (r.done) return;
          yield r.value.bytes;
          if (r.value.end) {
            seen = r.value.seen;
            return;
          }
          r = await it.next();
        }
      };
      for await (const ev of streamJsonArray(bytes(), cfg.arrayPaths, { maxBytes: cfg.maxBytes })) {
        handle(ev);
      }
      if (!seen) {
        throw parseFail(
          cfg.format,
          `no ${cfg.arrayPaths.map((p) => p.join(".")).join(" or ")} array found`,
        );
      }
    }
    if (docs === 0) throw parseFail(cfg.format, "empty input");
  } finally {
    await it.return(undefined);
  }
}
