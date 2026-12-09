// contracts §1.4: streaming JSON (MT1, LG1, TR1, PR1).
import { MiravizError } from "../errors.js";
import type { JsonStreamEvent } from "../contracts/helpers.js";
import type { JsonValue } from "../contracts/render.js";

export type { JsonStreamEvent } from "../contracts/helpers.js";

/** Other members (outside the streamed arrays) must each be at most this many UTF-8 bytes. */
export const MAX_MEMBER_BYTES = 1024 * 1024;
const MEMBER_LIMIT = MAX_MEMBER_BYTES;
const MAX_DEPTH = 512;
/** Hard ceiling on one streamed array element, in UTF-8 bytes (D-129). An element is joined and handed to JSON.parse
 *  whole; past ~2^27 array entries V8 aborts the process ("invalid size error"), which no try/catch can catch, so
 *  every element is cut off well below that. A caller may pass a tighter `maxElementBytes`, never a looser one. */
export const MAX_ELEMENT_BYTES = 128 * 1024 * 1024;
/** Value units one JSON value read whole may hold (D-129, C3a re-review Q02): each `{` counts 4, each `[` and `,` 1
 *  (outside strings), checked while scanning, before JSON.parse. The byte cap alone lets 128 MiB of `{},` become ~45M
 *  objects (GBs of heap, an uncatchable heap-limit abort); 2^24 units keep the parsed value to a few hundred MB
 *  (≤ 3.4M objects, ≤ 16.7M numbers or short strings) while real elements fit (an OTLP resource of a 100 MiB
 *  response holds a few million values; a speedscope profile up to ~16M frame references). */
export const MAX_ELEMENT_VALUES = 1 << 24;

/** An untrusted text cut to at most `n` UTF-16 units for a message (D-129, Q09). */
const BYTES_CAP = "value larger than ";
const UNITS_CAP = "value holds more than ";

/** The D-129 value-cap errors this module has made. A marker on the instance, not on its text or its serialized
 *  form, so an error built by hand with the same message is not one. */
const capErrors = new WeakSet<MiravizError>();

/** True for the D-129 value caps ("value larger than N bytes", "value holds more than N value units") raised by this
 *  module's scanner, and nothing else: the only errors a caller may answer by reading the same input another way
 *  (speedscope, D-185). */
export function isValueCapError(e: unknown): boolean {
  return e instanceof MiravizError && capErrors.has(e);
}

function capError(detail: string): MiravizError {
  const e = parseError(detail);
  capErrors.add(e);
  return e;
}

const clip = (s: string, n = 100): string => (s.length > n ? `${s.slice(0, n)}…` : s);

