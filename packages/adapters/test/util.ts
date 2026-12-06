import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import type { LogData, ParseOptions } from "@miraviz/core";

const dir = dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string): Buffer => readFileSync(join(dir, "fixtures", name));
const enc = new TextEncoder();

export async function* chunked(data: Uint8Array | string, size = 7): AsyncIterable<Uint8Array> {
  const b = typeof data === "string" ? enc.encode(data) : data;
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
}
export const head = (data: Uint8Array | string, n = 65536): Uint8Array =>
  (typeof data === "string" ? enc.encode(data) : data).subarray(0, n);

export const opts = (over: Partial<ParseOptions> = {}): ParseOptions => ({
  limits: FILE_LIMITS,
  maxBytes: MAX_FILE_BYTES,
  ...over,
});
export const logs = (d: { dataset: unknown }): LogData => d.dataset as LogData;
export const ms = (iso: string): number => Date.parse(iso);
export const view = (d: LogData): Array<[number, string | undefined, string]> =>
  d.entries.map((e) => [e.ts, e.level, e.message]);
