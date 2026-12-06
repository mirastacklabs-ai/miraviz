// contracts §5.10 render: loads every data entry (files and fetched snapshots) from disk. Never touches the network.
import { dirname, resolve } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type { Dataset, LoadedData, PipelineDeps, Spec } from "../contracts/index.js";
import { isMiravizError, MiravizError } from "../errors.js";
import { formatTime } from "../format.js";

export interface LoadedEntry {
  id: string;
  loaded: LoadedData;
  /** provenance range, else the data extent; null when neither exists (e.g. a profile). */
  range: { fromMs: number; toMs: number } | null;
}

export function extentOf(d: Dataset): { fromMs: number; toMs: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  const see = (t: number): void => {
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  };
  switch (d.kind) {
    case "metric":
      for (const s of d.series) for (const p of s.points) see(p[0]);
      break;
    case "log":
      for (const e of d.entries) see(e.ts);
      break;
    case "trace":
      for (const s of d.spans) {
        see(Number(s.startNs / 1_000_000n));
        see(Number(s.endNs / 1_000_000n));
      }
      break;
    case "profile":
      break;
  }
  return lo <= hi ? { fromMs: lo, toMs: hi } : null;
}

/** Loads every data entry in spec order. File paths are relative to the spec's directory; a source entry reads its
 *  snapshot (no snapshot → E_NO_SNAPSHOT). */
export async function loadEntries(
  deps: PipelineDeps,
  spec: Spec,
  specAbs: string,
  specFile: string,
): Promise<LoadedEntry[]> {
  const out: LoadedEntry[] = [];
  for (const id of Object.keys(spec.data)) {
    const entry = spec.data[id];
    if (entry === undefined) continue;
    const isFile = "file" in entry;
    const path = isFile
      ? resolve(dirname(specAbs), entry.file)
      : deps.snapshots.path(deps.cwd, specAbs, id);
    let loaded: LoadedData;
    try {
      loaded = await deps.adapters.parseFile(path, {
        cwd: deps.cwd,
        limits: FILE_LIMITS,
        maxBytes: MAX_FILE_BYTES,
        ...(isFile && entry.metricType !== undefined
          ? { metricTypeOverride: entry.metricType }
          : {}),
      });
    } catch (e) {
      if (!isFile && isMiravizError(e) && e.diagnostics[0]?.code === "E_FILE_NOT_FOUND") {
        throw new MiravizError("E_NO_SNAPSHOT", `data entry "${id}" has not been fetched`, {
          pointer: `/data/${id}`,
          suggestion: `run miraviz fetch ${specFile} --data ${id}`,
          file: specFile,
        });
      }
      throw e;
    }
    const p = loaded.provenance;
    const range =
      p.type === "source" && p.range !== null
        ? { fromMs: p.range.fromMs, toMs: p.range.toMs }
        : extentOf(loaded.dataset);
    out.push({ id, loaded, range });
  }
  return out;
}

/** Header sources (§6): `<file basename>` or `<source> (<connector>)`, in spec data order. */
export function headerSources(spec: Spec, entries: readonly LoadedEntry[]): string[] {
  return entries.map((e) => {
    const p = e.loaded.provenance;
    if (p.type === "source") return `${p.source} (${p.connector})`;
    const f = spec.data[e.id];
    const file = f !== undefined && "file" in f ? f.file : p.file;
    return file.slice(file.lastIndexOf("/") + 1);
  });
}

/** Union of the entry ranges, or null. */
export function headerRange(entries: readonly LoadedEntry[]): {
  range: { from: string; to: string } | null;
  rangeText: string;
} {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of entries) {
    if (e.range === null) continue;
    lo = Math.min(lo, e.range.fromMs);
    hi = Math.max(hi, e.range.toMs);
  }
  if (lo > hi) return { range: null, rangeText: "" };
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