function parseError(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid JSON: ${detail}`);
}
function tooLarge(maxBytes: number): MiravizError {
  return new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
}
type Decoder = InstanceType<typeof TextDecoder>;
function newDecoder(): Decoder {
  return new TextDecoder("utf-8", { fatal: true });
}
function decode(decoder: Decoder, bytes?: Uint8Array, stream = false): string {
  try {
    return bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream });
  } catch {
    throw new MiravizError("E_PARSE", "invalid UTF-8 in input");
  }
}

/** Incremental text source over byte chunks, with resumable value scanning. */
class Source {
  buf = "";
  pos = 0;
  private total = 0;
  private done = false;
  private first = true;
  private readonly it: AsyncIterator<Uint8Array>;
  private readonly decoder = newDecoder();

  constructor(
    input: AsyncIterable<Uint8Array>,
    private readonly maxBytes: number,
  ) {
    this.it = input[Symbol.asyncIterator]();
  }

  /** Releases the underlying iterator (once, even after an error). */
  async close(): Promise<void> {
    if (!this.done) {
      this.done = true;
      await this.it.return?.();
    }
  }

  /** Reads one more chunk. Returns false once the input is exhausted. */
  async fill(): Promise<boolean> {
    if (this.done) return false;
    const r = await this.it.next();
    let text: string;
    if (r.done) {
      this.done = true;
      text = decode(this.decoder);
      if (text === "") return false;
    } else {
      this.total += r.value.byteLength;
      if (this.total > this.maxBytes) throw tooLarge(this.maxBytes);
      text = decode(this.decoder, r.value, true);
    }
    if (this.first && text !== "") {
      this.first = false;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    this.buf = this.pos > 0 ? this.buf.slice(this.pos) + text : this.buf + text;
    this.pos = 0;
    return true;
  }

  /** Next non-whitespace character without consuming it; null at end of input. */
  async peek(): Promise<string | null> {
    for (;;) {
      while (this.pos < this.buf.length) {
        const c = this.buf.charCodeAt(this.pos);
        if (c === 32 || c === 9 || c === 10 || c === 13) this.pos++;
        else return this.buf[this.pos] as string;
      }
      if (!(await this.fill())) return null;
    }
  }

  /** Reads one complete JSON value starting at the next non-whitespace character. The value is kept as
   *  chunk pieces and joined once, so a very large value costs linear time. `limit` is in UTF-8 bytes. */
  async readValue(limit: number): Promise<JsonValue> {
    return this.parse((await this.scan(limit, true)) as string);
  }

  /** Scans past one complete JSON value keeping nothing: no pieces, no JSON.parse, no byte or unit counting
   *  (the depth check stays). */
  async skipValue(): Promise<void> {
    await this.scan(0, false);
  }

  private async scan(limit: number, keep: boolean): Promise<string> {
    const c0 = await this.peek();
    if (c0 === null) throw parseError("unexpected end of input");
    const container = c0 === "{" || c0 === "[";
    const isString = c0 === '"';
    const pieces: string[] = [];
    let bytes = 0;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let started = false;
    const tooBig = (): MiravizError => capError(`${BYTES_CAP}${limit} bytes`);
    let units = 0;
    const tooMany = (): MiravizError =>
      capError(`${UNITS_CAP}${MAX_ELEMENT_VALUES} value units (objects count 4)`);
    for (;;) {
      const buf = this.buf;
      let p = this.pos;
      let end = -1;
      if (container) {
        for (; p < buf.length; p++) {
          const ch = buf.charCodeAt(p);
          if (inStr) {
            if (esc) esc = false;
            else if (ch === 92) esc = true;
            else if (ch === 34) inStr = false;
          } else if (ch === 34) inStr = true;
          else if (ch === 123 || ch === 91) {
            if (++depth > MAX_DEPTH) throw parseError("nesting too deep");
            if (keep) {
              units += ch === 123 ? 4 : 1;
              if (units > MAX_ELEMENT_VALUES) throw tooMany();
            }
          } else if (ch === 44) {
            if (keep && ++units > MAX_ELEMENT_VALUES) throw tooMany();
          } else if (ch === 125 || ch === 93) {
            if (--depth === 0) {
              end = p + 1;
              break;
            }
          }
        }
      } else if (isString) {
        if (!started) {
          p++; // opening quote
          started = true;
        }
        for (; p < buf.length; p++) {
          const ch = buf.charCodeAt(p);
          if (esc) esc = false;
          else if (ch === 92) esc = true;
          else if (ch === 34) {
            end = p + 1;
            break;
          }
        }
      } else {
        for (; p < buf.length; p++) {
          const ch = buf.charCodeAt(p);
          if (
            ch === 44 ||
            ch === 125 ||
            ch === 93 ||
            ch === 32 ||
            ch === 9 ||
            ch === 10 ||
            ch === 13
          ) {
            end = p;
            break;
          }
        }
      }
      if (keep) {
        const piece = buf.slice(this.pos, end >= 0 ? end : buf.length);
        bytes += Buffer.byteLength(piece);
        if (bytes > limit) throw tooBig();
        pieces.push(piece);
      }
      if (end >= 0) {
        this.pos = end;
        return pieces.join("");
      }
      this.buf = "";
      this.pos = 0;
      if (!(await this.fill())) {
        if (container || isString) throw parseError("unexpected end of input");
        return pieces.join("");
      }
    }
  }

  private parse(text: string): JsonValue {
    try {
      return JSON.parse(text) as JsonValue;
    } catch (e) {
      throw parseError((e as Error).message);
    }
  }
}

/** Streaming JSON (MT1, LG1, TR1, PR1): emits each element of the array at each of `arrayPaths` (object-key
 *  chains from the root, e.g. ['data','result']; the empty path is a root array) as
 *  `{ path: [...arrayPath, index], value }`, without holding the whole document. Every other member is collected
 *  and emitted as `{ path, value }` (≤ 1 MiB each). Throws MiravizError: E_FILE_TOO_LARGE once cumulative bytes
 *  exceed `maxBytes`, E_PARSE on malformed JSON or invalid UTF-8, and E_PARSE "value larger than N bytes" for an
 *  array element over `maxElementBytes` (default and ceiling MAX_ELEMENT_BYTES, D-129), before it is parsed. */
export async function* streamJsonArray(
  input: AsyncIterable<Uint8Array>,
  arrayPaths: Array<Array<string>>,
  opts: { maxBytes: number; maxElementBytes?: number },
): AsyncIterable<JsonStreamEvent> {
  const src = new Source(input, opts.maxBytes);
  const m = opts.maxElementBytes;
  const elementLimit =
    m !== undefined && Number.isFinite(m) && m > 0
      ? Math.min(m, MAX_ELEMENT_BYTES)
      : MAX_ELEMENT_BYTES;
  const key = (p: readonly string[]): string => JSON.stringify(p);
  const arrays = new Set(arrayPaths.map(key));
  const prefixes = new Set<string>();
  for (const p of arrayPaths) for (let n = 0; n < p.length; n++) prefixes.add(key(p.slice(0, n)));

  async function* walk(path: string[]): AsyncGenerator<JsonStreamEvent> {
    const c = await src.peek();
    if (c === null) throw parseError("unexpected end of input");
    const k = key(path);
    if (c === "[" && arrays.has(k)) {
      src.pos++;
      if ((await src.peek()) === "]") {
        src.pos++;
        return;
      }
      for (let index = 0; ; index++) {
        const value = await src.readValue(elementLimit);
        yield { path: [...path, index], value };
        const n = await src.peek();
        src.pos++;
        if (n === ",") continue;
        if (n === "]") return;
        throw parseError(`expected "," or "]" in array at /${path.join("/")}`);
      }
    }
    if (c === "{" && prefixes.has(k)) {
      src.pos++;
      if ((await src.peek()) === "}") {
        src.pos++;
        return;
      }
      for (;;) {
        if ((await src.peek()) !== '"') throw parseError("expected a string key");
        const name = (await src.readValue(MEMBER_LIMIT)) as string;
        if ((await src.peek()) !== ":") throw parseError(`expected ":" after key "${clip(name)}"`);
        src.pos++;
        yield* walk([...path, name]);
        const n = await src.peek();
        src.pos++;
        if (n === ",") continue;
        if (n === "}") return;
        throw parseError(`expected "," or "}" in object at /${path.join("/")}`);
      }
    }
    const value = await src.readValue(MEMBER_LIMIT);
    yield { path, value };
  }

  try {
    yield* walk([]);
    if ((await src.peek()) !== null) throw parseError("unexpected data after the JSON document");
  } finally {
    await src.close();
  }
}

/** Pull reader over a JSON document (E3, D-185): the caller walks objects and arrays itself, reading or skipping
 *  each value, with the same scanner and caps as `streamJsonArray`. The caller consumes each value (value() or skip())
 *  before the next nextKey()/nextItem(). */
export class JsonReader {
  private readonly src: Source;
  /** One flag per open container: true until its first member or item has been read. */
  private readonly first: boolean[] = [];

  constructor(input: AsyncIterable<Uint8Array>, opts: { maxBytes: number }) {
    this.src = new Source(input, opts.maxBytes);
  }

  /** The next non-whitespace character, not consumed. */
  async peek(): Promise<string> {
    const c = await this.src.peek();
    if (c === null) throw parseError("unexpected end of input");
    return c;
  }

  /** Consumes the `{` or `[` that starts the next value. */
  async enter(): Promise<"{" | "["> {
    const c = await this.peek();
    if (c !== "{" && c !== "[") throw parseError("expected an object or an array");
    this.src.pos++;
    this.first.push(true);
    return c;
  }

  /** The next key of the current object, or undefined once its `}` is consumed. */
  async nextKey(maxKeyBytes: number): Promise<string | undefined> {
    if (!this.first.pop()) {
      const n = await this.peek();
      this.src.pos++;
      if (n === "}") return undefined;
      if (n !== ",") throw parseError('expected "," or "}" in object');
    } else if ((await this.peek()) === "}") {
      this.src.pos++;
      return undefined;
    }
    this.first.push(false);
    if ((await this.peek()) !== '"') throw parseError("expected a string key");
    const name = (await this.value(maxKeyBytes)) as string;
    if ((await this.peek()) !== ":") throw parseError(`expected ":" after key "${clip(name)}"`);
    this.src.pos++;
    return name;
  }

  /** True when another item of the current array follows; false once its `]` is consumed. */
  async nextItem(): Promise<boolean> {
    if (!this.first.pop()) {
      const n = await this.peek();
      this.src.pos++;
      if (n === "]") return false;
      if (n !== ",") throw parseError('expected "," or "]" in array');
    } else if ((await this.peek()) === "]") {
      this.src.pos++;
      return false;
    }
    this.first.push(false);
    return true;
  }

  /** Reads the next whole value (at most `maxBytes`, never above MAX_ELEMENT_BYTES). */
  async value(maxBytes: number): Promise<JsonValue> {
    return this.src.readValue(Math.min(maxBytes, MAX_ELEMENT_BYTES));
  }

  /** Scans past the next value without parsing it. */
  async skip(): Promise<void> {
    await this.src.skipValue();
  }

  /** Checks that nothing but whitespace follows the document. */
  async end(): Promise<void> {
    if ((await this.src.peek()) !== null)
      throw parseError("unexpected data after the JSON document");
  }

  /** Releases the underlying iterator. */
  async close(): Promise<void> {
    await this.src.close();
  }
}

function concat(parts: Uint8Array[], last: Uint8Array): Uint8Array {
  if (parts.length === 0) return last;
  const total = parts.reduce((n, p) => n + p.byteLength, last.byteLength);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  out.set(last, off);
  return out;
}

/** Deepest bracket nesting of a JSON text (strings skipped); stops early once it exceeds `limit`. */
function nestingExceeds(text: string, limit: number): boolean {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === 92) esc = true;
      else if (ch === 34) inStr = false;
    } else if (ch === 34) inStr = true;
    else if ((ch === 123 || ch === 91) && ++depth > limit) return true;
    else if (ch === 125 || ch === 93) depth--;
  }
  return false;
}

/** NDJSON: yields each non-blank line parsed as JSON. Throws E_FILE_TOO_LARGE once cumulative bytes exceed
 *  `maxBytes`, and E_PARSE when a line is longer than `maxLineBytes`, nests deeper than 512, is invalid
 *  UTF-8 or is not valid JSON. */
export async function* readJsonLines(
  input: AsyncIterable<Uint8Array>,
  opts: { maxBytes: number; maxLineBytes: number },
): AsyncIterable<JsonValue> {
  const decoder = newDecoder();
  let total = 0;
  let lineNo = 0;
  let pending: Uint8Array[] = [];
  let pendingLen = 0;
  let bomChecked = false;

  const parse = (bytes: Uint8Array): JsonValue | undefined => {
    lineNo++;
    let text = decode(decoder, bytes);
    if (!bomChecked) {
      bomChecked = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (text.trim() === "") return undefined;
    if (nestingExceeds(text, MAX_DEPTH)) {
      throw new MiravizError("E_PARSE", `line ${lineNo}: nesting too deep`);
    }
    try {
      return JSON.parse(text) as JsonValue;
    } catch (e) {
      throw new MiravizError("E_PARSE", `invalid JSON on line ${lineNo}: ${(e as Error).message}`);
    }
  };
  const lineTooLong = (): MiravizError =>
    new MiravizError("E_PARSE", `line ${lineNo + 1} is longer than ${opts.maxLineBytes} bytes`);

  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > opts.maxBytes) throw tooLarge(opts.maxBytes);
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(10, start);
      if (nl < 0) break;
      const seg = chunk.subarray(start, nl);
      if (pendingLen + seg.byteLength > opts.maxLineBytes) throw lineTooLong();
      const bytes = concat(pending, seg);
      pending = [];
      pendingLen = 0;
      const v = parse(bytes);
      if (v !== undefined) yield v;
      start = nl + 1;
    }
    const rest = chunk.subarray(start);
    if (rest.byteLength > 0) {
      pendingLen += rest.byteLength;
      if (pendingLen > opts.maxLineBytes) throw lineTooLong();
      pending.push(rest);
    }
  }
  if (pendingLen > 0) {
    const v = parse(concat(pending.slice(0, -1), pending[pending.length - 1] as Uint8Array));
    if (v !== undefined) yield v;
  }
}
