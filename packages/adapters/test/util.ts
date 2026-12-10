import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import type { LogData, MetricData, ParseOptions } from "@miraviz/core";

const enc = new TextEncoder();

export function opts(over: Partial<ParseOptions> = {}): ParseOptions {
  return { limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES, ...over };
}

/** Async byte stream of `text`, cut into pieces of `size` bytes (may split tokens and UTF-8 sequences). */
export async function* stream(text: string | Uint8Array, size = 7): AsyncIterable<Uint8Array> {
  const bytes = typeof text === "string" ? enc.encode(text) : text;
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

export const head = (text: string): { head: Uint8Array } => ({ head: enc.encode(text) });

export function metric(d: { kind: string }): MetricData {
  if (d.kind !== "metric") throw new Error("not metric data");
  return d as MetricData;
}

export async function rejects(
  p: Promise<unknown>,
): Promise<{ code: string; message: string; pointer: string; suggestion?: string }> {
  try {
    await p;
  } catch (e) {
    const d = (
      e as {
        diagnostics?: Array<{
          code: string;
          message: string;
          pointer: string;
          suggestion?: string;
        }>;
      }
    ).diagnostics?.[0];
    if (d) return d;
    throw e;
  }
  throw new Error("expected a rejection");
}

const dir = dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string): Buffer => readFileSync(join(dir, "fixtures", name));
/** Same as `stream`; the log tests' name for it. */
export const chunked = stream;
/** Raw head bytes (the `{ head }` wrapper is `head`). */
export const headBytes = (data: Uint8Array | string, n = 65536): Uint8Array =>
  (typeof data === "string" ? enc.encode(data) : data).subarray(0, n);
export const logs = (d: { dataset: unknown }): LogData => d.dataset as LogData;
export const ms = (iso: string): number => Date.parse(iso);
export const view = (d: LogData): Array<[number, string | undefined, string]> =>
  d.entries.map((e) => [e.ts, e.level, e.message]);
