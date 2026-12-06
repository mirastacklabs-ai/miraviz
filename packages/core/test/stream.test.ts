import { describe, expect, it } from "vitest";
import { MiravizError, readJsonLines, streamJsonArray } from "../src/index.js";

const enc = new TextEncoder();

async function* chunks(parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield p;
}
/** Splits `bytes` into pieces of `size` bytes (may cut inside tokens and UTF-8 sequences). */
function split(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size));
  return out;
}
async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

const PROM = {
  status: "success",
  data: {
    resultType: "matrix",
    result: [
      {
        metric: { __name__: "up", job: 'a"b' },
        values: [
          [1, "1"],
          [2, "0"],
        ],
      },
      { metric: { job: "é😀" }, values: [] },
      { metric: {}, values: [[3, "NaN"]] },
    ],
  },
  trailer: [1, 2, { x: "]" }],
};

describe("streamJsonArray", () => {
  const bytes = enc.encode(JSON.stringify(PROM));

  it.each([1, 2, 3, 7, 64, 100000])(
    "emits elements and other members with chunk size %i",
    async (size) => {
      const events = await collect(
        streamJsonArray(chunks(split(bytes, size)), [["data", "result"]], { maxBytes: 1e6 }),
      );
      expect(events).toEqual([
        { path: ["status"], value: "success" },
        { path: ["data", "resultType"], value: "matrix" },
        { path: ["data", "result", 0], value: PROM.data.result[0] },
        { path: ["data", "result", 1], value: PROM.data.result[1] },
        { path: ["data", "result", 2], value: PROM.data.result[2] },
        { path: ["trailer"], value: PROM.trailer },
      ]);
    },
  );

  it("supports several array paths and a root array", async () => {
    const doc = enc.encode('{"a":[1,2],"b":{"c":[{"x":1}]},"d":[9]}');
    const events = await collect(
      streamJsonArray(chunks(split(doc, 5)), [["a"], ["b", "c"]], { maxBytes: 1e6 }),
    );
    expect(events).toEqual([
      { path: ["a", 0], value: 1 },
      { path: ["a", 1], value: 2 },
      { path: ["b", "c", 0], value: { x: 1 } },
      { path: ["d"], value: [9] },
    ]);
    const root = await collect(
      streamJsonArray(chunks(split(enc.encode('[ {"a":1} , 2 ,"s" ]'), 3)), [[]], {
        maxBytes: 1e6,
      }),
    );
    expect(root).toEqual([
      { path: [0], value: { a: 1 } },
      { path: [1], value: 2 },
      { path: [2], value: "s" },
    ]);
  });

  it("handles empty arrays, a missing path and primitive tails", async () => {
    expect(
      await collect(streamJsonArray(chunks([enc.encode('{"a":[]}')]), [["a"]], { maxBytes: 99 })),
    ).toEqual([]);
    expect(
      await collect(streamJsonArray(chunks([enc.encode('{"x":1}')]), [["a"]], { maxBytes: 99 })),
    ).toEqual([{ path: ["x"], value: 1 }]);
    expect(
      await collect(streamJsonArray(chunks([enc.encode("42")]), [["a"]], { maxBytes: 99 })),
    ).toEqual([{ path: [], value: 42 }]);
  });

  it("strips a UTF-8 BOM", async () => {
    const doc = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode("[1]")]);
    expect(await collect(streamJsonArray(chunks([doc]), [[]], { maxBytes: 99 }))).toEqual([
      { path: [0], value: 1 },
    ]);
  });

  it("throws E_FILE_TOO_LARGE once cumulative bytes exceed maxBytes", async () => {
    const run = collect(
      streamJsonArray(chunks(split(bytes, 10)), [["data", "result"]], { maxBytes: 50 }),
    );
    await expect(run).rejects.toMatchObject({ diagnostics: [{ code: "E_FILE_TOO_LARGE" }] });
  });

  it("accepts input exactly at the limit", async () => {
    const doc = enc.encode("[1,2]");
    const out = await collect(streamJsonArray(chunks([doc]), [[]], { maxBytes: doc.length }));
    expect(out).toHaveLength(2);
  });

  it.each(['{"a":[1,2}', '{"a":[1,2]', '{"a":[1 2]}', "[1,]", '{"a":1,}', '{"a":[1]} x', "", "{"])(
    "throws E_PARSE on malformed input %j",
    async (text) => {
      const run = collect(
        streamJsonArray(chunks(split(enc.encode(text), 2)), [["a"], []], { maxBytes: 99 }),
      );
      const err = await run.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MiravizError);
      expect((err as MiravizError).diagnostics[0]?.code).toBe("E_PARSE");
    },
  );

  it("rejects a non-array member over 1 MiB", async () => {
    const big = enc.encode(JSON.stringify({ blob: "x".repeat(1024 * 1024 + 10), a: [1] }));
    const run = collect(streamJsonArray(chunks(split(big, 65536)), [["a"]], { maxBytes: 1e8 }));
    await expect(run).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });

  it("streams large arrays element by element without a per-element size limit", async () => {
    const element = { s: "y".repeat(2 * 1024 * 1024) };
    const doc = enc.encode(JSON.stringify({ a: [element, element] }));
    const out = await collect(
      streamJsonArray(chunks(split(doc, 65536)), [["a"]], { maxBytes: 1e8 }),
    );
    expect(out).toHaveLength(2);
  });
});

