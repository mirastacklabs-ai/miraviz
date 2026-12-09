import { describe, expect, it } from "vitest";
import {
  JsonReader,
  MAX_ELEMENT_VALUES,
  MAX_MEMBER_BYTES,
  MiravizError,
  isValueCapError,
  streamJsonArray,
} from "../src/index.js";
import type { JsonValue } from "../src/index.js";

const enc = new TextEncoder();
async function* chunked(bytes: Uint8Array, size: number): AsyncIterable<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
const reader = (text: string | Uint8Array, size = 1 << 20, maxBytes = 1 << 30): JsonReader =>
  new JsonReader(chunked(typeof text === "string" ? enc.encode(text) : text, size), { maxBytes });
const fail = async (p: Promise<unknown>): Promise<{ code: string; message: string }> =>
  p.then(
    () => ({ code: "ok", message: "" }),
    (e: MiravizError) => ({
      code: e.diagnostics[0]?.code ?? "?",
      message: e.diagnostics[0]?.message ?? "",
    }),
  );

/** Walks a whole document with the pull API, rebuilding it. */
async function walk(r: JsonReader): Promise<JsonValue> {
  const c = await r.peek();
  if (c === "{") {
    await r.enter();
    const o: { [k: string]: JsonValue } = {};
    for (let k = await r.nextKey(100); k !== undefined; k = await r.nextKey(100))
      o[k] = await walk(r);
    return o;
  }
  if (c === "[") {
    await r.enter();
    const a: JsonValue[] = [];
    while (await r.nextItem()) a.push(await walk(r));
    return a;
  }
  return r.value(100);
}

const DOC = {
  a: [1, 2.5, -3e2, true, false, null, 'x]}"\\y', []],
  b: { c: {}, d: [[], [{}], { e: "é😀" }], "k]ey": 0 },
  s: "tail",
  n: 12345,
};

