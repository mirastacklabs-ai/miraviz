// Q03 (D-115): stack identity without string keys.
import { describe, expect, it } from "vitest";
import { StackIndex, distinctStacks } from "../src/stack-index.js";
import { applyTransforms, shapeOf } from "../src/index.js";
import { prof } from "./util.js";

describe("StackIndex", () => {
  it("dense first-seen indexes; prefixes, permutations and empty stacks are distinct", () => {
    const ix = new StackIndex();
    const stacks = [["a", "b"], ["a"], ["b", "a"], [], ["a", "b", "c"]];
    expect(stacks.map((s) => ix.indexOf(s))).toEqual([0, 1, 2, 3, 4]);
    expect(stacks.map((s) => ix.indexOf([...s]))).toEqual([0, 1, 2, 3, 4]); // equal content, new arrays
    expect(ix.size).toBe(5);
    expect(ix.stacks[0]).toBe(stacks[0]); // the first array seen is kept, not a copy
  });

  it("deep stacks of long names: counted without any per-sample string key", () => {
    const name = "n".repeat(1024);
    const tail = new Array<string>(50_000).fill(name);
    // 20 samples, 10 distinct: 1 GB of JSON keys under the old JSON.stringify approach. No structuredClone here
    // (the test helper run() clones its input, which would copy every name).
    const samples = Array.from({ length: 20 }, (_, i) => ({
      stack: [`r${i % 10}`, ...tail],
      value: 1,
    }));
    expect(distinctStacks(samples)).toBe(10);
    const d = prof(samples.map((s) => [s.stack, s.value]));
    expect(shapeOf(d).seriesCount).toBe(10);
    const res = applyTransforms(d, [{ op: "diff", baseline: "b" }], {
      entries: { b: prof([[samples[1]!.stack, 2]]) },
    });
    if (!res.ok) throw new Error(res.error.code);
    const o = res.output;
    if (o.kind !== "profile-diff") throw new Error();
    expect(o.samples).toHaveLength(10);
    expect(o.samples[1]!.stack).toBe(samples[1]!.stack); // shared, not copied
    expect(o.samples[1]).toMatchObject({ value: 2, baseline: 2 });
  });
});

/** Every stack hashes to one bucket: the worst case of constructed collisions (Q02). */
class Colliding extends StackIndex {
  protected override key(): number {
    return 0;
  }
}

describe("StackIndex under hash collisions (Q02)", () => {
  it("stays exact: dense first-seen indexes, repeats found, bounded compares per lookup", () => {
    const ix = new Colliding();
    const distinct = Array.from({ length: 40 }, (_, i) => ["root", `f${i}`, "leaf"]);
    expect(distinct.map((s) => ix.indexOf(s))).toEqual(distinct.map((_, i) => i));
    expect(ix.size).toBe(40);
    const before = ix.probes;
    const reps = 10_000;
    for (let r = 0; r < reps; r++) {
      const i = r % 40;
      expect(ix.indexOf([...(distinct[i] as string[])])).toBe(i);
    }
    expect(ix.size).toBe(40);
    expect(ix.stacks[39]).toBe(distinct[39]); // overflow stacks also keep the first array seen
    expect(ix.probes - before).toBeLessThanOrEqual(8 * reps); // uncapped: up to 40 per lookup
    // Prefixes, extensions and the empty stack stay distinct in the overflow too.
    expect(ix.indexOf(["root", "f39"])).toBe(40);
    expect(ix.indexOf(["root", "f39", "leaf", "x"])).toBe(41);
    expect(ix.indexOf([])).toBe(42);
    expect(ix.indexOf([])).toBe(42);
    expect(ix.indexOf(["root", "f39"])).toBe(40);
  });
});
