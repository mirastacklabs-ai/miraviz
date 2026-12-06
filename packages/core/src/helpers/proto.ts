// contracts §1.4: minimal protobuf wire-format reader/writer (PR1 pprof, PR4 Pyroscope request).
import { MiravizError } from "../errors.js";

import type { ProtoField, ProtoReader } from "../contracts/helpers.js";

export type { ProtoField, ProtoReader } from "../contracts/helpers.js";

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid protobuf: ${detail}`);
}

export function protoReader(buf: Uint8Array): ProtoReader {
  let pos = 0;

  const varint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (let n = 0; n < 10; n++) {
      if (pos >= buf.length) throw bad("truncated varint");
      const b = buf[pos++] as number;
      if (n === 9 && b > 1) throw bad("varint does not fit in 64 bits");
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    throw bad("varint longer than 10 bytes");
  };
  const fixed = (len: 4 | 8): bigint => {
    if (pos + len > buf.length) throw bad("truncated fixed-width field");
    let v = 0n;
    for (let i = len - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[pos + i] as number);
    pos += len;
    return v;
  };

  return {
    get pos(): number {
      return pos;
    },
    set pos(v: number) {
      if (!Number.isInteger(v) || v < 0 || v > buf.length)
        throw new RangeError("protoReader: pos out of range");
      pos = v;
    },
    next(): ProtoField | null {
      if (pos >= buf.length) return null;
      const key = varint();
      const wireType = Number(key & 7n);
      const fieldBig = key >> 3n;
      if (fieldBig < 1n || fieldBig > 536870911n) throw bad("field number out of range");
      const field = Number(fieldBig);
      switch (wireType) {
        case 0:
          return { field, wireType: 0, value: varint() };
        case 1:
          return { field, wireType: 1, value: fixed(8) };
        case 5:
          return { field, wireType: 5, value: fixed(4) };
        case 2: {
          const len = varint();
          if (len > BigInt(buf.length - pos))
            throw bad("length-delimited field overruns the buffer");
          const n = Number(len);
          const value = buf.subarray(pos, pos + n);
          pos += n;
          return { field, wireType: 2, value };
        }
        default:
          throw bad(`unsupported wire type ${wireType}`);
      }
    },
  } as ProtoReader;
}

function pushVarint(out: number[], value: bigint): void {
  let v = BigInt.asUintN(64, value);
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

/** Writes varint (bigint) and length-delimited (string as UTF-8, or bytes) fields, in the order given. */
export function protoWrite(
  fields: Array<{ field: number; value: string | bigint | Uint8Array }>,
): Uint8Array {
  const out: number[] = [];
  const enc = new TextEncoder();
  for (const { field, value } of fields) {
    if (!Number.isInteger(field) || field < 1 || field > 536870911) {
      throw new RangeError(`protoWrite: invalid field number ${field}`);
    }
    if (typeof value === "bigint") {
      // A varint holds 64 bits: uint64 (0 .. 2^64-1), or int64 written as two's complement (-2^63 .. -1).
      // Anything wider would be silently truncated, so it throws instead (the contract is silent; safer choice).
      if (value > 0xffffffffffffffffn || value < -(1n << 63n)) {
        throw new RangeError(`protoWrite: value does not fit in 64 bits: ${value}`);
      }
      pushVarint(out, BigInt(field) << 3n);
      pushVarint(out, value);
    } else {
      const bytes = typeof value === "string" ? enc.encode(value) : value;
      pushVarint(out, (BigInt(field) << 3n) | 2n);
      pushVarint(out, BigInt(bytes.byteLength));
      for (let i = 0; i < bytes.byteLength; i++) out.push(bytes[i] as number);
    }
  }
  return Uint8Array.from(out);
}