describe("JsonReader", () => {
  it.each([1, 7, 65536])("walks nested values identically at chunk size %i", async (size) => {
    const text = ` \n${JSON.stringify(DOC, null, 1)}\n `;
    const r = reader(text, size);
    expect(await walk(r)).toEqual(DOC);
    await r.end();
    await r.close();
  });

  it.each([1, 3, 64])(
    "skip crosses strings and scalars split between chunks (size %i)",
    async (size) => {
      const text =
        '{"x":"a]}\\"\\\\b[{","y":[1,{"z":"]"}, 123456789],"n":-12.5e3,"t":true,"w":"q"}';
      const r = reader(text, size);
      await r.enter();
      for (const k of ["x", "y", "n", "t"]) {
        expect(await r.nextKey(10)).toBe(k);
        await r.skip();
      }
      expect(await r.nextKey(10)).toBe("w");
      expect(await r.value(10)).toBe("q");
      expect(await r.nextKey(10)).toBeUndefined();
      await r.end();
    },
  );

  it("skip keeps the depth check but not the byte or unit counts", async () => {
    const wide = `[${"{},".repeat(MAX_ELEMENT_VALUES / 4 + 10)}{}]`;
    const r = reader(wide, 1 << 16);
    await r.skip(); // would be a unit-cap error as a value
    await r.end();
    expect((await fail(reader(wide, 1 << 16).value(1 << 30))).message).toContain("value units");
    const deep = "[".repeat(600) + "]".repeat(600);
    expect((await fail(reader(deep).skip())).message).toContain("nesting too deep");
  });

  it("caps values by bytes and by units, and isValueCapError tells them apart", async () => {
    const e1 = await fail(reader('"abcdefghij"').value(5));
    expect(e1).toMatchObject({ code: "E_PARSE" });
    expect(e1.message).toContain("value larger than 5 bytes");
    const many = `[${"{},".repeat(MAX_ELEMENT_VALUES / 4 + 10)}{}]`;
    const caught = async (p: Promise<unknown>): Promise<unknown> => p.catch((e: unknown) => e);
    const c1 = await caught(reader('"abcdefghij"').value(5));
    const c2 = await caught(reader(many, 1 << 16).value(1 << 30));
    expect(isValueCapError(c1)).toBe(true);
    expect(isValueCapError(c2)).toBe(true);
    expect(isValueCapError(await caught(reader("[1,").value(100)))).toBe(false);
    expect(isValueCapError(await caught(reader("[1 2]").value(100)))).toBe(false);
    expect(isValueCapError(new Error("value larger than 5 bytes"))).toBe(false);
    // same code and same text, built by hand: not a cap error (the marker is on the instance, not the text)
    const e1b = c1 as MiravizError;
    const twin = new MiravizError(e1b.diagnostics);
    expect(twin.diagnostics).toEqual(e1b.diagnostics);
    expect(isValueCapError(twin)).toBe(false);
    expect(
      isValueCapError(new MiravizError("E_PARSE", "invalid JSON: value larger than 5 bytes")),
    ).toBe(false);
    expect(isValueCapError(undefined)).toBe(false);
    expect(isValueCapError(new MiravizError("E_FILE_TOO_LARGE", "value larger than 5 bytes"))).toBe(
      false,
    );
    // streamJsonArray's own cap error counts too
    const sj = streamJsonArray(chunked(enc.encode('[{"aaaaaaaaaa":1}]'), 4), [[]], {
      maxBytes: 1 << 20,
      maxElementBytes: 5,
    });
    const c3 = await caught(
      (async () => {
        for await (const _ of sj) void _;
      })(),
    );
    expect(isValueCapError(c3)).toBe(true);
    expect(MAX_MEMBER_BYTES).toBe(1048576);
  });

  it("clamps value() to MAX_ELEMENT_BYTES", async () => {
    const r = reader('"ok"');
    expect(await r.value(Number.MAX_SAFE_INTEGER)).toBe("ok");
  });

  it.each([
    ["missing comma in an object", '{"a":1 "b":2}', "object"],
    ["missing comma in an array", "[1 2]", "array"],
    ["missing colon", '{"a" 1}', "object"],
    ["non-string key", "{1:2}", "object"],
    ["trailing comma then close", '{"a":1,}', "object"],
    ["end inside an object", '{"a":1', "object"],
    ["end inside an array", "[1,2", "array"],
    ["empty input", "", "value"],
    ["trailing data", "[] 1", "end"],
  ])("E_PARSE: %s", async (_n, text, kind) => {
    const r = reader(text, 2);
    const run = async (): Promise<void> => {
      if (kind === "end") {
        await r.enter();
        await r.nextItem();
        await r.end();
      } else if (kind === "value") await r.value(10);
      else await walk(r);
    };
    expect((await fail(run())).code).toBe("E_PARSE");
  });

  it("enter() on a scalar is E_PARSE", async () => {
    expect((await fail(reader("12").enter())).code).toBe("E_PARSE");
  });

  it("accepts a BOM and rejects bad UTF-8", async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"a":1}')]);
    expect(await walk(reader(bom, 2))).toEqual({ a: 1 });
    const bad = new Uint8Array([0x22, 0xff, 0xfe, 0x22]);
    expect((await fail(reader(bad).value(10))).code).toBe("E_PARSE");
  });

  it("maxBytes is E_FILE_TOO_LARGE", async () => {
    const r = reader('["aaaaaaaaaaaaaaaa"]', 4, 8);
    expect((await fail(walk(r))).code).toBe("E_FILE_TOO_LARGE");
  });

  it("close() returns the iterator, once", async () => {
    let returned = 0;
    const it: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: false, value: enc.encode("[1,2,3]") }),
        return: () => {
          returned++;
          return Promise.resolve({ done: true, value: undefined });
        },
      }),
    };
    const r = new JsonReader(it, { maxBytes: 100 });
    await r.enter();
    await r.nextItem();
    await r.close();
    await r.close();
    expect(returned).toBe(1);
  });
});
