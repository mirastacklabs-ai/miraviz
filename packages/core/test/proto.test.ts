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

  it("rejects invalid field numbers when writing", () => {
    expect(() => protoWrite([{ field: 0, value: 1n }])).toThrow(RangeError);
  });
});
