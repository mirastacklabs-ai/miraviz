import { describe, expect, it } from "vitest";
import { timeAxisLabelLayout, timeTickValues } from "../src/option/common.js";
import { buildOption, renderOptionSvg } from "../src/index.js";
import { input, metricAt, T0 } from "./fixtures.js";

// M7b: x-axis tick labels must not overlap at the rendered panel width (the golden multi-panel SVG had overlaps).
// Boxes are estimated with the renderer's own char-width rule (0.6 x font size per char, contracts §5.7).
const CHAR_WIDTH = 0.6;
const FONT = 11;
const MIN_GAP = 8; // px of clear space the estimate must leave between neighbouring labels
const TIME_LABEL = /^(\d{4}-\d\d-\d\d( \d\d:\d\d(:\d\d)?)?|\d\d-\d\d \d\d:\d\d)$/;

function xLabelBoxes(svg: string): Array<{ x0: number; x1: number; text: string }> {
  const out: Array<{ x0: number; x1: number; text: string }> = [];
  for (const m of svg.matchAll(
    /<text[^>]*transform="translate\(([\d.-]+) ([\d.-]+)\)"[^>]*>([^<]*)<\/text>/g,
  )) {
    const text = m[3] as string;
    if (!TIME_LABEL.test(text)) continue;
    const w = text.length * CHAR_WIDTH * FONT;
    const x = Number(m[1]);
    out.push({ x0: x - w / 2, x1: x + w / 2, text });
  }
  return out.sort((a, b) => a.x0 - b.x0);
}

function render(
  width: number,
  spanMs: number,
  chart: "line" | "area" | "bar" = "line",
  offsetMs = 0,
): string {
  const n = 30;
  const points = Array.from(
    { length: n },
    (_, i) => [T0 + offsetMs + Math.round((i * spanMs) / (n - 1)), i % 7] as [number, number],
  );
  const i = input(chart, [metricAt([{ labels: { a: "x" }, points }])], {
    target: "svg",
    ...(chart === "bar" ? { intent: "log-volume" as const } : {}),
  });
  i.size = { width, height: 320 };
  return renderOptionSvg(buildOption(i), i.size, 0);
}

const SPANS: Array<[string, number]> = [
  ["seconds (YYYY-MM-DD HH:mm:ss)", 4 * 60_000],
  ["seconds, 232 s", 232_000],
  ["minutes (MM-DD HH:mm)", 6 * 3_600_000],
  ["days (YYYY-MM-DD)", 20 * 86_400_000],
];

describe("x-axis tick labels do not overlap", () => {
  for (const chart of ["line", "area", "bar"] as const) {
    for (const [name, span] of SPANS) {
      for (const width of [220, 300, 355, 560, 1176]) {
        it(`${chart} ${name} at ${width}px`, () => {
          const boxes = xLabelBoxes(render(width, span, chart));
          expect(boxes.length).toBeGreaterThanOrEqual(width >= 560 ? 2 : 1);
          for (let k = 1; k < boxes.length; k++) {
            const prev = boxes[k - 1]!;
            const cur = boxes[k]!;
            expect(cur.x0, `${prev.text} vs ${cur.text}`).toBeGreaterThanOrEqual(prev.x1 + MIN_GAP);
          }
          for (const b of boxes) {
            expect(b.x0).toBeGreaterThanOrEqual(-1);
            expect(b.x1).toBeLessThanOrEqual(width + 1);
          }
        });
      }
    }
  }

  it("a wide panel keeps more labels than a narrow one", () => {
    const narrow = xLabelBoxes(render(300, 4 * 60_000)).length;
    const wide = xLabelBoxes(render(1176, 4 * 60_000)).length;
    expect(wide).toBeGreaterThan(narrow);
  });

  it("lands on the intended tick step (4 min span, 1176 px: 1 min ticks)", () => {
    const boxes = xLabelBoxes(render(1176, 4 * 60_000));
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    const t = (x: string) => Date.parse(x.replace(" ", "T") + "Z");
    for (let k = 1; k < boxes.length; k++) {
      expect(t(boxes[k]!.text) - t(boxes[k - 1]!.text)).toBe(60_000);
    }
    expect(timeAxisLabelLayout("s", 1176, 11, 240_000).splitNumber).toBe(
      Math.round((240_000 / (60_000 * 1.1)) * 1e6) / 1e6,
    );
  });

  // C-Q01: ECharts widens a bar axis by half a bar; crossing an hour/day/year boundary used to leave one tick.
  it("bar charts keep several ticks when the padded extent crosses a boundary", () => {
    for (const offset of [0, 30_000, -30_000, 1_800_000, -43_200_000, 86_400_000 * 100]) {
      for (const [, span] of SPANS) {
        const boxes = xLabelBoxes(render(1176, span, "bar", offset));
        expect(boxes.length, `offset ${offset} span ${span}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("is deterministic", () => {
    expect(render(560, 4 * 60_000)).toBe(render(560, 4 * 60_000));
  });
});

describe("timeAxisLabelLayout degenerate input (D-88)", () => {
  const ok = timeAxisLabelLayout("s", 560, 11, 240_000);
  for (const [name, w, span] of [
    ["width 0", 0, 240_000],
    ["width NaN", Number.NaN, 240_000],
    ["negative width", -5, 240_000],
    ["negative span", 560, -1000],
    ["NaN span", 560, Number.NaN],
    ["zero span", 560, 0],
  ] as const) {
    it(`${name} falls back to splitNumber 5 and finite margins`, () => {
      const l = timeAxisLabelLayout("s", w, 11, span);
      expect(l.splitNumber).toBe(5);
      expect(Number.isFinite(l.left) && Number.isFinite(l.right)).toBe(true);
      expect(l.left).toBe(ok.left);
    });
  }
  it("span under 1 s clamps splitNumber to the 0.5 floor", () => {
    expect(timeAxisLabelLayout("s", 560, 11, 500).splitNumber).toBe(0.5);
  });
  it("span over 10 years stays finite and is rounded to 6 decimals", () => {
    const l = timeAxisLabelLayout("day", 560, 11, 11 * 365 * 86_400_000);
    expect(Number.isFinite(l.splitNumber)).toBe(true);
    expect(l.splitNumber).toBeGreaterThanOrEqual(1);
    expect(l.splitNumber).toBe(Math.round(l.splitNumber * 1e6) / 1e6);
  });
});

describe("timeTickValues calendar steps (C3c Q08)", () => {
  it("keeps years 0-99 in their own century (Date.UTC maps them to 19xx)", () => {
    const D = 86_400_000;
    const at = (y: number, m: number): number => new Date(0).setUTCFullYear(y, m, 1);
    expect(timeTickValues(at(50, 0), at(53, 0), 365 * D)).toEqual([
      at(50, 0),
      at(51, 0),
      at(52, 0),
      at(53, 0),
    ]);
    expect(timeTickValues(at(99, 10), at(100, 3), 60 * D)).toEqual([
      at(99, 10),
      at(100, 0),
      at(100, 2),
    ]);
  });
});
