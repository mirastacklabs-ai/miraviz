// contracts §5.7: static SVG waterfall. Deterministic SvgNode output; critical path is a visual stroke only.
import { formatValue, type SvgElement, type SvgNode, type WaterfallData } from "@miraviz/core";
import type { ThemeTokens } from "@miraviz/themes";
import { cut } from "./model.js";

/** At most this many span rows are drawn, then one "+N more spans" row (§5.7). */
export const SVG_MAX_ROWS = 500;
const CHAR_WIDTH = 0.6; // estimated glyph width as a fraction of the font size (§5.7)
const INDENT = 10;
const DURATION_COL = 64;

function fit(text: string, maxPx: number, fontSize: number): string {
  const max = Math.floor(maxPx / (CHAR_WIDTH * fontSize));
  if (text.length <= max) return text;
  return max < 1 ? "" : `${cut(text, max - 1)}…`;
}

const el = (
  tag: SvgElement["tag"],
  attrs: Record<string, string | number>,
  children?: SvgNode[],
): SvgElement => (children === undefined ? { tag, attrs } : { tag, attrs, children });
const txt = (s: string, attrs: Record<string, string | number>): SvgElement =>
  el("text", attrs, [{ text: s }]);

/** Pixel height of the waterfall body for `w`: axis row, span rows (≤ 500 + "more" row), legend row. */
export function waterfallSvgHeight(w: WaterfallData, theme: ThemeTokens): number {
  const rows = Math.min(w.spans.length, SVG_MAX_ROWS) + (w.spans.length > SVG_MAX_ROWS ? 1 : 0);
  const header = w.traceCount > 1 ? 1 : 0;
  return theme.size.waterfallRowHeight * (rows + 2 + header) + 8;
}

/** The static waterfall as a nested `<svg>` whose height is `waterfallSvgHeight` (C2-Q02): the panel is sized from it. */
export function renderWaterfallSvg(w: WaterfallData, theme: ThemeTokens, width: number): SvgNode {
  const height = waterfallSvgHeight(w, theme);
  return el("svg", { width, height, viewBox: `0 0 ${width} ${height}` }, [
    waterfallBody(w, theme, width),
  ]);
}

function waterfallBody(w: WaterfallData, theme: ThemeTokens, width: number): SvgNode {
  const { color, font, palette } = theme;
  const rowH = theme.size.waterfallRowHeight;
  const fs = font.sizeSmall;
  const labelW = Math.max(80, Math.floor(width * 0.32));
  const barX = labelW + 8;
  const barW = Math.max(10, width - barX - DURATION_COL);
  const baseY = (row: number): number => rowH * row; // row 0 = axis
  const textY = (row: number): number => baseY(row) + rowH / 2 + fs * 0.35;
  const dur = w.durationUs;
  const svcColor = (i: number): string => palette[i % palette.length] as string;
  const children: SvgNode[] = [];
  // Several traces in the data: a header row "trace 1 of N" above the axis (§3.6); the body shifts down a row.
  const withHeader = (body: SvgNode[]): SvgNode =>
    w.traceCount > 1
      ? el("g", {}, [
          txt(`trace 1 of ${w.traceCount}`, {
            x: 0,
            y: textY(0),
            "font-size": fs,
            fill: color.textMuted,
          }),
          el("g", { transform: `translate(0,${rowH})` }, body),
        ])
      : el("g", {}, body);
  const bodyRows = Math.min(w.spans.length, SVG_MAX_ROWS) + (w.spans.length > SVG_MAX_ROWS ? 1 : 0);

  // Axis row: 5 ticks across the trace duration.
  for (let i = 0; i <= 4; i++) {
    const x = barX + (barW * i) / 4;
    children.push(
      el("line", { x1: x, y1: rowH, x2: x, y2: rowH * (1 + bodyRows), stroke: color.grid }),
      txt(formatValue((dur * i) / 4, "microseconds"), {
        x,
        y: textY(0),
        "font-size": fs,
        fill: color.textMuted,
        "text-anchor": i === 0 ? "start" : i === 4 ? "end" : "middle",
      }),
    );
  }

  if (w.spans.length === 0) {
    children.push(txt("no spans", { x: 0, y: textY(1), "font-size": fs, fill: color.textMuted }));
    return withHeader(children);
  }

  const shown = w.spans.slice(0, SVG_MAX_ROWS);
  shown.forEach((s, i) => {
    const row = i + 1;
    const indent = Math.min(s.depth * INDENT, Math.max(0, labelW - 60));
    const x0 = (dur > 0 ? s.startUs / dur : 0) * barW;
    const bw = Math.max(1, (dur > 0 ? s.durationUs / dur : 0) * barW);
    const bx = Math.min(x0, barW - 1);
    const critical = s.critical;
    const service = w.services[s.service] ?? "";
    const label = `${s.name} · ${service === "" ? "(unknown)" : service} · ${formatValue(s.durationUs, "microseconds")} · ${s.status}`;
    children.push(
      el("g", {}, [
        el("title", {}, [{ text: label }]),
        txt(fit(s.name, labelW - indent, fs), {
          x: indent,
          y: textY(row),
          "font-size": fs,
          fill: s.status === "error" ? color.error : color.text,
        }),
        el("rect", {
          x: barX + bx,
          y: baseY(row) + 3,
          width: Math.min(bw, barW - bx),
          height: rowH - 6,
          rx: 2,
          fill: svcColor(s.service),
          ...(critical ? { stroke: color.criticalPath, "stroke-width": 2 } : {}),
        }),
        txt(formatValue(s.durationUs, "microseconds"), {
          x: width,
          y: textY(row),
          "font-size": fs,
          fill: color.textMuted,
          "text-anchor": "end",
        }),
      ]),
    );
  });
  let nextRow = shown.length + 1;
  if (w.spans.length > SVG_MAX_ROWS) {
    children.push(
      txt(`+${w.spans.length - SVG_MAX_ROWS} more spans`, {
        x: 0,
        y: textY(nextRow),
        "font-size": fs,
        fill: color.textMuted,
      }),
    );
    nextRow += 1;
  }

  // Legend: service swatches in index order, as many as fit.
  let lx = 0;
  const ly = nextRow;
  for (let i = 0; i < w.services.length; i++) {
    const name = w.services[i] as string;
    const label = fit(name === "" ? "(unknown)" : name, 160, fs);
    const need = 14 + label.length * CHAR_WIDTH * fs + 12;
    if (lx + need > width) {
      children.push(
        txt(`+${w.services.length - i} more`, {
          x: lx,
          y: textY(ly),
          "font-size": fs,
          fill: color.textMuted,
        }),
      );
      break;
    }
    children.push(
      el("rect", { x: lx, y: baseY(ly) + 6, width: 8, height: 8, rx: 2, fill: svcColor(i) }),
      txt(label, { x: lx + 12, y: textY(ly), "font-size": fs, fill: color.textMuted }),
    );
    lx += need;
  }
  return withHeader(children);
}
