// Log table data (contracts §5.8 / §6) and the static SVG form of a table (LG3). The browser form is table-widget.ts.
import { formatTime, normalizeLevel } from "@miraviz/core";
import type { LogData, SvgNode, TableData } from "@miraviz/core";
import type { ThemeTokens } from "@miraviz/themes";

/** The first `max` UTF-16 units of `s`, never ending inside a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const c = s.charCodeAt(end - 1);
  if (end > 0 && c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end);
}

function utf8Len(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function labelText(labels: Record<string, string>): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k] ?? ""}`)
    .join(" ");
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Log entries (already newest first) → TableData: ts, level (dict), message, labels (dict). Rows are taken newest
 *  first until `maxRows` or `maxBytes` (a conservative estimate of the canonical JSON size) is reached. */
export function logTableData(
  d: LogData,
  caps: { maxRows?: number; maxBytes?: number; messageMax: number },
): TableData {
  const maxRows = caps.maxRows ?? Number.POSITIVE_INFINITY;
  const maxBytes = caps.maxBytes ?? Number.POSITIVE_INFINITY;
  const taken: Array<{ ts: number; level: string; message: string; labels: string }> = [];
  // fixed part: keys, columns and the dict-free envelope; dict entries are added as they first appear
  let bytes = 512;
  const seenLevels = new Set<string>();
  const seenLabels = new Set<string>();
  for (const e of d.entries) {
    if (taken.length >= maxRows) break;
    const level = normalizeLevel(e.level);
    const message = cut(e.message, caps.messageMax);
    const labels = labelText(e.labels);
    // row: [ts, levelIdx, message, labelsIdx] with indexes counted at their widest (8 digits)
    let add = 2 + 16 + 2 + 8 + utf8Len(JSON.stringify(message)) + 8 + 4;
    if (!seenLevels.has(level)) add += utf8Len(level) + 4;
    if (!seenLabels.has(labels)) add += utf8Len(JSON.stringify(labels)) + 1;
    if (bytes + add > maxBytes) break;
    bytes += add;
    seenLevels.add(level);
    seenLabels.add(labels);
    taken.push({ ts: e.ts, level, message, labels });
  }
  const levelDict = sortedUnique(seenLevels);
  const labelDict = sortedUnique(seenLabels);
  const levelIdx = new Map(levelDict.map((v, i) => [v, i]));
  const labelIdx = new Map(labelDict.map((v, i) => [v, i]));
  return {
    columns: [
      { key: "ts", label: "time", type: "time" },
      { key: "level", label: "level", type: "level", dict: levelDict },
      { key: "message", label: "message", type: "text" },
      { key: "labels", label: "labels", type: "text", dict: labelDict },
    ],
    rows: taken.map((r) => [
      r.ts,
      levelIdx.get(r.level) as number,
      r.message,
      labelIdx.get(r.labels) as number,
    ]),
    totalRows: d.entries.length,
    truncated: taken.length < d.entries.length,
  };
}

function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Panel notice for a capped log table (§6): "showing 10,000 of 100,000 lines"; null when nothing was cut. */
export function logTableNotice(t: TableData): string | null {
  return t.truncated
    ? `showing ${thousands(t.rows.length)} of ${thousands(t.totalRows)} lines`
    : null;
}

// ---------- static SVG form ----------

const PAD = 6;

function cellText(t: TableData, ci: number, v: string | number | null): string {
  const col = t.columns[ci];
  if (col === undefined || v === null) return "";
  if (col.dict !== undefined && typeof v === "number") return col.dict[v] ?? "";
  if (col.type === "time" && typeof v === "number") return formatTime(v, "ms");
  if (col.type === "duration" && typeof v === "number") return `${v} ms`;
  return String(v);
}

function fit(s: string, widthPx: number, charPx: number): string {
  const max = Math.max(0, Math.floor((widthPx - 2 * PAD) / charPx));
  if (s.length <= max) return s;
  return max <= 1 ? "" : `${cut(s, max - 1)}…`;
}

/** First `maxRows` rows (default 50) as an SVG group at the origin: a header row, then one row per table row at
 *  `theme.size.tableRowHeight`. Text is cut to the column width (character width estimated from the font size). */
export function renderTableSvg(
  t: TableData,
  theme: ThemeTokens,
  width: number,
  maxRows = 50,
): SvgNode {
  const rowH = theme.size.tableRowHeight;
  const fs = theme.font.sizeSmall;
  const charPx = fs * 0.6;
  const fixed: number[] = t.columns.map((c) =>
    c.type === "time"
      ? 168
      : c.type === "level"
        ? 52
        : c.type === "number"
          ? 64
          : c.type === "duration"
            ? 84
            : 0,
  );
  const weight: number[] = t.columns.map((c, i) =>
    fixed[i] === 0 ? (c.key === "message" ? 3 : 1) : 0,
  );
  const rest = Math.max(0, width - fixed.reduce((a, b) => a + b, 0));
  const wsum = weight.reduce((a, b) => a + b, 0) || 1;
  const widths = t.columns.map((_, i) =>
    fixed[i] === 0 ? (rest * (weight[i] ?? 0)) / wsum : (fixed[i] as number),
  );
  const xs: number[] = [];
  let x = 0;
  for (const w of widths) {
    xs.push(x);
    x += w;
  }
  const baseline = (row: number): number => row * rowH + rowH / 2 + fs * 0.35;
  const children: SvgNode[] = [];
  const text = (ci: number, row: number, s: string, fill: string, bold: boolean): void => {
    const out = fit(s, widths[ci] as number, charPx);
    if (out === "") return;
    children.push({
      tag: "text",
      attrs: {
        x: (xs[ci] as number) + PAD,
        y: baseline(row),
        fill,
        "font-family": theme.font.sans,
        "font-size": fs,
        ...(bold ? { "font-weight": 600 } : {}),
      },
      children: [{ text: out }],
    });
  };
  t.columns.forEach((c, ci) => text(ci, 0, c.label, theme.color.textMuted, true));
  children.push({
    tag: "line",
    attrs: { x1: 0, y1: rowH, x2: width, y2: rowH, stroke: theme.color.border },
  });
  const shown = t.rows.slice(0, Math.max(0, maxRows));
  shown.forEach((r, ri) => {
    r.forEach((v, ci) => {
      const col = t.columns[ci];
      const s = cellText(t, ci, v);
      let fill = theme.color.text;
      if (col?.type === "level" && Object.hasOwn(theme.levels, s))
        fill = theme.levels[s as keyof ThemeTokens["levels"]];
      text(ci, ri + 1, s, fill, false);
    });
  });
  return { tag: "g", children };
}
