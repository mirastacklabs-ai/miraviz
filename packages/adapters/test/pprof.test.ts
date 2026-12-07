import { describe, expect, it } from "vitest";
import { pprofAdapter } from "../src/formats/pprof.js";
import { protoWrite } from "@miraviz/core";
import { OPTS, buildPprof, chunks, cpuPprof, gz, one, packed, rawLocation } from "./helpers.js";

const parse = (b: Uint8Array, opts = OPTS) => pprofAdapter.parse(chunks(b, 13), opts);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );

describe("pprof adapter", () => {
  it("parses gzip and raw input identically, last sample type by default", async () => {
    const raw = cpuPprof();
    const a = await parse(gz(raw));
    const b = await parse(raw);
    expect(a).toEqual(b);
    expect(a.format).toBe("pprof");
    expect(a.dataset).toEqual({
      kind: "profile",
      unit: "cpu-ns",
      truncation: { truncated: false, hits: [] },
      samples: [
        { stack: ["main", "work"], value: 300 },
        { stack: ["main", "work", "helper"], value: 100 },
      ],
    });
  });

  it("honours default_sample_type (string index of the type name)", async () => {
    const r = await parse(cpuPprof({ defaultSampleType: 1 })); // "samples"/"count"
    expect(r.dataset).toMatchObject({ unit: "count" });
    expect((r.dataset as { samples: unknown[] }).samples).toEqual([
      { stack: ["main", "work"], value: 3 },
      { stack: ["main", "work", "helper"], value: 1 },
    ]);
  });

  it.each([
    ["microseconds", 1e3],
    ["milliseconds", 1e6],
    ["seconds", 1e9],
  ])("scales %s to cpu-ns", async (unit, k) => {
    const b = buildPprof({
      strings: ["", "cpu", unit, "f"],
      sampleTypes: [[1, 2]],
      functions: [[1n, 3]],
      locations: [[1n, 1n, [1n]]],
      samples: [{ locs: [1n], values: [2n] }],
    });
    const r = await parse(b);
    expect(r.dataset).toMatchObject({ unit: "cpu-ns", samples: [{ stack: ["f"], value: 2 * k }] });
  });

  it("maps bytes to bytes and other units to count", async () => {
    const mk = (u: string) =>
      buildPprof({
        strings: ["", "alloc", u, "f"],
        sampleTypes: [[1, 2]],
        functions: [[1n, 3]],
        locations: [[1n, 1n, [1n]]],
        samples: [{ locs: [1n], values: [5n] }],
      });
    expect((await parse(mk("bytes"))).dataset).toMatchObject({ unit: "bytes" });
    expect((await parse(mk("objects"))).dataset).toMatchObject({ unit: "count" });
  });

  it("uses 0x<address> for frames without a function name", async () => {
    const b = buildPprof({
      strings: ["", "cpu", "nanoseconds"],
      sampleTypes: [[1, 2]],
      functions: [],
      locations: [
        [1n, 0xdeadbeefn, []],
        [2n, 0x10n, [9n]], // unknown function id
      ],
      samples: [{ locs: [1n, 2n], values: [7n] }],
    });
    const r = await parse(b);
    expect((r.dataset as { samples: unknown[] }).samples).toEqual([
      { stack: ["0x10", "0xdeadbeef"], value: 7 },
    ]);
  });

  it("expands inlined functions root to leaf", async () => {
    // location 1 holds lines [inner, outer] (line 0 = innermost); location 2 is its callee side.
    const b = buildPprof({
      strings: ["", "cpu", "nanoseconds", "outer", "inner", "leaf", "caller"],
      sampleTypes: [[1, 2]],
      functions: [
        [1n, 3],
        [2n, 4],
        [3n, 5],
        [4n, 6],
      ],
      locations: [
        [1n, 1n, [3n]],
        [2n, 2n, [2n, 1n]], // inner inlined into outer
        [3n, 3n, [4n]],
      ],
      samples: [{ locs: [1n, 2n, 3n], values: [10n] }],
    });
    const r = await parse(b);
    expect((r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack).toEqual([
      "caller",
      "outer",
      "inner",
      "leaf",
    ]);
  });

  it("drops non-positive values and empty stacks", async () => {
    const r = await parse(
      cpuPprof({
        samples: [
          { locs: [1n], values: [0n, 0n] },
          { locs: [], values: [1n, 5n] },
          { locs: [1n], values: [1n, 9n] },
        ],
      }),
    );
    expect((r.dataset as { samples: unknown[] }).samples).toEqual([{ stack: ["main"], value: 9 }]);
  });

  it("treats missing trailing values as 0 (short value list)", async () => {
    const short = { locs: [1n], values: [5n] };
    const a = await parse(cpuPprof({ samples: [short, { locs: [2n, 1n], values: [1n, 7n] }] }));
    // default type is the last one: the short sample has no value for it and is dropped
    expect((a.dataset as { samples: unknown[] }).samples).toEqual([
      { stack: ["main", "work"], value: 7 },
    ]);
    const b = await parse(cpuPprof({ defaultSampleType: 1, samples: [short] }));
    expect((b.dataset as { samples: unknown[] }).samples).toEqual([{ stack: ["main"], value: 5 }]);
  });

  it("rounds scaled cpu-ns values to integers", async () => {
    const b = buildPprof({
      strings: ["", "cpu", "microseconds", "f"],
      sampleTypes: [[1, 2]],
      functions: [[1n, 3]],
      locations: [[1n, 1n, [1n]]],
      samples: [{ locs: [1n], values: [3n] }],
    });
    const v = (await parse(b)).dataset as { samples: Array<{ value: number }> };
    expect(Number.isInteger(v.samples[0]?.value)).toBe(true);
  });

  it("is deterministic across chunking", async () => {
    const raw = gz(cpuPprof());
    const a = await pprofAdapter.parse(chunks(raw, 1), OPTS);
    const b = await pprofAdapter.parse(one(raw), OPTS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  describe("errors", () => {
    it("E_PARSE: not a protobuf", async () => {
      expect(await code(parse(new TextEncoder().encode("hello world, not protobuf")))).toBe(
        "E_PARSE",
      );
    });
    it("E_PARSE: corrupt gzip body", async () => {
      const g = gz(cpuPprof());
      expect(await code(parse(g.subarray(0, g.length - 12)))).toBe("E_PARSE");
    });
    it("E_PARSE: no sample types", async () => {
      expect(await code(parse(new Uint8Array(0)))).toBe("E_PARSE");
    });
    it("E_PARSE: unknown location", async () => {
      expect(await code(parse(cpuPprof({ samples: [{ locs: [99n], values: [1n, 1n] }] })))).toBe(
        "E_PARSE",
      );
    });
    it("E_PARSE: more values than sample types (packed and unpacked)", async () => {
      for (const packed of [false, true]) {
        const s = { locs: [1n], values: [1n, 1n, 1n], packed };
        expect(await code(parse(cpuPprof({ samples: [s] })))).toBe("E_PARSE");
      }
    });
    it("a stack with more than 100k locations is cut and flagged (maxStackDepth), not E_PARSE", async () => {
      // Location 1 is "main" (root side); the extra leaf-most entries are dropped, the root-most kept.
      const locs = Array.from({ length: 100_001 }, () => 1n);
      const s = { locs, values: [1n, 1n], packed: true };
      const r = await parse(cpuPprof({ samples: [s] }));
      expect(r.dataset.truncation).toEqual({
        truncated: true,
        hits: [{ limit: "maxStackDepth", max: 100_000 }],
      });
      expect((r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack).toHaveLength(
        100_000,
      );
      // The leaf-most location is dropped, never the root: a leaf "helper" (location 3) over 100 000 x "main".
      const leafy = { locs: [3n, ...locs.slice(1)], values: [1n, 1n], packed: true };
      const r3 = await parse(cpuPprof({ samples: [leafy] }));
      const st = (r3.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack ?? [];
      expect(st).toHaveLength(100_000);
      expect(new Set(st)).toEqual(new Set(["main"]));
      const ok = { locs: locs.slice(1), values: [1n, 1n], packed: true };
      const r2 = await parse(cpuPprof({ samples: [ok] }));
      expect(r2.dataset.truncation).toEqual({ truncated: false, hits: [] });
    });
    it("inlined expansion past 100k frames is cut to the root-most 100k and flagged", async () => {
      const funcs = Array.from({ length: 60_000 }, () => 1n);
      const locations: Array<[bigint, bigint, bigint[]]> = [
        [1n, 1n, funcs],
        [2n, 2n, funcs],
      ];
      const s = { locs: [1n, 2n], values: [1n, 1n] };
      const r = await parse(cpuPprof({ locations, samples: [s] }));
      expect(r.dataset.truncation.hits).toEqual([{ limit: "maxStackDepth", max: 100_000 }]);
      expect((r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack).toHaveLength(
        100_000,
      );
    });
    it("a multi-MB packed location run keeps only the last (root-most) 100k and is flagged (Q01)", async () => {
      // 5M one-byte varints (5 MB). Leaf-first: the first entries are leaf-side and dropped without decoding.
      const n = 5_000_000;
      const locs: bigint[] = new Array<bigint>(n).fill(1n);
      locs[0] = 3n; // leaf "helper" is on the dropped side
      locs[n - 1] = 2n; // root-most kept entry
      const s = { locs, values: [1n, 1n], packed: true };
      const r = await parse(cpuPprof({ samples: [s] }), { ...OPTS, maxBytes: 64 * 1024 * 1024 });
      const st = (r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack ?? [];
      expect(st).toHaveLength(100_000);
      expect(st[0]).toBe("work");
      expect(st[1]).toBe("main");
      expect(st).not.toContain("helper");
      expect(r.dataset.truncation.hits).toEqual([{ limit: "maxStackDepth", max: 100_000 }]);
    }, 60_000);
    it("an unpacked location list longer than the cap is cut the same way", async () => {
      const locs: bigint[] = new Array<bigint>(250_001).fill(1n);
      locs[0] = 3n;
      const r = await parse(cpuPprof({ samples: [{ locs, values: [1n, 1n] }] }));
      const st = (r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack ?? [];
      expect(st).toHaveLength(100_000);
      expect(st).not.toContain("helper");
    });
    it("a total-frames budget stops inlined-line amplification and flags maxStackDepth (Q02)", async () => {
      // 25 distinct 100k-line locations, one sample each: each costs 100 000 + 8 of the 2M-frame budget.
      const head = cpuPprof({ locations: [], samples: [] });
      const parts: Uint8Array[] = [head];
      for (let i = 1; i <= 25; i++) {
        parts.push(rawLocation(i, 1, 100_000));
        parts.push(
          protoWrite([
            {
              field: 2,
              value: protoWrite([
                { field: 1, value: BigInt(i) },
                { field: 2, value: packed([1n, 1n]) },
              ]),
            },
          ]),
        );
      }
      const r = await parse(Buffer.concat(parts));
      expect((r.dataset as { samples: unknown[] }).samples).toHaveLength(19); // floor(2M / 100 008)
      expect(r.dataset.truncation.hits).toEqual([{ limit: "maxStackDepth", max: 100_000 }]);
    }, 60_000);
    it("E_PARSE: sample value that is too large or sums past 2^53", async () => {
      const big = 2n ** 53n;
      expect(await code(parse(cpuPprof({ samples: [{ locs: [1n], values: [1n, big] }] })))).toBe(
        "E_PARSE",
      );
      const half = 2n ** 52n;
      const s = (v: bigint) => ({ locs: [1n], values: [1n, v] });
      expect(await code(parse(cpuPprof({ samples: [s(half), s(half), s(half)] })))).toBe("E_PARSE");
    });
    it("E_FILE_TOO_LARGE: compressed bytes over the cap", async () => {
      const g = gz(cpuPprof());
      expect(await code(parse(g, { ...OPTS, maxBytes: g.length - 1 }))).toBe("E_FILE_TOO_LARGE");
    });
    it("E_FILE_TOO_LARGE: decompressed bytes over the cap", async () => {
      const raw = cpuPprof({
        strings: ["", "samples", "count", "cpu", "nanoseconds", "main", "work", "x".repeat(5000)],
      });
      const g = gz(raw);
      expect(g.length).toBeLessThan(raw.length / 4);
      expect(await code(parse(g, { ...OPTS, maxBytes: 1000 }))).toBe("E_FILE_TOO_LARGE");
    });
  });

  describe("detect", () => {
    it("detects gzipped pprof, not raw pprof, not other gzip", () => {
      const head = (b: Uint8Array) => ({ head: b.subarray(0, 65536) });
      expect(pprofAdapter.detect(head(gz(cpuPprof())))).toBe(true);
      expect(pprofAdapter.detect(head(cpuPprof()))).toBe(false);
      expect(pprofAdapter.detect(head(gz('{"a":1}')))).toBe(false);
      expect(pprofAdapter.detect(head(gz("a;b 1\n")))).toBe(false);
      expect(pprofAdapter.detect(head(Uint8Array.of(0x1f, 0x8b, 0, 0)))).toBe(false);
      expect(pprofAdapter.detect(head(new Uint8Array(0)))).toBe(false);
    });
    it("detects a legitimate large profile (head inflates past the 1 MiB bound)", () => {
      const samples = Array.from({ length: 150_000 }, () => ({ locs: [1n], values: [1n, 1n] }));
      const raw = cpuPprof({ samples });
      const g = gz(raw);
      expect(raw.length).toBeGreaterThan(1024 * 1024);
      expect(g.length).toBeLessThan(65536);
      expect(pprofAdapter.detect({ head: g })).toBe(true);
    });
    it("a gzip bomb head is bounded, pure and never throws", () => {
      const bomb = gz(new Uint8Array(40 * 1024 * 1024));
      expect(bomb.length).toBeLessThan(65536);
      expect(pprofAdapter.detect({ head: bomb })).toBe(false);
      const prefixed = gz(Buffer.concat([cpuPprof(), new Uint8Array(40 * 1024 * 1024)]));
      expect(pprofAdapter.detect({ head: prefixed })).toBe(true);
    });
    it("detects from a truncated head", () => {
      const g = gz(cpuPprof());
      expect(pprofAdapter.detect({ head: g.subarray(0, g.length - 20) })).toBe(true);
    });
  });
});
