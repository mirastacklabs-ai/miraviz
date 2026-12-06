import { describe, expect, it } from "vitest";
import { serializeSvg } from "@miraviz/core";
import type { ProfileData, ProfileDiffData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { expectGolden } from "../../../tests/support/golden.js";
import {
  FLAME_MAX_DEPTH,
  FLAME_WIDGET_JS,
  buildFlameTree,
  flameWidgetData,
  renderFlameSvg,
} from "../src/index.js";
import { fnv1a } from "../src/svg.js";

const trunc = { truncated: false } as unknown as ProfileData["truncation"];
const prof = (
  samples: Array<[string[], number]>,
  unit: ProfileData["unit"] = "cpu-ns",
): ProfileData => ({
  kind: "profile",
  unit,
  truncation: trunc,
  samples: samples.map(([stack, value]) => ({ stack, value })),
});
const diffOf = (
  samples: Array<[string[], number, number]>,
  unit: ProfileData["unit"] = "cpu-ns",
): ProfileDiffData => ({
  kind: "profile-diff",
  unit,
  truncation: trunc,
  samples: samples.map(([stack, value, baseline]) => ({ stack, value, baseline })),
  totals: {
    value: samples.reduce((a, s) => a + s[1], 0),
    baseline: samples.reduce((a, s) => a + s[2], 0),
  },
});

const SMALL = prof([
  [["main", "work", "parse"], 6_000_000],
  [["main", "work", "encode"], 3_000_000],
  [["main", "idle"], 1_000_000],
  [["runtime", "gc"], 2_000_000],
  [["main", "work"], 500_000],
]);
const HOSTILE = "<img src=x onerror=alert(1)></script>&amp; \"'";
const svgOf = (
  d: ProfileData | ProfileDiffData,
  theme: "light" | "dark" = "light",
  w = 600,
): string => serializeSvg(renderFlameSvg(buildFlameTree(d), getTheme(theme), w));

describe("buildFlameTree", () => {
  it("merges samples under a synthetic root with name-sorted children", () => {
    const t = buildFlameTree(SMALL);
    expect(t.root.name).toBe("all");
    expect(t.root.total).toBe(12_500_000);
    expect(t.totals).toEqual({ value: 12_500_000 });
    expect(t.maxDepth).toBe(3);
    expect(t.diff).toBe(false);
    expect(t.root.children.map((c) => c.name)).toEqual(["main", "runtime"]);
    const work = t.root.children[0]?.children[1];
    expect(work).toMatchObject({ name: "work", total: 9_500_000, self: 500_000 });
    expect(work?.children.map((c) => c.name)).toEqual(["encode", "parse"]);
    expect(work).not.toHaveProperty("baselineTotal");
  });
  it("carries baselines for a diff, including baseline-only frames", () => {
    const t = buildFlameTree(
      diffOf([
        [["a", "b"], 5, 1],
        [["a", "c"], 0, 4],
      ]),
    );
    expect(t.diff).toBe(true);
    expect(t.totals).toEqual({ value: 5, baseline: 5 });
    const a = t.root.children[0];
    expect(a).toMatchObject({ total: 5, baselineTotal: 5, self: 0, baselineSelf: 0 });
    expect(a?.children[1]).toMatchObject({
      name: "c",
      total: 0,
      baselineTotal: 4,
      baselineSelf: 4,
    });
  });
  it("handles an empty profile", () => {
    const t = buildFlameTree(prof([]));
    expect(t.root).toMatchObject({ name: "all", total: 0, children: [] });
    expect(t.maxDepth).toBe(0);
    expect(svgOf(prof([]))).toContain("<svg");
  });
});

describe("flameWidgetData", () => {
  it("emits pre-order rows with sorted unique names", () => {
    const w = flameWidgetData(buildFlameTree(SMALL));
    expect(w.names).toEqual(["all", "encode", "gc", "idle", "main", "parse", "runtime", "work"]);
    expect(w.nodes[0]).toEqual([0, 0, 12_500_000, 0]);
    expect(w.nodes.map((r) => [w.names[r[0] as number], r[1]])).toEqual([
      ["all", 0],
      ["main", 1],
      ["idle", 2],
      ["work", 2],
      ["encode", 3],
      ["parse", 3],
      ["runtime", 1],
      ["gc", 2],
    ]);
  });
  it("adds baseline columns for a diff", () => {
    const w = flameWidgetData(buildFlameTree(diffOf([[["a"], 5, 2]])));
    expect(w.diff).toBe(true);
    expect(w.totals).toEqual({ value: 5, baseline: 2 });
    expect(w.nodes).toEqual([
      [1, 0, 5, 0, 2, 0],
      [0, 1, 5, 5, 2, 2],
    ]);
  });
});

describe("renderFlameSvg", () => {
  it("small profile golden (light and dark)", () => {
    expectGolden("render-flame/small-light.svg", svgOf(SMALL));
    expectGolden("render-flame/small-dark.svg", svgOf(SMALL, "dark"));
  });
  it("is byte-identical across runs", () => {
    expect(svgOf(SMALL)).toBe(svgOf(SMALL));
    const t = buildFlameTree(SMALL);
    const a = serializeSvg(renderFlameSvg(t, getTheme("light"), 600));
    const b = serializeSvg(
      renderFlameSvg(buildFlameTree(structuredClone(SMALL)), getTheme("light"), 600),
    );
    expect(a).toBe(b);
  });
  it("lays out x proportional to total, root at the top, row height from the theme", () => {
    const svg = svgOf(SMALL);
    const rects = [...svg.matchAll(/<rect ([^>]*)\/>/g)].map((m) => m[1] as string);
    expect(rects[0]).toContain('width="600"');
    expect(rects[0]).toContain('y="0"');
    expect(rects[0]).toContain('height="18"');
    // "main" is 10.5 of 12.5 => 504 px, at depth 1
    expect(rects[1]).toContain('width="504"');
    expect(rects[1]).toContain('y="18"');
    expect(svg).toContain('height="72"');
  });
  it("colours by FNV-1a palette index", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
    const light = getTheme("light");
    const idx = fnv1a("main") % 8;
    expect(svgOf(SMALL)).toContain(`fill="${light.flame[idx]}"`);
  });
  it("drops nodes narrower than 0.5 px and cuts labels with an ellipsis", () => {
    const d = prof([
      [["big", "a_rather_long_frame_name_here"], 100_000],
      [["tiny"], 1],
    ]);
    const svg = svgOf(d, "light", 120);
    expect(svg).not.toContain(">tiny<");
    expect(svg).not.toContain("<title>tiny");
    expect(svg).toMatch(/<text [^>]*>a_rather_long…<\/text>|<text [^>]*>[^<]*…<\/text>/);
    expect(svg).not.toContain("a_rather_long_frame_name_here</text>");
  });
  it("deep profile golden: depth is capped", () => {
    const stack = Array.from({ length: FLAME_MAX_DEPTH + 20 }, (_, i) => `f${i}`);
    const t = buildFlameTree(prof([[stack, 1000]]));
    expect(t.maxDepth).toBe(FLAME_MAX_DEPTH + 20);
    const svg = serializeSvg(renderFlameSvg(t, getTheme("light"), 400));
    expect(svg.match(/<rect /g)?.length).toBe(FLAME_MAX_DEPTH);
    expect(svg).toContain(`>f${FLAME_MAX_DEPTH - 2}</text>`);
    expect(svg).not.toContain(`>f${FLAME_MAX_DEPTH - 1}</text>`);
    expectGolden("render-flame/deep-light.svg", svg);
  });
  it("diff golden: colour by delta, clamped at +-10 points", () => {
    const d = diffOf([
      [["main", "slower"], 60, 20],
      [["main", "faster"], 10, 50],
      [["main", "same"], 30, 30],
    ]);
    const svg = svgOf(d);
    const l = getTheme("light").diverging;
    expect(svg).toContain(`fill="${l.positive}"`); // +40 points, clamped
    expect(svg).toContain(`fill="${l.negative}"`); // -40 points, clamped
    expect(svg).toContain(`fill="${l.neutral}"`); // 0
    expect(svg).toContain("baseline");
    expectGolden("render-flame/diff-light.svg", svg);
    expectGolden("render-flame/diff-dark.svg", svgOf(d, "dark"));
  });
  it("hostile frame names golden: escaped, nothing injected", () => {
    const d = prof([
      [[HOSTILE, `${HOSTILE}2`], 10],
      [["ok"], 5],
    ]);
    const svg = svgOf(d, "light", 800);
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("</script");
    expect(svg).toContain("&lt;img src=x onerror=alert(1)&gt;&lt;/script&gt;&amp;amp;");
    expect(svg).toContain("\"'");
    expect(svg.match(/<svg /g)?.length).toBe(1);
    expectGolden("render-flame/hostile-light.svg", svg);
    const t = buildFlameTree(diffOf([[[HOSTILE], 2, 1]]));
    expectGolden(
      "render-flame/hostile-diff-dark.svg",
      serializeSvg(renderFlameSvg(t, getTheme("dark"), 800)),
    );
  });
});

describe("FLAME_WIDGET_JS", () => {
  it("is browser safe", () => {
    expect(FLAME_WIDGET_JS).not.toMatch(/<\/script|<!--/i);
    expect(FLAME_WIDGET_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(FLAME_WIDGET_JS).not.toMatch(
      /fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\/(?!www\.w3\.org)/,
    );
    expect(FLAME_WIDGET_JS).not.toMatch(/setAttribute\(["'`](on|href|src)/);
    expect(FLAME_WIDGET_JS).toContain("miravizWidgets.flame");
  });
});
