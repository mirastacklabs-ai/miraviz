// Private helpers shared by the profile adapters (PR1). The byte cap here is local; MT1's shared wrapper may subsume it.
import { MiravizError } from "@miraviz/core";
import type { ProfileUnit, Truncation } from "@miraviz/core";

export const NO_TRUNCATION: Truncation = { truncated: false, hits: [] };

/** Yields the input unchanged, throwing E_FILE_TOO_LARGE once cumulative bytes exceed `maxBytes`. */
export async function* capBytes(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
): AsyncGenerator<Uint8Array> {
  let total = 0;
  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
    }
    yield chunk;
  }
}

/** Concatenates the (capped) input into one buffer. */
export async function collect(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of capBytes(input, maxBytes)) {
    parts.push(chunk);
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

export function parseError(format: string, detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid ${format}: ${detail}`);
}

/** Time unit name → cpu-ns scale; bytes → bytes; anything else → count (contracts §5.1.2). */
export function unitInfo(unit: string): { unit: ProfileUnit; scale: number } {
  switch (unit) {
    case "nanoseconds":
      return { unit: "cpu-ns", scale: 1 };
    case "microseconds":
      return { unit: "cpu-ns", scale: 1e3 };
    case "milliseconds":
      return { unit: "cpu-ns", scale: 1e6 };
    case "seconds":
      return { unit: "cpu-ns", scale: 1e9 };
    case "bytes":
      return { unit: "bytes", scale: 1 };
    default:
      return { unit: "count", scale: 1 };
  }
}

/** Deepest stack accepted from any profile format (frames). Exceeding it is E_PARSE. */
export const MAX_STACK_DEPTH = 100_000;

/** Scales a raw sample value to the dataset unit. The value must be finite; cpu-ns values are rounded to
 *  integers (count/bytes are left as given); the result must not exceed Number.MAX_SAFE_INTEGER. */
export function scaled(value: number, scale: number, unit: ProfileUnit, format: string): number {
  if (!Number.isFinite(value)) throw parseError(format, "sample value is not a finite number");
  const v = unit === "cpu-ns" ? Math.round(value * scale) : value * scale;
  if (Math.abs(v) > Number.MAX_SAFE_INTEGER) throw parseError(format, "sample value is too large");
  return v;
}

/** Adds to a running sum, throwing E_PARSE when it passes Number.MAX_SAFE_INTEGER. */
export function addSafe(sum: number, add: number, format: string): number {
  const s = sum + add;
  if (s > Number.MAX_SAFE_INTEGER) throw parseError(format, "sample values sum past 2^53 - 1");
  return s;
}

/** Decodes the head as UTF-8 text, tolerating a cut multi-byte tail; strips a BOM. */
export function headText(head: Uint8Array): string {
  const t = new TextDecoder("utf-8").decode(head);
  return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
}
