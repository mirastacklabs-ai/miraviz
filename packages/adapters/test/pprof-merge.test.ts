// PR5 Q01 (D-115): the pprof identical-sample merge probes at most MERGE_PROBE_CAP stored walks per hash bucket, so
// constructed hash collisions cost O(cap) per sample, never a scan of every colliding sample.
import { describe, expect, it } from "vitest";
import { protoWrite } from "@miraviz/core";
import { decodePprof } from "../src/formats/pprof.js";
import type { PprofStats } from "../src/formats/pprof.js";
import { MERGE_PROBE_CAP } from "../src/formats/profile-common.js";
import { buildPprof, rawSample } from "./helpers.js";

const N_LOC = 1 << 16;
const stats = (): PprofStats => ({
  stringsDecoded: 0,
  linesMaterialized: 0,
  idsDecoded: 0,
  probes: 0,
});

/** A pprof with N_LOC line-less locations (id i + 1, address i + 1, so table index i has frame `0x<i+1>`). */
function table(): Uint8Array {
  const parts: Uint8Array[] = [
    buildPprof({
      strings: ["", "cpu", "nanoseconds"],
      sampleTypes: [[1, 2]],
      functions: [],
      locations: [],
      samples: [],
    }),
  ];
  for (let i = 0; i < N_LOC; i++) {
    const loc = protoWrite([
      { field: 1, value: BigInt(i + 1) },
      { field: 3, value: BigInt(i + 1) },
    ]);
    parts.push(protoWrite([{ field: 4, value: loc }]));
  }
  return Buffer.concat(parts);
}

/** Distinct 3-location walks (table indices, root first) whose merge key collides: the adapter hashes a walk with
 *  32-bit FNV-1a over the indices (plus the walk length). For a pair (l0, l1) with the same top 16 bits m >>> 16 of
 *  the two-step hash m, choosing l2 = m & 0xffff gives the same third-step input for every walk. Deterministic. */
function collidingWalks(count: number): number[][] {
  const out: number[][] = [];
  let top = -1;
  for (let l0 = 0; l0 < N_LOC && out.length < count; l0++) {
    const a = Math.imul(0x811c9dc5 ^ l0, 0x01000193);
    for (let l1 = 0; l1 < N_LOC && out.length < count; l1++) {
      const m = Math.imul(a ^ l1, 0x01000193) >>> 0;
      if (top < 0) top = m >>> 16;
      if (m >>> 16 === top) out.push([l0, l1, m & 0xffff]);
    }
  }
  return out;
}

const sample = (walk: number[], value: number): Uint8Array =>
  rawSample(
    [...walk].reverse().map((li) => li + 1),
    value,
  ); // location ids are leaf first
const framesOf = (walk: number[]): string[] => walk.map((li) => `0x${(li + 1).toString(16)}`);
const sums = (rows: Array<{ stack: string[]; value: number }>): Map<string, number> => {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.stack.join(";"), (m.get(r.stack.join(";")) ?? 0) + r.value);
  return m;
};

describe("pprof merge: hash-bucket probe cap (Q01)", () => {
  const walks = collidingWalks(20);
  const head = table();

  it("finds 20 distinct colliding walks", () => {
    expect(walks).toHaveLength(20);
    expect(new Set(walks.map((w) => w.join(","))).size).toBe(20);
  });

  it("two different walks in one bucket stay separate; duplicates of each still merge", () => {
    const [a, b] = walks as [number[], number[]];
    const st = stats();
    const r = decodePprof(
      Buffer.concat([head, sample(a, 1), sample(b, 2), sample(a, 4), sample(b, 8)]),
      st,
    );
    expect(r.samples).toEqual([
      { stack: framesOf(a), value: 5 },
      { stack: framesOf(b), value: 10 },
    ]);
    expect(st.probes).toBe(1 + 1 + 2); // b probes a; a hits at once; b probes a then itself: the keys did collide
  });

  it("a collision flood stays O(cap) per sample and sums like the non-merging reference", () => {
    const dups = 50_000;
    const input: Array<{ walk: number[]; value: number }> = walks.map((w, i) => ({
      walk: w,
      value: i + 1,
    }));
    const last = walks[walks.length - 1] as number[];
    for (let i = 0; i < dups; i++) input.push({ walk: last, value: 1 });
    for (let i = 0; i < 1000; i++) input.push({ walk: walks[0] as number[], value: 3 }); // a bucket member
    const st = stats();
    const t0 = performance.now();
    const r = decodePprof(Buffer.concat([head, ...input.map((s) => sample(s.walk, s.value))]), st);
    const ms = performance.now() - t0;
    // Work: at most MERGE_PROBE_CAP stored walks compared per sample (uncapped: 20 per duplicate of the last walk).
    expect(MERGE_PROBE_CAP).toBe(8);
    expect(st.probes).toBeLessThanOrEqual(8 * input.length);
    expect(ms).toBeLessThan(10_000);
    // Results: the same per-stack sums and total as summing every input sample, nothing dropped or flagged.
    const ref = sums(input.map((s) => ({ stack: framesOf(s.walk), value: s.value })));
    expect(sums(r.samples)).toEqual(ref);
    expect(r.samples.reduce((n, s) => n + s.value, 0)).toBe(input.reduce((n, s) => n + s.value, 0));
    expect(r.truncation.truncated).toBe(false);
    // The bucket holds the first MERGE_PROBE_CAP walks: duplicates of a member merge, overflow walks stay unmerged.
    expect(r.samples[0]).toEqual({ stack: framesOf(walks[0] as number[]), value: 1 + 3000 });
    expect(r.samples).toHaveLength(walks.length + dups);
  });
});