describe("readJsonLines", () => {
  const lines = ['{"a":1}', '{"b":"é😀"}', "", "  ", "[1,2]", '"x"'];
  const doc = enc.encode(`${lines.join("\n")}`);

  it.each([1, 3, 8, 1000])("yields each non-blank line (chunk size %i)", async (size) => {
    const out = await collect(
      readJsonLines(chunks(split(doc, size)), { maxBytes: 1e6, maxLineBytes: 1000 }),
    );
    expect(out).toEqual([{ a: 1 }, { b: "é😀" }, [1, 2], "x"]);
  });

  it("handles CRLF and a trailing newline", async () => {
    const out = await collect(
      readJsonLines(chunks([enc.encode('{"a":1}\r\n{"a":2}\r\n')]), {
        maxBytes: 99,
        maxLineBytes: 99,
      }),
    );
    expect(out).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("enforces maxLineBytes (line without newline too)", async () => {
    const long = enc.encode(`{"a":"${"x".repeat(50)}"}\n`);
    await expect(
      collect(readJsonLines(chunks(split(long, 7)), { maxBytes: 1e6, maxLineBytes: 20 })),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
    await expect(
      collect(
        readJsonLines(chunks([enc.encode('{"a":1}\n{"a":"' + "x".repeat(40))]), {
          maxBytes: 1e6,
          maxLineBytes: 20,
        }),
      ),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });

  it("accepts a line exactly at maxLineBytes", async () => {
    const out = await collect(
      readJsonLines(chunks([enc.encode("[1,2]\n")]), { maxBytes: 99, maxLineBytes: 5 }),
    );
    expect(out).toEqual([[1, 2]]);
  });

  it("enforces maxBytes with E_FILE_TOO_LARGE", async () => {
    await expect(
      collect(readJsonLines(chunks(split(doc, 4)), { maxBytes: 10, maxLineBytes: 1000 })),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_FILE_TOO_LARGE" }] });
  });

  it("reports the line number of invalid JSON", async () => {
    const run = collect(
      readJsonLines(chunks([enc.encode('{"a":1}\n{oops}\n')]), { maxBytes: 99, maxLineBytes: 99 }),
    );
    await expect(run).rejects.toThrow(/line 2/);
  });
});

describe("streamJsonArray member limit and encoding edges", () => {
  const MIB = 1024 * 1024;
  // a string member of exactly `bytes` UTF-8 bytes of JSON text (the two quotes count)
  const member = (bytes: number): string => `"${"x".repeat(bytes - 2)}"`;

  it("accepts a non-array member of exactly 1 MiB and rejects one byte more", async () => {
    const ok = enc.encode(`{"blob":${member(MIB)},"a":[1]}`);
    const out = await collect(
      streamJsonArray(chunks(split(ok, 65536)), [["a"]], { maxBytes: 1e8 }),
    );
    expect(out.map((e) => e.path)).toEqual([["blob"], ["a", 0]]);
    const over = enc.encode(`{"blob":${member(MIB + 1)},"a":[1]}`);
    await expect(
      collect(streamJsonArray(chunks(split(over, 65536)), [["a"]], { maxBytes: 1e8 })),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });

  it("strips a BOM that is split across chunks of one byte", async () => {
    const doc = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"a":[1,2]}')]);
    const out = await collect(streamJsonArray(chunks(split(doc, 1)), [["a"]], { maxBytes: 99 }));
    expect(out).toEqual([
      { path: ["a", 0], value: 1 },
      { path: ["a", 1], value: 2 },
    ]);
  });

  it("throws E_PARSE for a multibyte sequence truncated at end of input", async () => {
    await expect(
      collect(streamJsonArray(chunks([Uint8Array.from([0x22, 0xc3])]), [[]], { maxBytes: 99 })),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });

  it("emits a null or object value found at an array path as one member", async () => {
    expect(
      await collect(streamJsonArray(chunks([enc.encode('{"a":null}')]), [["a"]], { maxBytes: 99 })),
    ).toEqual([{ path: ["a"], value: null }]);
    expect(
      await collect(
        streamJsonArray(chunks([enc.encode('{"a":{"x":[1]}}')]), [["a"]], { maxBytes: 99 }),
      ),
    ).toEqual([{ path: ["a"], value: { x: [1] } }]);
  });

  it("closes the source (calls return) when the consumer stops early", async () => {
    const src = spySource(split(enc.encode("[1,2,3,4,5,6,7,8]"), 2));
    for await (const e of streamJsonArray(src.iterable, [[]], { maxBytes: 99 })) {
      expect(e.path).toEqual([0]);
      break;
    }
    expect(src.returned()).toBe(1);
  });

  it("closes the source once when the input is malformed", async () => {
    const src = spySource(split(enc.encode("[1,,"), 1));
    await expect(collect(streamJsonArray(src.iterable, [[]], { maxBytes: 99 }))).rejects.toThrow();
    expect(src.returned()).toBe(1);
  });
});

describe("readJsonLines edges", () => {
  it("strips a BOM at the start, also when it arrives one byte at a time", async () => {
    const doc = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"a":1}\n{"a":2}\n')]);
    for (const size of [1, 2, 100]) {
      const out = await collect(
        readJsonLines(chunks(split(doc, size)), { maxBytes: 99, maxLineBytes: 99 }),
      );
      expect(out, `chunk size ${size}`).toEqual([{ a: 1 }, { a: 2 }]);
    }
  });

  it("throws E_PARSE for a multibyte sequence truncated at end of input", async () => {
    await expect(
      collect(
        readJsonLines(chunks([Uint8Array.from([0x22, 0xc3])]), { maxBytes: 99, maxLineBytes: 99 }),
      ),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
  });

  it("accepts input of exactly maxBytes and rejects one byte more", async () => {
    const doc = enc.encode('{"a":1}\n[2]\n');
    const ok = await collect(
      readJsonLines(chunks(split(doc, 3)), { maxBytes: doc.length, maxLineBytes: 99 }),
    );
    expect(ok).toEqual([{ a: 1 }, [2]]);
    await expect(
      collect(readJsonLines(chunks(split(doc, 3)), { maxBytes: doc.length - 1, maxLineBytes: 99 })),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_FILE_TOO_LARGE" }] });
  });

  it("closes the source (calls return) when the consumer stops early", async () => {
    const src = spySource(split(enc.encode("1\n2\n3\n4\n5\n6\n"), 2));
    for await (const v of readJsonLines(src.iterable, { maxBytes: 99, maxLineBytes: 99 })) {
      expect(v).toBe(1);
      break;
    }
    expect(src.returned()).toBe(1);
  });
});

/** An async iterable over `parts` that counts calls to `return()`. */
function spySource(parts: Uint8Array[]): {
  iterable: AsyncIterable<Uint8Array>;
  returned(): number;
} {
  let returned = 0;
  return {
    returned: () => returned,
    iterable: {
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next: async () =>
            i < parts.length
              ? { done: false as const, value: parts[i++] as Uint8Array }
              : { done: true as const, value: undefined },
          return: async () => {
            returned++;
            return { done: true as const, value: undefined };
          },
        };
      },
    },
  };
}
