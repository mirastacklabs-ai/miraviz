import { describe, expect, it } from "vitest";
import { serializeSvg } from "@miraviz/core";
import type { ProfileData, ProfileDiffData, SvgNode } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import {
  FLAME_MAX_DEPTH,
  FLAME_MAX_FRAMES,
  buildFlameTree,
  flameWidgetData,
  renderFlameSvg,
} from "../src/index.js";

const trunc = { truncated: false } as unknown as ProfileData["truncation"];
const prof = (samples: Array<[string[], number]>): ProfileData => ({
  kind: "profile",
  unit: "count",
  truncation: trunc,
  samples: samples.map(([stack, value]) => ({ stack, value })),
});
const theme = getTheme("light");
interface E {
  tag?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  children?: E[];
}
const walk = (n: E, out: E[] = []): E[] => {
  out.push(n);
  for (const c of n.children ?? []) walk(c, out);
  return out;
};
const first = (n: E): string => (n.children ?? [])[0]?.text ?? "";
const texts = (n: SvgNode): string[] =>
  walk(n as E)
    .filter((x) => x.tag === "text")
    .map(first);
const frames = (n: SvgNode): E[] => ((n as E).children ?? []).filter((c) => c.tag === "g");

// 1 root, 50 children, each with 300 leaves: 15 051 frames, wider than the cap.
const wide = (): ProfileData =>
  prof(
    Array.from({ length: 50 }, (_, a) =>
      Array.from({ length: 300 }, (_, b): [string[], number] => [[`a${a}`, `b${b}`], 1]),
    ).flat(),
  );

describe("breadth-first caps", () => {
  it("truncates uniformly (whole levels first) and says so, in SVG and widget data", () => {
    const t = buildFlameTree(wide());
    const w = flameWidgetData(t);
    expect(w.nodes).toHaveLength(FLAME_MAX_FRAMES);
    expect(w.omitted).toBe(15051 - FLAME_MAX_FRAMES);
    // every depth-1 frame survives; the cut falls inside depth 2 (x order: a0..a32 leaves first)
    expect(w.nodes.filter((r) => r[1] === 1)).toHaveLength(50);
    const d2 = w.nodes.filter((r) => r[1] === 2).length;
    expect(d2).toBe(FLAME_MAX_FRAMES - 51);
    const svg = renderFlameSvg(t, theme, 1000);
    expect(texts(svg).some((s) => s === `+${15051 - FLAME_MAX_FRAMES} frames not drawn`)).toBe(
      true,
    );
    expect(frames(svg).length).toBeLessThanOrEqual(FLAME_MAX_FRAMES);
  });
  it("caps depth at FLAME_MAX_DEPTH rows, height included", () => {
    const deep = Array.from({ length: 300 }, (_, i) => `f${i}`);
    const t = buildFlameTree(prof([[deep, 10]]));
    const w = flameWidgetData(t);
    expect(Math.max(...w.nodes.map((r) => r[1] as number))).toBe(FLAME_MAX_DEPTH - 1);
    expect(w.omitted).toBe(301 - FLAME_MAX_DEPTH);
    const svg = renderFlameSvg(t, theme, 500);
    expect((svg as E).attrs?.["height"]).toBe(
      FLAME_MAX_DEPTH * theme.size.flameRowHeight + theme.size.flameRowHeight,
    );
  });
  it("no note when nothing is dropped", () => {
    const t = buildFlameTree(prof([[["a"], 1]]));
    expect(flameWidgetData(t).omitted).toBeUndefined();
    expect(texts(renderFlameSvg(t, theme, 300)).join("|")).not.toContain("not drawn");
  });
  it("tooltips cut names to 200 code points and stay bounded with 4 KB names", () => {
    const long = (i: number): string => `${i}-` + "\u{1F600}".repeat(2048);
    const t = buildFlameTree(
      prof(Array.from({ length: 10000 }, (_, i): [string[], number] => [[long(i)], 1])),
    );
    const svg = renderFlameSvg(t, theme, 100000);
    const titles = walk(svg as E)
      .filter((x) => x.tag === "title")
      .map(first);
    expect(titles.length).toBeGreaterThan(1000);
    for (const s of titles.slice(1)) {
      expect(s).toContain("… (");
      const name = s.slice(0, s.indexOf(" ("));
      expect(Array.from(name)).toHaveLength(201); // 200 code points + ellipsis
      expect(name.endsWith("…")).toBe(true);
      expect(/[\uD800-\uDBFF]$/.test(name.slice(0, -1))).toBe(false);
    }
    expect(serializeSvg(svg).length).toBeLessThan(15_000_000);
  });
});

describe("diff", () => {
  const diff: ProfileDiffData = {
    kind: "profile-diff",
    unit: "count",
    truncation: trunc,
    samples: [
      { stack: ["a"], value: 10, baseline: 5 },
      { stack: ["gone", "x"], value: 0, baseline: 5 },
    ],
    totals: { value: 10, baseline: 10 },
  };
  it("does not draw baseline-only frames and notes their count", () => {
    const t = buildFlameTree(diff);
    const w = flameWidgetData(t);
    expect(w.nodes).toHaveLength(2);
    expect(w.baselineOnly).toBe(2);
    const svg = renderFlameSvg(t, theme, 400);
    expect(texts(svg)).toContain("2 frames only in baseline (not drawn)");
    expect(frames(svg)).toHaveLength(2);
  });
  it("uses root.total as the denominator when totals.value disagrees", () => {
    const t = buildFlameTree(diff);
    const bad = { ...t, totals: { value: 1000, baseline: 10 } };
    const a = renderFlameSvg(t, theme, 400);
    const b = renderFlameSvg(bad, theme, 400);
    expect(serializeSvg(b)).toBe(serializeSvg(a));
  });
});
