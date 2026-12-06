// contracts §1.4: streaming JSON (MT1, LG1, TR1, PR1).
import { MiravizError } from "../errors.js";
import type { JsonValue } from "../contracts/render.js";

export interface JsonStreamEvent {
  path: Array<string | number>;
  value: JsonValue;
}

/** Other members (outside the streamed arrays) must each be at most this many UTF-16 units. */
const MEMBER_LIMIT = 1024 * 1024;
const MAX_DEPTH = 512;

function parseError(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid JSON: ${detail}`);
}
function tooLarge(maxBytes: number): MiravizError {
  return new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
}

/** Incremental text source over byte chunks, with resumable value scanning. */
class Source {
  buf = "";
  pos = 0;
  private total = 0;
  private done = false;
  private first = true;
  private readonly it: AsyncIterator<Uint8Array>;
  private readonly decoder = new TextDecoder("utf-8");

  constructor(
    input: AsyncIterable<Uint8Array>,
    private readonly maxBytes: number,
  ) {
    this.it = input[Symbol.asyncIterator]();
  }

  /** Reads one more chunk. Returns false once the input is exhausted. */
  async fill(): Promise<boolean> {
    if (this.done) return false;
    const r = await this.it.next();
    let text: string;
    if (r.done) {
      this.done = true;
      text = this.decoder.decode();
      if (text === "") return false;
    } else {
      this.total += r.value.byteLength;
      if (this.total > this.maxBytes) throw tooLarge(this.maxBytes);
      text = this.decoder.decode(r.value, { stream: true });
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

  /** Reads one complete JSON value starting at the next non-whitespace character. */
  async readValue(limit: number): Promise<JsonValue> {
    const c0 = await this.peek();
    if (c0 === null) throw parseError("unexpected end of input");
    const container = c0 === "{" || c0 === "[";
    const isString = c0 === '"';
    let i = 0; // progress, relative to this.pos (survives buffer compaction)
    let depth = 0;
    let inStr = false;
    let esc = false;
    let started = false;
    for (;;) {
      const buf = this.buf;
      let p = this.pos + i;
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
      if (end >= 0) {
        if (end - this.pos > limit) throw parseError(`value larger than ${limit} characters`);
        return this.take(end);
      }
      i = p - this.pos;
      if (i > limit) throw parseError(`value larger than ${limit} characters`);
      if (!(await this.fill())) {
        if (container || isString) throw parseError("unexpected end of input");
        return this.take(this.buf.length);
      }
    }
  }

  private take(end: number): JsonValue {
    const text = this.buf.slice(this.pos, end);
    this.pos = end;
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
 *  exceed `maxBytes`, E_PARSE on malformed JSON. */
export async function* streamJsonArray(
  input: AsyncIterable<Uint8Array>,
  arrayPaths: Array<Array<string>>,
  opts: { maxBytes: number },
): AsyncIterable<JsonStreamEvent> {
  const src = new Source(input, opts.maxBytes);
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
        const value = await src.readValue(Infinity);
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
        if ((await src.peek()) !== ":") throw parseError(`expected ":" after key "${name}"`);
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

  yield* walk([]);
  if ((await src.peek()) !== null) throw parseError("unexpected data after the JSON document");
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

/** NDJSON: yields each non-blank line parsed as JSON. Throws E_FILE_TOO_LARGE once cumulative bytes exceed
 *  `maxBytes`, and E_PARSE when a line is longer than `maxLineBytes` or is not valid JSON. */
export async function* readJsonLines(
  input: AsyncIterable<Uint8Array>,
  opts: { maxBytes: number; maxLineBytes: number },
): AsyncIterable<JsonValue> {
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let lineNo = 0;
  let pending: Uint8Array[] = [];
  let pendingLen = 0;
  let bomChecked = false;

  const parse = (bytes: Uint8Array): JsonValue | undefined => {
    lineNo++;
    let text = decoder.decode(bytes);
    if (!bomChecked) {
      bomChecked = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (text.trim() === "") return undefined;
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
