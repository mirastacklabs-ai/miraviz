// Hostile-input bounds for the pprof and .cpuprofile adapters (PR5, D-115). Assertions are structural (work
// counters, kept frames, array identity), never heap size or wall-clock.
import { describe, expect, it } from "vitest";
import { protoWrite } from "@miraviz/core";
import { decodePprof, pprofAdapter, readIdWindow } from "../src/formats/pprof.js";
import type { PprofStats } from "../src/formats/pprof.js";
import { cpuprofileAdapter, cpuprofileSamples } from "../src/formats/cpuprofile.js";
import type { CpuprofileStats } from "../src/formats/cpuprofile.js";
import { MAX_PROFILE_ENTRIES } from "../src/formats/profile-common.js";
import { OPTS, buildPprof, chunks, cpuPprof, packed } from "./helpers.js";

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );
const parse = (b: Uint8Array) => pprofAdapter.parse(chunks(b, 1 << 20), OPTS);
const stats = (): PprofStats => ({ stringsDecoded: 0, linesMaterialized: 0 });
const HIT = [{ limit: "maxStackDepth", max: 100_000 }];
type S = { stack: string[]; value: number };

/** cpuPprof() with one hand-built sample message appended (top-level fields concatenate). */
const withSample = (fields: Array<{ field: number; value: bigint | Uint8Array }>): Uint8Array =>
  Buffer.concat([cpuPprof({ samples: [] }), protoWrite([{ field: 2, value: protoWrite(fields) }])]);
const VALS = { field: 2, value: packed([1n, 5n]) };

