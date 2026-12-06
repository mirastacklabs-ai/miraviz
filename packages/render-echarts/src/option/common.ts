import {
  MiravizError,
  type EChartsPanelInput,
  type JsonValue,
  type MetricData,
} from "@miraviz/core";

export type Obj = { [k: string]: JsonValue };

/** `$mv:<kind>[:arg]`; the arg may not contain ':' (the placeholder grammar), so such units are dropped. */
export function placeholder(kind: "value" | "time" | "tooltip", arg?: string): string {
  if (arg === undefined || arg === "" || arg.includes(":")) return `$mv:${kind}`;
  return `$mv:${kind}:${arg}`;
}

/** The panel's metric datasets, in panel.data order. Throws E_INTERNAL on any other kind. */
export function metricInputs(
  input: EChartsPanelInput,
): Array<{ dataId: string; data: MetricData }> {
  return input.inputs.map((i) => {
    if (i.data.kind !== "metric") {
      throw new MiravizError(
        "E_INTERNAL",
        `chart ${input.panel.chart} needs metric data, got ${i.data.kind}`,
      );
    }
    return { dataId: i.dataId, data: i.data };
  });
}

/** Display unit: `encoding.y.unit` overrides the first dataset's unit. */
export function unitOf(
  input: EChartsPanelInput,
  inputs: Array<{ data: MetricData }>,
): string | undefined {
  return input.panel.encoding?.y?.unit ?? inputs[0]?.data.meta.unit;
}

export function notImplemented(chart: string): never {
  throw new MiravizError("E_INTERNAL", `chart ${chart} is not implemented`);
}

/** Estimated glyph width as a fraction of the font size (same rule as the SVG text fitting, §5.7). */
export const CHAR_WIDTH = 0.6;
const TIME_LABEL_CHARS = { s: 19, min: 11, day: 10 } as const;
/** Width taken by the y-axis labels inside the grid (a conservative estimate for "1.5 GiB"-sized labels). */
const Y_LABELS = 36;
/** Minimum clear space between two neighbouring x labels, in px. */
const LABEL_GAP = 12;

/** The tick steps (ms) ECharts' time scale can produce: 1/2/5/10/15/20/30 s and min, 1/2/4/6/12 h, 1/2/4/7/16 d,
 *  1/2/3/6 months (30 d) and 1 year. Its approximate step `span / splitNumber` yields step `S` whenever it lies in
 *  the band just above `S` (e.g. 4 h for (3.5 h, 6 h]); 1.1 x S is inside the band of every step listed. */
const S = 1e3;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;
const NICE_STEPS_MS = [
  ...[1, 2, 5, 10, 15, 20, 30].map((n) => n * S),
  ...[1, 2, 5, 10, 15, 20, 30].map((n) => n * M),
  ...[1, 2, 4, 6, 12].map((n) => n * H),
  ...[1, 2, 4, 7, 16].map((n) => n * D),
  ...[1, 2, 3, 6].map((n) => n * 30 * D),
  365 * D,
];
const BAND = 1.1;
const DEFAULT_SPLIT = 5;
/** Floor for splitNumber: below 1 ECharts still picks the largest step (one label), which is what a too-narrow panel needs. */
const MIN_SPLIT = 0.5;

/** Time x-axis label layout for a chart `width` px wide (M7b; pure and deterministic).
 *  `splitNumber` is `spanMs / (1.1 x step)` for the smallest nice step whose labels (estimated with `CHAR_WIDTH`) keep
 *  `LABEL_GAP` px apart, so ECharts lands exactly on that step; `left`/`right` are the grid margins that leave the first and
 *  last labels (centred on their tick) room beyond the plot. `hideOverlap` is the backstop (and, since the HTML page
 *  resizes with the window, the only width adaptation there). */
export function timeAxisLabelLayout(
  precision: keyof typeof TIME_LABEL_CHARS,
  width: number,
  fontSize: number,
  spanMs: number,
): { splitNumber: number; left: number; right: number } {
  const w = TIME_LABEL_CHARS[precision] * CHAR_WIDTH * fontSize;
  const left = Math.max(8, Math.ceil(w / 2) - 6);
  const right = Math.max(16, Math.ceil(w / 2));
  // Degenerate input (D-88): fixed safe default = ECharts' own default splitNumber (5), margins as computed.
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(spanMs) || spanMs <= 0) {
    return { splitNumber: DEFAULT_SPLIT, left, right };
  }
  const avail = Math.max(w + LABEL_GAP, width - left - right - Y_LABELS);
  const minStep = (spanMs * (w + LABEL_GAP)) / avail;
  const step =
    NICE_STEPS_MS.find((n) => n >= minStep) ?? NICE_STEPS_MS[NICE_STEPS_MS.length - 1] ?? minStep;
  return {
    // floored at MIN_SPLIT; 6 decimals keep the option JSON stable
    splitNumber: Math.max(MIN_SPLIT, Math.round((spanMs / (step * BAND)) * 1e6) / 1e6),
    left,
    right,
  };
}

/** Axis-label precision from a time span in ms: < 5 min seconds, < 2 days minutes, else day. A NaN or negative
 *  span (no or one distinct timestamp, no data) is seconds. */
export function precisionForSpan(spanMs: number): "s" | "min" | "day" {
  if (!(spanMs >= 5 * 60_000)) return "s";
  return spanMs < 2 * 86_400_000 ? "min" : "day";
}
