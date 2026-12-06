import { describe, expect, it } from "vitest";
import { pprofAdapter } from "../src/formats/pprof.js";
import { OPTS, buildPprof, chunks, cpuPprof, gz, one } from "./helpers.js";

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
    it("E_PARSE: value count differs from sample types", async () => {
      expect(await code(parse(cpuPprof({ samples: [{ locs: [1n], values: [1n] }] })))).toBe(
        "E_PARSE",
      );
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
    it("detects from a truncated head", () => {
      const g = gz(cpuPprof());
      expect(pprofAdapter.detect({ head: g.subarray(0, g.length - 20) })).toBe(true);
    });
  });
});
