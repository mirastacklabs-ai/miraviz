import { gzipSync } from "node:zlib";
import { FILE_LIMITS, MAX_FILE_BYTES, protoWrite } from "@miraviz/core";
import type { ParseOptions } from "@miraviz/core";

export const OPTS: ParseOptions = { limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES };

export async function* chunks(data: Uint8Array | string, size = 7): AsyncGenerator<Uint8Array> {
  const b = typeof data === "string" ? new TextEncoder().encode(data) : data;
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
}

/** `reread` for a text: a fresh stream from byte 0 each call, plus how many times it was called. */
export function rr(
  text: string,
  size = 7,
): { reread: () => AsyncIterable<Uint8Array>; calls: () => number } {
  let n = 0;
  return {
    reread: () => {
      n++;
      return chunks(text, size);
    },
    calls: () => n,
  };
}

export const one = (data: Uint8Array | string): AsyncIterable<Uint8Array> => chunks(data, 1 << 30);

type F = { field: number; value: string | bigint | Uint8Array };
const msg = (f: F[]): Uint8Array => protoWrite(f);
export function packed(vals: bigint[]): Uint8Array {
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
}

export interface PprofSpec {
  strings: string[]; // index 0 must be ""
  sampleTypes: Array<[type: number, unit: number]>;
  defaultSampleType?: number;
  functions: Array<[id: bigint, name: number]>;
  /** locations: id, address, function ids per line (line 0 = innermost inlined call) */
  locations: Array<[id: bigint, address: bigint, funcs: bigint[]]>;
  /** samples: location ids (leaf first), values; packed selects packed encoding */
  samples: Array<{ locs: bigint[]; values: bigint[]; packed?: boolean }>;
}

export function buildPprof(s: PprofSpec): Uint8Array {
  const f: F[] = [];
  for (const [t, u] of s.sampleTypes) {
    f.push({
      field: 1,
      value: msg([
        { field: 1, value: BigInt(t) },
        { field: 2, value: BigInt(u) },
      ]),
    });
  }
  for (const sm of s.samples) {
    const inner: F[] = sm.packed
      ? [
          { field: 1, value: packed(sm.locs) },
          { field: 2, value: packed(sm.values) },
        ]
      : [
          ...sm.locs.map((l) => ({ field: 1, value: l })),
          ...sm.values.map((v) => ({ field: 2, value: v })),
        ];
    f.push({ field: 2, value: msg(inner) });
  }
  for (const [id, addr, funcs] of s.locations) {
    const lines = funcs.map((fid) => ({ field: 4, value: msg([{ field: 1, value: fid }]) }));
    f.push({
      field: 4,
      value: msg([{ field: 1, value: id }, { field: 3, value: addr }, ...lines]),
    });
  }
  for (const [id, name] of s.functions) {
    f.push({
      field: 5,
      value: msg([
        { field: 1, value: id },
        { field: 2, value: BigInt(name) },
      ]),
    });
  }
  for (const str of s.strings) f.push({ field: 6, value: str });
  if (s.defaultSampleType !== undefined) f.push({ field: 14, value: BigInt(s.defaultSampleType) });
  return protoWrite(f);
}

export const gz = (b: Uint8Array | string): Uint8Array => new Uint8Array(gzipSync(b));

/** A small CPU profile: strings 1..: samples count/ cpu nanoseconds/ main / work / helper. */
export function cpuPprof(extra: Partial<PprofSpec> = {}): Uint8Array {
  return buildPprof({
    strings: ["", "samples", "count", "cpu", "nanoseconds", "main", "work", "helper"],
    sampleTypes: [
      [1, 2],
      [3, 4],
    ],
    functions: [
      [1n, 5],
      [2n, 6],
      [3n, 7],
    ],
    locations: [
      [1n, 0x1000n, [1n]],
      [2n, 0x2000n, [2n]],
      [3n, 0x3000n, [3n]],
    ],
    samples: [
      { locs: [2n, 1n], values: [3n, 300n] },
      { locs: [3n, 2n, 1n], values: [1n, 100n], packed: true },
    ],
    ...extra,
  });
}

/** A top-level pprof Location field (4) built directly: id, then `lines` identical lines naming function `fid`
 *  (< 128). Fast for very long locations; concatenate it after a profile built with buildPprof. */
export function rawLocation(id: number, fid: number, lines: number): Uint8Array {
  const idBytes = packed([BigInt(id)]);
  const bodyLen = 1 + idBytes.length + 4 * lines;
  const lenBytes = packed([BigInt(bodyLen)]);
  const out = new Uint8Array(1 + lenBytes.length + bodyLen);
  let o = 0;
  out[o++] = 0x22;
  out.set(lenBytes, o);
  o += lenBytes.length;
  out[o++] = 0x08;
  out.set(idBytes, o);
  o += idBytes.length;
  for (let i = 0; i < lines; i++) {
    out[o++] = 0x22;
    out[o++] = 0x02;
    out[o++] = 0x08;
    out[o++] = fid;
  }
  return out;
}

/** A top-level pprof Sample field (2) built directly: unpacked location ids (leaf first) and one unpacked value. */
export function rawSample(locs: number[], value: number): Uint8Array {
  const body: number[] = [];
  for (const l of locs) body.push(0x08, ...packed([BigInt(l)]));
  body.push(0x10, ...packed([BigInt(value)]));
  return Uint8Array.from([0x12, ...packed([BigInt(body.length)]), ...body]);
}
