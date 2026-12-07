import {
  MiravizError,
  type EChartsPanelInput,
  type MetricData,
  type ThemeTokens,
} from "@miraviz/core";
import { placeholder, type Obj } from "./common.js";

/** Muted axis-label text style shared by the M7a charts. */
export function textStyle(theme: ThemeTokens): Obj {
  return {
    color: theme.color.textMuted,
    fontFamily: theme.font.sans,
    fontSize: theme.font.sizeSmall,
  };
}

/** Tooltip box (html target only). `formatter` is a `$mv:` placeholder; absent = ECharts' default formatter, which
 *  HTML-encodes every name and value (D-90). */
export function tooltipBox(theme: ThemeTokens, trigger: "axis" | "item", formatter?: string): Obj {
  return {
    trigger,
    backgroundColor: theme.color.tooltipBg,
    borderColor: theme.color.border,
    textStyle: {
      color: theme.color.tooltipText,
      fontFamily: theme.font.sans,
      fontSize: theme.font.sizeSmall,
    },
    ...(formatter === undefined ? {} : { formatter }),
  };
}

/** The panel's value axis: `value` or `log`, with the unit formatter. */
export function valueAxis(
  theme: ThemeTokens,
  unit: string | undefined,
  scale: "linear" | "log" | undefined,
  extra: Obj = {},
): Obj {
  return {
    type: scale === "log" ? "log" : "value",
    axisLabel: { ...textStyle(theme), formatter: placeholder("value", unit) },
    splitLine: { lineStyle: { color: theme.color.grid } },
    ...extra,
  };
}

/** Exactly two metric inputs (scatter, line-dual-axis); anything else is a pipeline bug (E_INTERNAL). */
export function pairOf(
  input: EChartsPanelInput,
  inputs: Array<{ data: MetricData }>,
): [MetricData, MetricData] {
  const [a, b] = inputs;
  if (inputs.length !== 2 || a === undefined || b === undefined) {
    throw new MiravizError(
      "E_INTERNAL",
      `chart ${input.panel.chart} needs exactly two data entries`,
    );
  }
  return [a.data, b.data];
}

export const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Average glyph width as a fraction of the font size (sans); only used to size text deterministically. */
export const GLYPH = 0.6;

/** Cuts `s` to at most `max` code points with a middle ellipsis (keeps the start and the end, where series
 *  names usually differ). */
export function ellipsize(s: string, max: number): string {
  const cps = Array.from(s);
  if (cps.length <= max) return s;
  const keep = Math.max(2, max - 1);
  const head = Math.ceil(keep / 2);
  return `${cps.slice(0, head).join("")}\u2026${cps.slice(cps.length - (keep - head)).join("")}`;
}

/** Grid for n tiles: as wide as 160 px tiles allow while a row stays >= 70 px high; otherwise a near-square
 *  arrangement for the aspect ratio of the panel. */
export function tileGrid(n: number, w: number, h: number): { cols: number; rows: number } {
  const wide = Math.max(1, Math.min(n, Math.floor(w / 160)));
  if (Math.ceil(n / wide) * 70 <= h) return { cols: wide, rows: Math.ceil(n / wide) };
  const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt((n * w) / h))));
  return { cols, rows: Math.ceil(n / cols) };
}

/** The last non-null value of a point list, or null when there is none. */
export function lastValue(points: Array<[number, number | null]>): number | null {
  for (let k = points.length - 1; k >= 0; k--) {
    const v = (points[k] as [number, number | null])[1];
    if (v !== null) return v;
  }
  return null;
}
