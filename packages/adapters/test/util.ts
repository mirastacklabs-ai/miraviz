import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import type { MetricData, ParseOptions } from "@miraviz/core";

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

export async function rejects(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const d = (e as { diagnostics?: Array<{ code: string; message: string }> }).diagnostics?.[0];
    if (d) return d;
    throw e;
  }
  throw new Error("expected a rejection");
}
