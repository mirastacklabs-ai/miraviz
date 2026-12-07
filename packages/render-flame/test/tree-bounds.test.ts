// Q02 (D-115): the flame tree build is bounded by FLAME_MAX_TREE_NODES; frames not built count as omitted.
import { describe, expect, it } from "vitest";
import type { FlameNode, ProfileData } from "@miraviz/core";
import { FLAME_MAX_TREE_NODES, buildFlameTree, flameWidgetData } from "../src/tree.js";

const count = (root: FlameNode): number => {
  let n = 0;
  const todo = [root];
  for (let e = todo.pop(); e !== undefined; e = todo.pop()) {
    n++;
    for (const c of e.children) todo.push(c);
  }
  return n;
};

describe("flame tree node cap", () => {
  it("20 distinct-root 100k-deep samples build at most FLAME_MAX_TREE_NODES nodes; the rest is omitted", () => {
    const tail = new Array<string>(100_000).fill("f");
    const samples = Array.from({ length: 20 }, (_, i) => ({ stack: [`r${i}`, ...tail], value: 1 }));
    const d: ProfileData = {
      kind: "profile",
      unit: "count",
      samples,
      truncation: { truncated: false, hits: [] },
    };
    const t = buildFlameTree(d);
    const frames = 20 * 100_001;
    expect(count(t.root)).toBe(FLAME_MAX_TREE_NODES + 1); // + the synthetic root
    expect(t.omitted).toBe(frames - FLAME_MAX_TREE_NODES);
    expect(t.root.total).toBe(20); // values of unbuilt frames stay in the ancestors' totals
    expect(t.maxDepth).toBe(100_001);
    const w = flameWidgetData(t);
    expect(w.omitted).toBeGreaterThanOrEqual(t.omitted as number);
    expect(w.nodes.length).toBeLessThanOrEqual(10_001);
  });

  it("a tree under the cap has no omitted field (unchanged output)", () => {
    const d: ProfileData = {
      kind: "profile",
      unit: "count",
      samples: [{ stack: ["a", "b"], value: 2 }],
      truncation: { truncated: false, hits: [] },
    };
    expect(buildFlameTree(d)).not.toHaveProperty("omitted");
  });
});
