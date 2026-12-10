// Log table data (contracts §5.8 / §6) and the static SVG form of a table (LG3). The browser form is table-widget.ts.
import {
  MiravizError,
  SNAPSHOT_LOG_MESSAGE_MAX,
  SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES,
  SNAPSHOT_LOG_TABLE_MAX_ROWS,
  cutText,
  formatTime,
  formatValue,
  normalizeLevel,
} from "@miraviz/core";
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

/** UTF-8 bytes of `JSON.stringify(s)` as embedded in the page (D-75): `<`, `>`, `&` and U+2028/2029 are written as
 *  six-byte `\\uXXXX` escapes (`escapeJsonForScript`, §5.8). */
function pageJsonLen(s: string): number {
  let n = 2; // quotes
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x3c || c === 0x3e || c === 0x26 || c === 0x2028 || c === 0x2029) n += 6;
    else if (
      c === 0x22 ||
      c === 0x5c ||
      c === 0x08 ||
      c === 0x09 ||
      c === 0x0a ||
      c === 0x0c ||
      c === 0x0d
    )
      n += 2;
    else if (c < 0x20) n += 6;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else if (c >= 0xd800 && c <= 0xdfff)
      n += 6; // lone surrogate: JSON.stringify writes \\udXXX
    else n += 3;
  }
  return n;
}

function checkCap(name: string, v: number | undefined, min: number): void {
  if (v === undefined) return;
  if (!Number.isInteger(v) || v < min)
    throw new MiravizError(
      "E_INTERNAL",
      `logTableData: ${name} must be an integer >= ${min}, got ${String(v)}`,
    );
}

/**
 * Log entries (already newest first) → TableData: ts, level (dict), message, labels (dict). Rows are taken newest
 * first until a cap is reached; the cut is a plain "newest N" (no sampling), `truncated` / `totalRows` say so.
 * - snapshot (no `maxBytes`): `maxRows` defaults to `SNAPSHOT_LOG_TABLE_MAX_ROWS` and `maxPageBytes` bounds the
 *   page-escaped JSON (D-75); `messageMax` defaults to `SNAPSHOT_LOG_MESSAGE_MAX`.
 * - live (`maxBytes`): a conservative estimate of the canonical JSON size; no row cap unless `maxRows` is given.
 * Messages are cut to `messageMax` UTF-16 units including a trailing `…` (D-188; surrogate-safe).
 * Invalid caps (NaN, negative, non-integer) → `E_INTERNAL`.
 */
export function logTableData(
  d: LogData,
  caps: { maxRows?: number; maxBytes?: number; maxPageBytes?: number; messageMax?: number } = {},
): TableData {
  checkCap("maxRows", caps.maxRows, 0);
  checkCap("maxBytes", caps.maxBytes, 0);
  checkCap("maxPageBytes", caps.maxPageBytes, 0);
  checkCap("messageMax", caps.messageMax, 0);
  const live = caps.maxBytes !== undefined;
  const maxRows = caps.maxRows ?? (live ? Number.POSITIVE_INFINITY : SNAPSHOT_LOG_TABLE_MAX_ROWS);
  const maxBytes = caps.maxBytes ?? Number.POSITIVE_INFINITY;
  const maxPage =
    caps.maxPageBytes ?? (live ? Number.POSITIVE_INFINITY : SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES);
  const messageMax = caps.messageMax ?? SNAPSHOT_LOG_MESSAGE_MAX;
  const taken: Array<{ ts: number; level: string; message: string; labels: string }> = [];
  // fixed part: keys, columns and the dict-free envelope; dict entries are added as they first appear
  let bytes = 512;
  let page = 512;
  const seenLevels = new Set<string>();
  const seenLabels = new Set<string>();
  for (const e of d.entries) {
    if (taken.length >= maxRows) break;
    const level = normalizeLevel(e.level);
    const message = cutText(e.message, messageMax);
    const labels = labelText(e.labels);
    const newLevel = !seenLevels.has(level);
    const newLabels = !seenLabels.has(labels);
    // row: [ts, levelIdx, message, labelsIdx] with indexes counted at their widest (8 digits)
    const fixed = 2 + 16 + 2 + 8 + 8 + 4;
    let add = fixed + utf8Len(JSON.stringify(message));
    let addPage = fixed + pageJsonLen(message);
    if (newLevel) {
      add += utf8Len(level) + 4;
      addPage += pageJsonLen(level) + 1;
    }
    if (newLabels) {
      add += utf8Len(JSON.stringify(labels)) + 1;
      addPage += pageJsonLen(labels) + 1;
    }
    if (bytes + add > maxBytes || page + addPage > maxPage) break;
    bytes += add;
    page += addPage;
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

// ---------- static SVG form ----------

const PAD = 6;
const MIN_REST = 120;

function cellText(t: TableData, ci: number, v: string | number | null): string {
  const col = t.columns[ci];
  if (col === undefined || v === null) return "";
  if (col.dict !== undefined && typeof v === "number") return col.dict[v] ?? "";
  if (col.type === "time" && typeof v === "number") return formatTime(v, "ms");
  if (col.type === "duration" && typeof v === "number") return formatValue(v, "milliseconds"); // never exponent notation (C2-Q07)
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
  // the flexible columns never collapse to 0: below MIN_REST the table is simply wider than `width` and is clipped
  const rest = Math.max(MIN_REST, width - fixed.reduce((a, b) => a + b, 0));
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
