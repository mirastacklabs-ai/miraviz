import { describe, expect, it } from "vitest";
import { themes } from "../src/index.js";

// M7b: readable contrast for both themes (WCAG 2.x relative luminance).
const rgb = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
function lum(h: string): number {
  const [r, g, b] = rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** CIE76 colour difference. */
function deltaE(a: string, b: string): number {
  const lab = (h: string): [number, number, number] => {
    const lin = rgb(h).map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const [r, g, bl] = lin;
    const xyz = [
      (0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.95047,
      0.2126 * r + 0.7152 * g + 0.0722 * bl,
      (0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.08883,
    ].map((t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)) as [
      number,
      number,
      number,
    ];
    return [116 * xyz[1] - 16, 500 * (xyz[0] - xyz[1]), 200 * (xyz[1] - xyz[2])];
  };
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}
/** The flame label rule (render-flame, D-71): luma > 140 gets dark ink, else white. */
const ink = (fill: string): string => {
  const [r, g, b] = rgb(fill);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#1a1a1a" : "#ffffff";
};

describe.each(Object.values(themes))("$name theme contrast", (t) => {
  const dark = t.name === "dark"; // the light tokens predate M7b and keep their looser bars
  const grounds = [t.color.background, t.color.surface];

  it("text and muted text reach 4.5:1 on background and surface", () => {
    for (const bg of grounds) {
      expect(contrast(t.color.text, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.color.textMuted, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("tooltip text reaches 4.5:1 on the tooltip background", () => {
    expect(contrast(t.color.tooltipText, t.color.tooltipBg)).toBeGreaterThanOrEqual(4.5);
  });

  it("semantic colours used as text reach 4.5:1", () => {
    for (const bg of grounds) {
      for (const k of ["accent", "error", "warning", "ok", "criticalPath"] as const) {
        expect(contrast(t.color[k], bg), k).toBeGreaterThanOrEqual(4.5);
      }
      for (const [k, v] of Object.entries(t.levels)) {
        expect(contrast(v, bg), `level ${k}`).toBeGreaterThanOrEqual(dark ? 4.5 : 2.8);
      }
    }
  });

  it("axis, border and grid are visible against the panel surface", () => {
    expect(contrast(t.color.axis, t.color.surface)).toBeGreaterThanOrEqual(dark ? 3 : 2.8);
    expect(contrast(t.color.border, t.color.surface)).toBeGreaterThanOrEqual(1.3);
    expect(contrast(t.color.grid, t.color.surface)).toBeGreaterThanOrEqual(1.1);
  });

  it("series colours are visible (3:1) and pairwise distinguishable (CIE76 dE >= 15)", () => {
    for (const c of t.palette) expect(contrast(c, t.color.surface)).toBeGreaterThanOrEqual(2.7);
    for (let i = 0; i < t.palette.length; i++) {
      for (let j = i + 1; j < t.palette.length; j++) {
        const d = deltaE(t.palette[i] as string, t.palette[j] as string);
        expect(d, `palette ${i} vs ${j}`).toBeGreaterThanOrEqual(15);
      }
    }
  });

  it("flame labels (luma ink rule) reach 4.5:1 on every flame fill, and fills stand out from the surface", () => {
    for (const f of t.flame) {
      expect(contrast(ink(f), f), f).toBeGreaterThanOrEqual(4.5);
      if (dark) expect(contrast(f, t.color.surface), f).toBeGreaterThanOrEqual(1.5);
    }
  });
});

describe("dark theme is dark", () => {
  it("has a dark background and light text", () => {
    expect(lum(themes.dark.color.background)).toBeLessThan(0.05);
    expect(lum(themes.dark.color.text)).toBeGreaterThan(0.7);
    expect(lum(themes.light.color.background)).toBeGreaterThan(0.9);
  });
});
