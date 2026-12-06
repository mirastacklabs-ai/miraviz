// Builds small pprof protobufs for connector tests (same layout as the adapters' test helper).
import { gzipSync } from "node:zlib";
import { protoWrite } from "@miraviz/core";
import type { HttpClient, HttpRequest } from "@miraviz/core";

type F = { field: number; value: string | bigint | Uint8Array };
const msg = (f: F[]): Uint8Array => protoWrite(f);
const packed = (vals: bigint[]): Uint8Array => {
  const out: number[] = [];
  for (let v of vals) {
    v = BigInt.asUintN(64, v);
    while (v >= 0x80n) {
      out.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    out.push(Number(v));
  }
  return Uint8Array.from(out);
};

/** strings: "", samples, count, cpu, nanoseconds, main, work, helper. Default sample type = the last (cpu ns). */
export function cpuPprof(): Uint8Array {
  const strings = ["", "samples", "count", "cpu", "nanoseconds", "main", "work", "helper"];
  const f: F[] = [];
  for (const [t, u] of [
    [1n, 2n],
    [3n, 4n],
  ] as const) {
    f.push({
      field: 1,
      value: msg([
        { field: 1, value: t },
        { field: 2, value: u },
      ]),
    });
  }
  f.push({
    field: 2,
    value: msg([
      { field: 1, value: 2n },
      { field: 1, value: 1n },
      { field: 2, value: 3n },
      { field: 2, value: 300n },
    ]),
  });
  f.push({
    field: 2,
    value: msg([
      { field: 1, value: packed([3n, 2n, 1n]) },
      { field: 2, value: packed([1n, 100n]) },
    ]),
  });
  for (const [id, fid] of [
    [1n, 1n],
    [2n, 2n],
    [3n, 3n],
  ] as const) {
    f.push({
      field: 4,
      value: msg([
        { field: 1, value: id },
        { field: 3, value: id * 0x1000n },
        { field: 4, value: msg([{ field: 1, value: fid }]) },
      ]),
    });
  }
  for (const [id, name] of [
    [1n, 5n],
    [2n, 6n],
    [3n, 7n],
  ] as const) {
    f.push({
      field: 5,
      value: msg([
        { field: 1, value: id },
        { field: 2, value: name },
      ]),
    });
  }
  for (const s of strings) f.push({ field: 6, value: s });
  return protoWrite(f);
}

export const gz = (b: Uint8Array): Uint8Array => new Uint8Array(gzipSync(b));
export const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

/** The dataset cpuPprof() parses to. */
export const CPU_DATASET = {
  kind: "profile",
  unit: "cpu-ns",
  truncation: { truncated: false, hits: [] },
  samples: [
    { stack: ["main", "work"], value: 300 },
    { stack: ["main", "work", "helper"], value: 100 },
  ],
};

/** Wraps an HttpClient and records every HttpRequest as the connector built it (raw bytes included). */
export function recording(inner: HttpClient): { http: HttpClient; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  return {
    requests,
    http: {
      request(req, signal) {
        requests.push(req);
        return inner.request(req, signal);
      },
    },
  };
}