describe("pprof bounds", () => {
  it("(a) a location of 200k lines naming one 64 KB function: one decode, root-most 100k lines, built once", () => {
    const big = "F".repeat(64 * 1024);
    const raw = buildPprof({
      strings: ["", "cpu", "nanoseconds", big],
      sampleTypes: [[1, 2]],
      functions: [[1n, 3]],
      locations: [[1n, 0x10n, new Array<bigint>(200_000).fill(1n)]],
      samples: Array.from({ length: 150 }, () => ({ locs: [1n], values: [1n] })),
    });
    const st = stats();
    const r = decodePprof(raw, st);
    expect(r.truncated).toBe(true);
    expect(r.samples).toHaveLength(100); // 100 x 100k = the 10M-frame budget
    expect(r.samples[0]?.stack).toHaveLength(100_000);
    expect(r.samples[0]?.stack.every((f) => f === big)).toBe(true);
    expect(r.samples.reduce((n, s) => n + s.stack.length, 0)).toBeLessThanOrEqual(10_000_000);
    expect(st.stringsDecoded).toBe(2); // the unit and the one name, each once
    expect(st.linesMaterialized).toBe(100_000); // never the leaf-side 100k, never again per sample
  });

  it("a sample past the remaining budget is dropped whole and stops the walk; kept frames stay within it", () => {
    const raw = buildPprof({
      strings: ["", "cpu", "nanoseconds", "f"],
      sampleTypes: [[1, 2]],
      functions: [[1n, 3]],
      locations: [[1n, 1n, new Array<bigint>(60_000).fill(1n)]],
      samples: Array.from({ length: 200 }, () => ({ locs: [1n], values: [1n] })),
    });
    const st = stats();
    const r = decodePprof(raw, st);
    expect(r.samples).toHaveLength(166); // floor(10M / 60k)
    expect(r.samples.reduce((n, s) => n + s.stack.length, 0)).toBe(166 * 60_000);
    expect(r.truncated).toBe(true);
    expect(st.linesMaterialized).toBe(60_000);
  });

  it("many distinct deep locations: lines built only for kept samples, at most the depth cap each", () => {
    const n = 10;
    const raw = buildPprof({
      strings: ["", "cpu", "nanoseconds", "f"],
      sampleTypes: [[1, 2]],
      functions: [[1n, 3]],
      locations: Array.from({ length: n }, (_, i) => [
        BigInt(i + 1),
        1n,
        new Array<bigint>(150_000).fill(1n),
      ]) as Array<[bigint, bigint, bigint[]]>,
      // Each sample: a distinct deep location on top of location 1 (root): 150k + 150k frames → cut to 100k.
      samples: Array.from({ length: n - 1 }, (_, i) => ({
        locs: [BigInt(i + 2), 1n],
        values: [1n],
      })),
    });
    const st = stats();
    const r = decodePprof(raw, st);
    // Only the root location (1) is ever reached: 100k frames fill each stack before the leaf location.
    expect(r.samples).toHaveLength(n - 1);
    expect(st.linesMaterialized).toBe(100_000);
    expect(r.truncated).toBe(true);
  });

  it("packed location ids: truncated, over-long and over-64-bit varints are E_PARSE", async () => {
    const ff = (k: number) => new Array<number>(k).fill(0xff);
    for (const bytes of [[0x81], [...ff(10), 0x01], [...ff(9), 0x02], [0x01, 0x80]]) {
      const raw = withSample([{ field: 1, value: Uint8Array.from(bytes) }, VALS]);
      expect(await code(parse(raw))).toBe("E_PARSE");
    }
    // An over-64-bit packed value is E_PARSE too, even when its low 64 bits (here 1) would be valid.
    const v = withSample([
      { field: 1, value: packed([1n]) },
      { field: 2, value: Uint8Array.from([0x01, 0x81, ...new Array<number>(8).fill(0x80), 0x02]) },
    ]);
    expect(await code(parse(v))).toBe("E_PARSE");
  });

  it("full 64-bit, sparse and duplicate ids resolve exactly; the last duplicate wins", async () => {
    const max = 2n ** 64n - 1n;
    const raw = buildPprof({
      strings: ["", "cpu", "nanoseconds", "a", "b", "c"],
      sampleTypes: [[1, 2]],
      functions: [
        [2n ** 53n + 1n, 3],
        [2n ** 53n, 4],
        [7n, 5],
      ],
      locations: [
        [max, 1n, [2n ** 53n + 1n]], // "a"
        [5n, 2n, [2n ** 53n]], // "b" (shadowed)
        [5n, 3n, [7n]], // "c": last wins
      ],
      samples: [{ locs: [5n, max], values: [3n], packed: true }],
    });
    const r = await parse(raw);
    expect((r.dataset as { samples: S[] }).samples).toEqual([{ stack: ["a", "c"], value: 3 }]);
  });

  it("mixed packed and unpacked location ids keep file order; labels are skipped", async () => {
    const label = protoWrite([
      { field: 1, value: 1n },
      { field: 2, value: 2n },
    ]);
    const raw = withSample([
      { field: 1, value: 3n }, // leaf
      { field: 3, value: label },
      { field: 1, value: packed([2n]) },
      { field: 1, value: 1n }, // root
      VALS,
    ]);
    const r = await parse(raw);
    expect((r.dataset as { samples: S[] }).samples).toEqual([
      { stack: ["main", "work", "helper"], value: 5 },
    ]);
  });

  it("readIdWindow stores only the ids after the skipped prefix, never more", () => {
    const max = 2n ** 64n - 1n;
    const ids = [10n, 11n, 12n, 13n, 14n, 15n, max];
    const msg = protoWrite([
      { field: 1, value: 10n },
      { field: 1, value: packed([11n, 12n, 13n]) },
      { field: 2, value: packed([1n]) },
      { field: 1, value: 14n },
      { field: 1, value: packed([15n, max]) },
    ]);
    const got = (skip: number) => {
      const lo = new Uint32Array(10).fill(0xdeadbeef);
      const hi = new Uint32Array(10).fill(0xdeadbeef);
      const k = readIdWindow(msg, 0, msg.length, skip, lo, hi);
      const out = Array.from({ length: k }, (_, i) => (BigInt(hi[i]!) << 32n) | BigInt(lo[i]!));
      return { k, out, rest: [...lo.subarray(k), ...hi.subarray(k)] };
    };
    for (const skip of [0, 2, 4, 6, 7]) {
      const { k, out, rest } = got(skip);
      expect(k).toBe(ids.length - skip);
      expect(out).toEqual(ids.slice(skip));
      expect(rest.every((x) => x === 0xdeadbeef)).toBe(true); // nothing stored past the window
    }
    // A 1M-id packed run: only the last 3 are stored.
    const long = protoWrite([{ field: 1, value: packed(new Array<bigint>(1_000_000).fill(9n)) }]);
    const lo = new Uint32Array(4).fill(7);
    const hi = new Uint32Array(4).fill(7);
    expect(readIdWindow(long, 0, long.length, 1_000_000 - 3, lo, hi)).toBe(3);
    expect([...lo]).toEqual([9, 9, 9, 7]);
  });

  it("E_PARSE past MAX_PROFILE_ENTRIES table entries; exactly the cap is accepted", async () => {
    const head = protoWrite([
      { field: 1, value: protoWrite([{ field: 1, value: 0n }]) }, // one sample type
    ]);
    const strings = (n: number) => {
      const b = new Uint8Array(head.length + 2 * n);
      b.set(head);
      for (let i = head.length; i < b.length; i += 2) b[i] = 0x32; // field 6, empty string
      return b;
    };
    expect(await code(parse(strings(MAX_PROFILE_ENTRIES)))).toBe("ok");
    expect(await code(parse(strings(MAX_PROFILE_ENTRIES + 1)))).toBe("E_PARSE");
    const locs = new Uint8Array(head.length + 2 * (MAX_PROFILE_ENTRIES + 1));
    locs.set(head);
    for (let i = head.length; i < locs.length; i += 2) locs[i] = 0x22; // field 4, empty location
    expect(await code(parse(locs))).toBe("E_PARSE");
  }, 30_000);
});

