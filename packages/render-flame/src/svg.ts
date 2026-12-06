// contracts §5.7: static icicle SVG. Deterministic: stable ordering, no clocks, numbers via the serializer.
import { formatNumber, formatValue } from "@miraviz/core";
import type { FlameNode, FlameTree, SvgNode } from "@miraviz/core";
import type { ThemeTokens } from "@miraviz/themes";
import { FLAME_MAX_DEPTH, FLAME_MAX_FRAMES, selectFrames } from "./tree.js";

export { FLAME_MAX_DEPTH, FLAME_MAX_FRAMES };

/** Nodes narrower than this many px are dropped (with their subtrees). */
export const FLAME_MIN_WIDTH = 0.5;
const DIFF_CLAMP = 0.1;
const CHAR_WIDTH = 0.6;
const TIP_NAME_MAX = 200;

/** Tooltip names are cut to 200 code points (surrogate-safe, via Array.from). */
function tipName(name: string): string {
  const cp = Array.from(name);
  return cp.length <= TIP_NAME_MAX ? name : `${cp.slice(0, TIP_NAME_MAX).join("")}…`;
}

/** FNV-1a 32-bit over the UTF-8 bytes of the name. */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function channel(h: string, i: number): number {
  return parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
}
export function mixHex(a: string, b: string, t: number): string {
  if (!HEX.test(a) || !HEX.test(b)) return a;
  let out = "#";
  for (let i = 0; i < 3; i++) {
    const v = Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * t);
    out += (v < 16 ? "0" : "") + v.toString(16);
  }
  return out;
}

export function textColorFor(fill: string): string {
  if (!HEX.test(fill)) return "#1a1a1a";
  const lum = 0.299 * channel(fill, 0) + 0.587 * channel(fill, 1) + 0.114 * channel(fill, 2);
  return lum > 140 ? "#1a1a1a" : "#ffffff";
}

export function frameFill(n: FlameNode, t: FlameTree, theme: ThemeTokens): string {
  if (!t.diff) return theme.flame[fnv1a(n.name) % theme.flame.length] as string;
  const base = t.totals.baseline ?? 0;
  // root.total is the denominator (it equals totals.value for a well-formed diff; the guard keeps shares consistent).
  const a = t.root.total > 0 ? n.total / t.root.total : 0;
  const b = base > 0 ? (n.baselineTotal ?? 0) / base : 0;
  const x = Math.max(-1, Math.min(1, (a - b) / DIFF_CLAMP));
  const d = theme.diverging;
  return x >= 0 ? mixHex(d.neutral, d.positive, x) : mixHex(d.neutral, d.negative, -x);
}

const UNIT: Record<string, string> = { "cpu-ns": "nanoseconds", bytes: "bytes", count: "count" };

function label(name: string, widthPx: number, fontSize: number): string {
  const max = Math.floor((widthPx - 4) / (CHAR_WIDTH * fontSize));
  if (max < 1) return "";
  const cp = Array.from(name);
  if (cp.length <= max) return name;
  return max < 2 ? "" : `${cp.slice(0, max - 1).join("")}…`;
}

export function renderFlameSvg(t: FlameTree, theme: ThemeTokens, width: number): SvgNode {
  const rh = theme.size.flameRowHeight;
  const fs = theme.font.sizeSmall;
  const unit = UNIT[t.unit] ?? "count";
  const rootTotal = t.root.total;
  const scale = rootTotal > 0 ? width / rootTotal : 0;
  const sel = selectFrames(t);
  const frames: SvgNode[] = [];
  const nextX: number[] = [];
  const drawn: boolean[] = [];
  let rows = 1;

  // Breadth-first: the same order and cap rule as the widget data. Nodes narrower than FLAME_MIN_WIDTH drop out.
  sel.order.forEach(({ n, depth, parent }, i) => {
    const x = parent < 0 ? 0 : (nextX[parent] as number);
    const w = depth === 0 ? width : n.total * scale;
    nextX[i] = x;
    if (parent >= 0) nextX[parent] = x + w;
    drawn[i] = (parent < 0 || drawn[parent] === true) && w >= FLAME_MIN_WIDTH;
    if (!drawn[i]) return;
    if (depth + 1 > rows) rows = depth + 1;
    const fill = frameFill(n, t, theme);
    const share = rootTotal > 0 ? (n.total / rootTotal) * 100 : 0;
    let tip = `${tipName(n.name)} (${formatValue(n.total, unit)}, ${formatNumber(share, 1)}%)`;
    if (t.diff) tip += `, baseline ${formatValue(n.baselineTotal ?? 0, unit)}`;
    const kids: SvgNode[] = [
      { tag: "title", children: [{ text: tip }] },
      {
        tag: "rect",
        attrs: {
          x,
          y: depth * rh,
          width: w,
          height: rh,
          fill,
          stroke: theme.color.background,
          "stroke-width": 1,
        },
      },
    ];
    const text = label(n.name, w, fs);
    if (text !== "") {
      kids.push({
        tag: "text",
        attrs: {
          x: x + 3,
          y: depth * rh + rh / 2 + fs * 0.35,
          "font-family": theme.font.sans,
          "font-size": fs,
          fill: textColorFor(fill),
        },
        children: [{ text }],
      });
    }
    frames.push({ tag: "g", children: kids });
  });

  const notes: string[] = [];
  if (sel.omitted > 0) notes.push(`+${sel.omitted} frames not drawn`);
  if (sel.baselineOnly > 0) notes.push(`${sel.baselineOnly} frames only in baseline (not drawn)`);
  notes.forEach((text, i) => {
    frames.push({
      tag: "text",
      attrs: {
        x: 3,
        y: (rows + i) * rh + rh / 2 + fs * 0.35,
        "font-family": theme.font.sans,
        "font-size": fs,
        fill: theme.color.textMuted,
      },
      children: [{ text }],
    });
  });
  const height = (rows + notes.length) * rh;
  return {
    tag: "svg",
    attrs: { width, height, viewBox: `0 0 ${width} ${height}` },
    children: frames,
  };
}
