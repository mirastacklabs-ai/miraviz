// C3 review part B (C3a): streamed element cap (Q01), clipped messages (Q09), filter regex anchoring (Q10).
import { describe, expect, it } from "vitest";
import {
  MAX_ELEMENT_BYTES,
  MAX_ELEMENT_VALUES,
  MiravizError,
  compileFilterRegex,
  streamJsonArray,
} from "../src/index.js";
import { filterRegexProblem } from "../src/spec/filter-regex.js";

const enc = new TextEncoder();
async function drain<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
const err = (p: Promise<unknown>): Promise<{ code?: string; message: string }> =>
  p.then(
    () => ({ message: "ok" }),
    (e: unknown) => {
      const d = (e as MiravizError).diagnostics?.[0];
      return { code: d?.code, message: d?.message ?? String(e) };
    },
  );

describe("Q01 streamed element cap", () => {
  it("rejects an element over maxElementBytes with E_PARSE before parsing it", async () => {
    const doc = `{"a":[[${"1,".repeat(600)}1],2]}`;
    async function* src(): AsyncIterable<Uint8Array> {
      for (let i = 0; i < doc.length; i += 64) yield enc.encode(doc.slice(i, i + 64));
    }
    const e = await err(
      drain(streamJsonArray(src(), [["a"]], { maxBytes: 1e6, maxElementBytes: 1000 })),
    );
    expect(e.code).toBe("E_PARSE");
    expect(e.message).toMatch(/value larger than 1000 bytes/);
    // The same document within the cap parses.
    const ok = await drain(
      streamJsonArray(src(), [["a"]], { maxBytes: 1e6, maxElementBytes: 2000 }),
    );
    expect(ok).toHaveLength(2);
  });

  it("caps every element at MAX_ELEMENT_BYTES (128 MiB) by default, and a looser opt cannot raise it", async () => {
    expect(MAX_ELEMENT_BYTES).toBe(128 * 1024 * 1024);
    const piece = enc.encode("x".repeat(1024 * 1024)); // 1 MiB inside one string (no value units)
    async function* huge(): AsyncIterable<Uint8Array> {
      yield enc.encode('{"a":[["');
      for (let i = 0; i < 129; i++) yield piece;
      yield enc.encode('"]]}');
    }
    for (const opts of [{ maxBytes: 1e9 }, { maxBytes: 1e9, maxElementBytes: 1e9 }]) {
      const e = await err(drain(streamJsonArray(huge(), [["a"]], opts)));
      expect(e.code).toBe("E_PARSE");
      expect(e.message).toMatch(new RegExp(`value larger than ${MAX_ELEMENT_BYTES} bytes`));
    }
  }, 60_000);

  it("caps the values of one element (objects count 4) before JSON.parse (re-review Q02)", async () => {
    expect(MAX_ELEMENT_VALUES).toBe(2 ** 24);
    const objs = (n: number) => {
      const piece = enc.encode("{},".repeat(100_000));
      return async function* (): AsyncIterable<Uint8Array> {
        yield enc.encode('{"a":[[');
        for (let i = 0; i < n; i++) yield piece;
        yield enc.encode("{}]]}");
      };
    };
    // 3.5M empty objects: 17.5M units, only ~10 MB of text
    const e = await err(drain(streamJsonArray(objs(35)(), [["a"]], { maxBytes: 1e9 })));
    expect(e.code).toBe("E_PARSE");
    expect(e.message).toMatch(/value units/);
    // 1M objects (5M units) still parse
    const ok = await drain(streamJsonArray(objs(10)(), [["a"]], { maxBytes: 1e9 }));
    expect((ok[0]?.value as unknown[]).length).toBe(1_000_001);
    // numbers count 1 each: 2^24 + 1 commas are refused
    const nums = enc.encode("1,".repeat(2 ** 20));
    async function* many(): AsyncIterable<Uint8Array> {
      yield enc.encode('{"a":[[');
      for (let i = 0; i < 17; i++) yield nums;
      yield enc.encode("1]]}");
    }
    expect((await err(drain(streamJsonArray(many(), [["a"]], { maxBytes: 1e9 })))).code).toBe(
      "E_PARSE",
    );
  }, 60_000);

  it.each([0, -5, NaN, Infinity])(
    "a non-positive or non-finite maxElementBytes (%s) falls back to the ceiling (re-review Q03)",
    async (m) => {
      async function* src(): AsyncIterable<Uint8Array> {
        yield enc.encode('{"a":[[1,2],3]}');
      }
      const out = await drain(
        streamJsonArray(src(), [["a"]], { maxBytes: 1e6, maxElementBytes: m }),
      );
      expect(out).toHaveLength(2);
    },
  );
});

describe("Q09 untrusted values in messages are clipped", () => {
  it("a 200k-character key is cut to ~100 characters in the E_PARSE message", async () => {
    const key = "k".repeat(200_000);
    const doc = enc.encode(`{"${key}" 1}`);
    async function* src(): AsyncIterable<Uint8Array> {
      yield doc;
    }
    const e = await err(drain(streamJsonArray(src(), [["a", "b"]], { maxBytes: 1e6 })));
    expect(e.code).toBe("E_PARSE");
    expect(e.message.length).toBeLessThan(300);
  });
});

describe("Q10 filter regex stays anchored", () => {
  it.each(["a)|(.*", ")", "a)(b", "(a))"])("rejects the unbalanced ) in %j", (p) => {
    expect(filterRegexProblem(p)).toMatch(/parenthes/);
  });
  it("still accepts balanced groups and escaped or class parentheses", () => {
    for (const p of ["(a)|(b)", "\\)", "[)]", "(?:a)(b)", "((a)b)"]) {
      expect(filterRegexProblem(p)).toBeUndefined();
    }
  });
  it("compileFilterRegex applies the same checks, so direct callers cannot break the anchors", () => {
    expect(() => compileFilterRegex("a)|(.*")).toThrow(SyntaxError);
    expect(() => compileFilterRegex("(a+)+")).toThrow(SyntaxError);
    expect(() => compileFilterRegex("a".repeat(257))).toThrow(SyntaxError);
    expect(compileFilterRegex("a|b").test("b")).toBe(true);
  });
});

describe("re-review Q06 canonicalJson of a sparse array", () => {
  it("writes holes as null (valid JSON), dense arrays unchanged", async () => {
    const { canonicalJson } = await import("../src/index.js");
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [, 1, , 2];
    expect(canonicalJson(sparse)).toBe("[null,1,null,2]");
    expect(canonicalJson(new Array(2))).toBe("[null,null]");
    expect(canonicalJson([1, undefined, "a"])).toBe('[1,null,"a"]');
  });
});
