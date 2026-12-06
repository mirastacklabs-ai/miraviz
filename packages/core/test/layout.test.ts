import { themes } from "@miraviz/themes";
import { describe, expect, it } from "vitest";
import type { SvgElement, SvgNode } from "../src/index.js";
import { composeSvg } from "../src/index.js";

// M7b: geometry of every layout form (columns 1..4, plan §7 / contracts §3.8, §5.9), independent of compose.ts's
// own formulas: cells are parsed back out of the composed tree.
const HEADER = 72;
const MAX_PANELS = 12; // spec limit (contracts §3.2)

interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
  bodyX: number;
  bodyY: number;
}
const isEl = (n: SvgNode): n is SvgElement => "tag" in n;

function cells(root: SvgNode): Cell[] {
  const svg = root as SvgElement;
  const out: Cell[] = [];
  for (const g of svg.children ?? []) {
    if (!isEl(g) || g.tag !== "g" || g.attrs?.["transform"] === undefined) continue;
    const m = /^translate\(([\d.]+),([\d.]+)\)$/.exec(String(g.attrs["transform"]));
    const frame = (g.children ?? []).find((c): c is SvgElement => isEl(c) && c.tag === "rect");
    const body = (g.children ?? []).find(
      (c): c is SvgElement => isEl(c) && c.tag === "g" && c.attrs?.["transform"] !== undefined,
    );
    const bm = /^translate\(([\d.]+),([\d.]+)\)$/.exec(String(body?.attrs?.["transform"]));
    out.push({
      x: Number(m?.[1]),
      y: Number(m?.[2]),
      w: Number(frame?.attrs?.["width"]),
      h: Number(frame?.attrs?.["height"]),
      bodyX: Number(bm?.[1]),
      bodyY: Number(bm?.[2]),
    });
  }
  return out;
}

function make(
  n: number,
  columns: 1 | 2 | 3 | 4,
  width: number,
  theme: "light" | "dark",
  hs: number[],
) {
  return composeSvg({
    width,
    columns,
    theme: themes[theme],
    header: { title: "T", ask: "A", meta: "M" },
    panels: Array.from({ length: n }, (_, i) => ({
      title: `p${i}`,
      rationale: "r",
      body: { tag: "rect", attrs: { width: 1, height: 1 } } as SvgNode,
      height: hs[i % hs.length] as number,
    })),
  });
}

describe("layout geometry", () => {
  const widths = [480, 1200, 1900];
  const heightSets = [[140], [320], [140, 320, 90, 500]];
  for (const theme of ["light", "dark"] as const) {
    for (const columns of [1, 2, 3, 4] as const) {
      for (const width of widths) {
        it(`${theme}: ${columns} column(s), width ${width}: 1..${MAX_PANELS} panels never overlap and stay inside`, () => {
          const t = themes[theme];
          const gap = t.space.gap;
          const pad = t.space.panelPadding;
          for (const hs of heightSets) {
            for (let n = 1; n <= MAX_PANELS; n++) {
              const root = make(n, columns, width, theme, hs);
              const cs = cells(root);
              expect(cs).toHaveLength(n);
              const cellW = (width - (columns + 1) * gap) / columns;
              const total = (root as SvgElement).attrs?.["height"] as number;
              for (const [i, c] of cs.entries()) {
                expect(c.w).toBeCloseTo(cellW, 1);
                expect(c.x).toBeCloseTo(gap + (i % columns) * (cellW + gap), 1);
                expect(c.x).toBeGreaterThanOrEqual(gap - 0.01);
                expect(c.x + c.w).toBeLessThanOrEqual(width - gap + 0.01);
                expect(c.y).toBeGreaterThanOrEqual(HEADER + gap);
                expect(c.y + c.h).toBeLessThanOrEqual(total - gap + 0.01);
                // the body starts below the title block, inside the padding, and fits its cell
                expect(c.bodyX).toBeCloseTo(pad, 1);
                const bodyH = hs[i % hs.length] as number;
                expect(c.bodyY + bodyH + pad).toBeLessThanOrEqual(c.h + 0.01);
                // the title block clears the body
                expect(c.bodyY).toBe(pad + t.font.sizeTitle + 4 + t.font.sizeSmall + 8);
              }
              for (let i = 0; i < n; i++) {
                for (let j = i + 1; j < n; j++) {
                  const a = cs[i] as Cell;
                  const b = cs[j] as Cell;
                  const sepX = a.x + a.w + gap - 0.02 <= b.x || b.x + b.w + gap - 0.02 <= a.x;
                  const sepY = a.y + a.h + gap - 0.02 <= b.y || b.y + b.h + gap - 0.02 <= a.y;
                  expect(sepX || sepY, `cells ${i} and ${j} overlap`).toBe(true);
                }
              }
            }
          }
        });
      }
    }
  }

  it("a single panel fills one column of the grid and ignores the unused columns' width rule", () => {
    // 4 columns but 1 panel: the panel keeps a quarter-width cell at the left (no stretching, deterministic)
    const [c] = cells(make(1, 4, 1200, "light", [320]));
    expect(c).toMatchObject({ x: 16, y: 88 });
    expect(c?.w).toBeCloseTo((1200 - 5 * 16) / 4, 2);
  });

  it("panels fill the grid row by row in spec order", () => {
    const cs = cells(make(7, 3, 1200, "light", [100]));
    expect(cs.map((c) => [Math.round(c.x), c.y])).toEqual(
      [0, 1, 2, 0, 1, 2, 0].map((col, i) => [
        Math.round(16 + col * (378.67 + 16)),
        88 + Math.floor(i / 3) * (162 + 16),
      ]),
    );
  });

  it("rows are as tall as their tallest cell and the document height closes after the last row", () => {
    const cs = cells(make(4, 2, 1200, "dark", [100, 300]));
    expect(cs[0]?.h).toBe(cs[1]?.h); // 50+300+12 = 362 for both
    expect(cs[0]?.h).toBe(362);
    expect(cs[2]?.h).toBe(cs[3]?.h);
    const root = make(4, 2, 1200, "dark", [100, 300]);
    expect((root as SvgElement).attrs?.["height"]).toBe(88 + 362 + 16 + 362 + 16);
  });

  it("is deterministic", () => {
    expect(JSON.stringify(make(5, 3, 1200, "dark", [140, 320]))).toBe(
      JSON.stringify(make(5, 3, 1200, "dark", [140, 320])),
    );
  });
});
