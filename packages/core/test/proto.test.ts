import { describe, expect, it } from "vitest";
import { protoReader, protoWrite, type ProtoField } from "../src/index.js";
function readAll(buf: Uint8Array): ProtoField[] {
  const r = protoReader(buf);
  const out: ProtoField[] = [];
  for (let f = r.next(); f !== null; f = r.next()) out.push(f);
  return out;
}

describe("protoWrite / protoReader", () => {
  it("encodes known wire bytes", () => {
    // field 1 varint 150 → 08 96 01 (protobuf docs example); field 2 string "testing" → 12 07 ...
    expect([...protoWrite([{ field: 1, value: 150n }])]).toEqual([0x08, 0x96, 0x01]);
    expect([...protoWrite([{ field: 2, value: "testing" }])]).toEqual([
      0x12, 0x07, 0x74, 0x65, 0x73, 0x74, 0x69, 0x6e, 0x67,
    ]);
  });

  it("round-trips varint and length-delimited fields in order", () => {
    const blob = new Uint8Array([0, 1, 2, 255]);
    const buf = protoWrite([
      { field: 1, value: "profile-type" },
      { field: 2, value: '{app="é"}' },
      { field: 3, value: 1700000000000n },
      { field: 4, value: 0n },
      { field: 5, value: blob },
      { field: 300, value: 127n },
      { field: 6, value: "" },
    ]);
    const fields = readAll(buf);
    expect(fields.map((f) => [f.field, f.wireType])).toEqual([
      [1, 2],
      [2, 2],
      [3, 0],
      [4, 0],
      [5, 2],
      [300, 0],
      [6, 2],
    ]);
    const dec = new TextDecoder();
    expect(dec.decode(fields[0]?.value as Uint8Array)).toBe("profile-type");
    expect(dec.decode(fields[1]?.value as Uint8Array)).toBe('{app="é"}');
    expect(fields[2]?.value).toBe(1700000000000n);
    expect(fields[3]?.value).toBe(0n);
    expect([...(fields[4]?.value as Uint8Array)]).toEqual([0, 1, 2, 255]);
    expect(fields[5]?.value).toBe(127n);
    expect((fields[6]?.value as Uint8Array).length).toBe(0);
  });

  it("round-trips 64-bit varints, including negative values as two's complement", () => {
    const max = (1n << 64n) - 1n;
    const fields = readAll(
      protoWrite([
        { field: 1, value: max },
        { field: 1, value: -1n },
        { field: 1, value: 128n },
      ]),
    );
    expect(fields.map((f) => f.value)).toEqual([max, max, 128n]);
    expect(BigInt.asIntN(64, fields[1]?.value as bigint)).toBe(-1n);
  });

  it("reports pos as it advances", () => {
    const buf = protoWrite([
      { field: 1, value: 300n },
      { field: 2, value: "ab" },
    ]);
    const r = protoReader(buf);
    expect(r.pos).toBe(0);
    r.next();
    expect(r.pos).toBe(3);
    r.next();
    expect(r.pos).toBe(buf.length);
    expect(r.next()).toBeNull();
  });

  it("nested messages round-trip", () => {
    const inner = protoWrite([{ field: 1, value: 7n }]);
    const outer = protoWrite([{ field: 9, value: inner }]);
    const f = readAll(outer)[0] as ProtoField;
    expect(readAll(f.value as Uint8Array)[0]?.value).toBe(7n);
  });

  it("reads fixed32 and fixed64 fields as little-endian bigints", () => {
    const fixed = new Uint8Array([
      0x0d,
      0x01,
      0x02,
      0x00,
      0x00, // field 1, fixed32 = 0x0201
      0x11,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
      0x00, // field 2, fixed64 = 2^56 - 1
    ]);
    const fields = readAll(fixed);
    expect(fields.map((f) => [f.field, f.wireType, f.value])).toEqual([
      [1, 5, 0x0201n],
      [2, 1, (1n << 56n) - 1n],
    ]);
  });

  it("throws E_PARSE on truncated or unsupported input", () => {
    for (const bad of [
      [0x08],
      [0x08, 0x80],
      [0x12, 0x05, 0x61],
      [0x0d, 0x01],
      [0x0b],
      [0x00, 0x01],
    ]) {
      expect(() => readAll(Uint8Array.from(bad))).toThrowError(/invalid protobuf/);
    }
  });

  it("throws on a truncated fixed64 and on lengths that overrun the buffer", () => {
    expect(() => readAll(Uint8Array.from([0x09, 1, 2, 3]))).toThrowError(/invalid protobuf/);
    // length 2^32-1, then 2^63 (a 10-byte varint), with almost no payload
    expect(() => readAll(Uint8Array.from([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f]))).toThrowError(
      /overruns/,
    );
    expect(() =>
      readAll(Uint8Array.from([0x0a, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])),
    ).toThrowError(/overruns/);
  });

  it("allows pos to be set to 0..length and rejects anything else", () => {
    const buf = protoWrite([
      { field: 1, value: 1n },
      { field: 2, value: 2n },
    ]);
    const r = protoReader(buf);
    r.next();
    expect(r.pos).toBe(2);
    r.pos = buf.length;
    expect(r.next()).toBeNull();
    r.pos = 0;
    expect(r.next()).toMatchObject({ field: 1, value: 1n });
    expect(() => {
      r.pos = buf.length + 1;
    }).toThrow(RangeError);
    expect(() => {
      r.pos = -1;
    }).toThrow(RangeError);
    expect(() => {
      r.pos = 1.5;
    }).toThrow(RangeError);
  });

  it("writes 64-bit values and refuses wider ones instead of truncating", () => {
    const max = (1n << 64n) - 1n;
    expect(readAll(protoWrite([{ field: 1, value: max }]))[0]?.value).toBe(max);
    expect([...protoWrite([{ field: 1, value: -1n }])]).toEqual([
      0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01,
    ]);
    expect(() => protoWrite([{ field: 1, value: 1n << 64n }])).toThrow(RangeError);
    expect(() => protoWrite([{ field: 1, value: (1n << 64n) + 5n }])).toThrow(RangeError);
    expect(() => protoWrite([{ field: 1, value: -(1n << 63n) - 1n }])).toThrow(RangeError);
    expect(readAll(protoWrite([{ field: 1, value: -(1n << 63n) }]))).toHaveLength(1);
  });

  it("accepts exactly [-2^63, 2^64-1] and nothing outside", () => {
    for (const ok of [(1n << 64n) - 1n, -(1n << 63n)])
      expect(() => protoWrite([{ field: 1, value: ok }])).not.toThrow();
    for (const bad of [1n << 64n, -(1n << 63n) - 1n])
      expect(() => protoWrite([{ field: 1, value: bad }])).toThrow(RangeError);
  });

  it("rejects invalid field numbers when writing", () => {
    expect(() => protoWrite([{ field: 0, value: 1n }])).toThrow(RangeError);
  });
});