/** A chain of nodes 1..depth (node d has depth d) plus `extra` leaves under node `under`. */
function chain(depth: number, under: number, extra: number) {
  const names = new Map<number, string>();
  const parent = new Map<number, number>();
  for (let i = 1; i <= depth; i++) {
    names.set(i, `f${i}`);
    if (i > 1) parent.set(i, i - 1);
  }
  const leaves: number[] = [];
  for (let k = 0; k < extra; k++) {
    const id = depth + 1 + k;
    names.set(id, `leaf${k}`);
    parent.set(id, under);
    leaves.push(id);
  }
  return { names, parent, childParent: new Map<number, number>(), leaves };
}
const cstats = (): CpuprofileStats => ({ stacksBuilt: 0, framesBuilt: 0 });

describe("cpuprofile bounds", () => {
  it("(b) 200 siblings at depth 100k: 100 kept, the rest dropped before any stack is built", () => {
    const c = chain(99_999, 99_999, 200);
    const st = cstats();
    const r = cpuprofileSamples({ ...c, samples: c.leaves, deltas: c.leaves.map(() => 1) }, st);
    expect(r.samples).toHaveLength(100);
    expect(r.samples[0]?.stack).toHaveLength(100_000);
    expect(r.truncated).toBe(true);
    expect(st.stacksBuilt).toBe(100);
    expect(st.framesBuilt).toBe(10_000_000);
  });

  it("(c) 1k children at depth 100 001: one shared array, charged per kept sample", () => {
    const c = chain(100_000, 100_000, 1000);
    const st = cstats();
    const r = cpuprofileSamples({ ...c, samples: c.leaves, deltas: c.leaves.map(() => 1) }, st);
    expect(r.samples).toHaveLength(100); // 100 x 100k frames = the budget
    const first = r.samples[0]?.stack;
    expect(first).toHaveLength(100_000);
    expect(r.samples.every((s) => s.stack === first)).toBe(true);
    expect(st.stacksBuilt).toBe(1);
    expect(st.framesBuilt).toBe(100_000);
    expect(r.truncated).toBe(true);
  });

  it("repeat samples of one node merge without a new charge; budget overflow drops later new nodes only", () => {
    const c = chain(100_000, 1, 3);
    const deep = 100_000;
    // 150 hits on the deep node (one output sample), then three shallow leaves: nothing is cut.
    const samples = [...new Array<number>(150).fill(deep), ...c.leaves];
    const r = cpuprofileSamples({ ...c, samples, deltas: samples.map(() => 1) });
    expect(r.truncated).toBe(false);
    expect(r.samples.map((s) => s.value)).toEqual([150_000, 1000, 1000, 1000]);
  });

  it("budget via parse: children at depth 100 001 keep 100 samples sharing one array", async () => {
    const n = 100_000;
    const nodes: unknown[] = Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      callFrame: { functionName: "f" },
      ...(i > 0 ? { parent: i } : {}),
    }));
    for (let k = 1; k <= 150; k++) {
      nodes.push({ id: n + k, callFrame: { functionName: "leaf" }, parent: n });
    }
    const leaves = Array.from({ length: 150 }, (_, k) => n + 1 + k);
    const text = JSON.stringify({ nodes, samples: leaves, timeDeltas: leaves.map(() => 1) });
    const r = await cpuprofileAdapter.parse(chunks(text, 1 << 16), OPTS);
    const ss = (r.dataset as { samples: S[] }).samples;
    expect(ss).toHaveLength(100);
    expect(ss.every((s) => s.stack === ss[0]?.stack)).toBe(true);
    expect(r.dataset.truncation.hits).toEqual(HIT);
  });

  it("children lists set the parent (first listing wins; an explicit parent wins)", async () => {
    const text = JSON.stringify({
      nodes: [
        { id: 1, callFrame: { functionName: "a" }, children: [3] },
        { id: 2, callFrame: { functionName: "b" }, children: [3, 4] },
        { id: 3, callFrame: { functionName: "c" } },
        { id: 4, callFrame: { functionName: "d" }, parent: 3 },
      ],
      samples: [3, 4],
      timeDeltas: [1, 1],
    });
    const r = await cpuprofileAdapter.parse(chunks(text, 5), OPTS);
    expect((r.dataset as { samples: S[] }).samples.map((s) => s.stack)).toEqual([
      ["a", "c"],
      ["a", "c", "d"],
    ]);
  });
});
