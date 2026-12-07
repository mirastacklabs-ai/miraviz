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

  it("maxDepth counts only the depth actually built past the node cap (Q06)", () => {
    const tail = new Array<string>(99_999).fill("f");
    // 5 x 100k distinct nodes fill the cap exactly; then a 300k-deep sample on a new root builds nothing, and one
    // that follows r0's built path builds nothing past its 100k existing frames.
    const samples = [
      ...Array.from({ length: 5 }, (_, i) => ({ stack: [`r${i}`, ...tail], value: 1 })),
      { stack: ["new", ...new Array<string>(300_000).fill("g")], value: 1 },
      { stack: ["r0", ...tail, "x", "y"], value: 1 },
    ];
    const d: ProfileData = {
      kind: "profile",
      unit: "count",
      samples,
      truncation: { truncated: false, hits: [] },
    };
    const t = buildFlameTree(d);
    expect(count(t.root)).toBe(FLAME_MAX_TREE_NODES + 1);
    expect(t.omitted).toBe(300_001 + 2);
    expect(t.maxDepth).toBe(100_000);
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
