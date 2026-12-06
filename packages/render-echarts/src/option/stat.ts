import type { EChartsOptionJson, EChartsPanelInput } from "@miraviz/core";
import { seriesNames } from "@miraviz/core";
import { metricInputs, placeholder, unitOf, type Obj } from "./common.js";

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Average glyph width as a fraction of the font size (sans); only used to size text deterministically. */
const GLYPH = 0.6;

/** Cuts `s` to at most `max` code points with a middle ellipsis (keeps the start and the end, where series
 *  names usually differ). */
function ellipsize(s: string, max: number): string {
  const cps = Array.from(s);
  if (cps.length <= max) return s;
  const keep = Math.max(2, max - 1);
  const head = Math.ceil(keep / 2);
  return `${cps.slice(0, head).join("")}\u2026${cps.slice(cps.length - (keep - head)).join("")}`;
}

/** Grid for n tiles: as wide as 160 px tiles allow while a row stays >= 70 px high; otherwise a near-square
 *  arrangement for the aspect ratio of the panel. */
function tileGrid(n: number, w: number, h: number): { cols: number; rows: number } {
  const wide = Math.max(1, Math.min(n, Math.floor(w / 160)));
  if (Math.ceil(n / wide) * 70 <= h) return { cols: wide, rows: Math.ceil(n / wide) };
  const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt((n * w) / h))));
  return { cols, rows: Math.ceil(n / cols) };
}

/** `stat`: one tile per series, the last non-null value with its unit. A tile is a gauge series with every
 *  gauge part hidden, so the value stays in `series[i].data` (§6) and is formatted by the `$mv:value` formatter. */
export function buildStat(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, size } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, input.panel.encoding?.color);
  const unit = unitOf(input, inputs);
  const n = series.length;
  const { cols, rows } = tileGrid(Math.max(1, n), size.width, size.height);
  const tileW = size.width / cols;
  const tileH = size.height / rows;
  // Font scaling: the value (~9 chars) must fit the tile width, value + name its height; names are cut to fit.
  const nameFont = clamp(Math.floor(tileH * 0.16), 9, theme.font.sizeBase);
  const valueFont = clamp(
    Math.min(Math.floor(tileW / (9 * GLYPH)), Math.floor(tileH * 0.4), theme.font.sizeTitle * 2),
    10,
    theme.font.sizeTitle * 2,
  );
  const maxChars = Math.max(3, Math.floor((tileW - 8) / (nameFont * GLYPH)));
  const nameY = Math.round(valueFont * 0.5 + nameFont * 0.9);
  const hidden = { show: false };
  const tiles: Obj[] = series.map((s, i) => {
    let last: number | null = null;
    for (let k = s.points.length - 1; k >= 0; k--) {
      const v = (s.points[k] as [number, number | null])[1];
      if (v !== null) {
        last = v;
        break;
      }
    }
    const cx = (((i % cols) + 0.5) / cols) * 100;
    const cy = ((Math.floor(i / cols) + 0.5) / rows) * 100;
    return {
      id: `s${i}`,
      name: names[i] as string,
      type: "gauge",
      center: [`${Number(cx.toFixed(3))}%`, `${Number(cy.toFixed(3))}%`],
      radius: "10%",
      startAngle: 90,
      endAngle: -270,
      axisLine: hidden,
      axisTick: hidden,
      splitLine: hidden,
      axisLabel: hidden,
      pointer: hidden,
      progress: hidden,
      anchor: hidden,
      title: {
        show: true,
        offsetCenter: [0, nameY],
        color: theme.color.textMuted,
        fontFamily: theme.font.sans,
        fontSize: nameFont,
      },
      detail: {
        show: true,
        offsetCenter: [0, 0],
        color: theme.color.text,
        fontFamily: theme.font.sans,
        fontSize: valueFont,
        fontWeight: "bold",
        formatter: placeholder("value", unit),
      },
      data: [{ name: ellipsize(names[i] as string, maxChars), value: last }],
    };
  });
  return {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    series: tiles,
  };
}
