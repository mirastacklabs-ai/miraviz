// contracts §5.10 render: header pieces (§6). Entries are loaded by the shared `loadEntries` (load-entries.ts).
import type { Spec } from "../contracts/index.js";
import { formatTime } from "../format.js";
import { inDateRange, type Loaded } from "./load-entries.js";

/** Header sources (§6): `<file basename>` or `<source> (<connector>)`, in spec data order. */
export function headerSources(spec: Spec, loaded: Pick<Loaded, "loaded">): string[] {
  const out: string[] = [];
  for (const id of Object.keys(spec.data)) {
    const p = loaded.loaded[id]?.provenance;
    if (p === undefined) continue;
    if (p.type === "source") out.push(`${p.source} (${p.connector})`);
    else {
      const f = spec.data[id];
      const file = f !== undefined && "file" in f ? f.file : p.file;
      out.push(file.slice(file.lastIndexOf("/") + 1));
    }
  }
  return out;
}

/** Union of the entry ranges, or null (also when a bound cannot be formatted). */
export function headerRange(loaded: Pick<Loaded, "ranges">): {
  range: { from: string; to: string } | null;
  rangeText: string;
} {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of Object.values(loaded.ranges)) {
    if (r === undefined) continue;
    lo = Math.min(lo, r.fromMs);
    hi = Math.max(hi, r.toMs);
  }
  if (!inDateRange(lo) || !inDateRange(hi) || lo > hi) return { range: null, rangeText: "" };
  return {
    range: { from: new Date(lo).toISOString(), to: new Date(hi).toISOString() },
    rangeText: `${formatTime(lo, "s")} – ${formatTime(hi, "s")} UTC`,
  };
}

/** D-29: sources joined with ", ", then " · " and the range text; the separator is dropped when either part is empty. */
export function metaLine(sources: readonly string[], rangeText: string): string {
  const s = sources.join(", ");
  return s !== "" && rangeText !== "" ? `${s} · ${rangeText}` : `${s}${rangeText}`;
}
