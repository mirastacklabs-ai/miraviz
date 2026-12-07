// contracts §5.6 phase 4, §5.10: the one entry loader shared by `validate` and `render` (files through the adapters,
// source entries from their snapshot). Never touches the network.
import { lstat } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type {
  Dataset,
  Diagnostic,
  EntryState,
  LoadedData,
  PipelineDeps,
  Spec,
  Truncation,
} from "../contracts/index.js";
import { isMiravizError } from "../errors.js";
import { sanitizeText } from "../helpers/text.js";
import { deserializeDataset } from "../serialize.js";
import { relPosix } from "./paths.js";
import { summarizeLoaded } from "./profile.js";

export interface TimeRange {
  fromMs: number;
  toMs: number;
}

export interface Loaded {
  entries: Record<string, EntryState>;
  datasets: Record<string, Dataset>;
  /** provenance range, else the data extent; undefined when neither exists (e.g. a profile). */
  ranges: Record<string, TimeRange | undefined>;
  truncations: Record<string, Truncation>;
  /** Provenance of every loaded entry (the header sources of `render`). */
  loaded: Record<string, LoadedData>;
}

/** `Date`'s range: a time outside it cannot be formatted, so an extent that reaches it counts as no range. */
const MAX_MS = 8.64e15;
export const inDateRange = (ms: number): boolean => Number.isFinite(ms) && Math.abs(ms) <= MAX_MS;

/** Min..max timestamp of a dataset in ms (the `TransformContext.range` of a file entry, §3.7). */
export function extentOf(d: Dataset): TimeRange | undefined {
  let lo = Infinity;
  let hi = -Infinity;
  const see = (t: number): void => {
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  };
  if (d.kind === "metric") {
    for (const s of d.series) for (const [t] of s.points) see(t);
  } else if (d.kind === "log") {
    for (const e of d.entries) see(e.ts);
  } else if (d.kind === "trace") {
    for (const s of d.spans) {
      see(Number(s.startNs / 1_000_000n));
      see(Number(s.endNs / 1_000_000n));
    }
  }
  return inDateRange(lo) && inDateRange(hi) ? { fromMs: lo, toMs: hi } : undefined;
}

/** A failed entry's diagnostics point at the entry (`/data/<id>`); an inner adapter pointer goes into the message. */
const failed = (e: unknown, file: string, id: string): EntryState => {
  if (!isMiravizError(e)) throw e;
  const diagnostics: Diagnostic[] = e.diagnostics.map((d) => ({
    ...d,
    // `/metricType` is the entry's own field (D-135); any other inner pointer goes into the message.
    pointer: d.pointer === "/metricType" ? `/data/${id}/metricType` : `/data/${id}`,
    message:
      d.pointer === "" || d.pointer === "/metricType"
        ? d.message
        : `${d.message} (at ${d.pointer})`,
    ...(d.file === undefined ? { file } : {}),
  }));
  return { status: "failed", diagnostics };
};

/** Only ENOENT on the snapshot path means "not fetched"; anything else that exists but cannot be read is E_PATH. */
async function absent(abs: string): Promise<boolean> {
  try {
    await lstat(abs);
    return false;
  } catch (e) {
    return (e as { code?: string } | null)?.code === "ENOENT";
  }
}

/** Loads each data entry in spec order. File paths are relative to the spec's directory. */
export async function loadEntries(
  deps: PipelineDeps,
  spec: Spec,
  specPath: string,
  specFile: string,
): Promise<Loaded> {
  const { cwd } = deps;
  const out: Loaded = { entries: {}, datasets: {}, ranges: {}, truncations: {}, loaded: {} };
  const note = (id: string, loaded: LoadedData, path: string): void => {
    const summary = summarizeLoaded(deps, loaded, path);
    out.entries[id] = {
      status: "loaded",
      kind: loaded.dataset.kind,
      provenance: loaded.provenance,
      summary,
      ...(loaded.provenance.type === "source" ? { snapshotFile: path } : {}),
    };
    out.datasets[id] = loaded.dataset;
    out.loaded[id] = loaded;
    out.truncations[id] = loaded.dataset.truncation;
    const p = loaded.provenance;
    out.ranges[id] =
      p.type === "source" && p.range !== null
        ? { fromMs: p.range.fromMs, toMs: p.range.toMs }
        : extentOf(loaded.dataset);
  };
  for (const id of Object.keys(spec.data)) {
    const entry = spec.data[id];
    if (entry === undefined) continue;
    if ("file" in entry) {
      const path = posix.join(posix.dirname(specFile), entry.file);
      try {
        const loaded = await deps.adapters.parseFile(path, {
          cwd,
          limits: FILE_LIMITS,
          maxBytes: MAX_FILE_BYTES,
          ...(entry.metricType !== undefined ? { metricTypeOverride: entry.metricType } : {}),
        });
        note(id, loaded, path);
      } catch (e) {
        out.entries[id] = failed(e, path, id);
      }
      continue;
    }
    const snapAbs = deps.snapshots.path(cwd, resolve(cwd, specPath), id);
    const snapPath = relPosix(cwd, resolve(cwd, snapAbs));
    try {
      const snap = await deps.snapshots.read(snapAbs, cwd);
      if (snap.spec.file !== specFile || snap.spec.dataId !== id) {
        out.entries[id] = {
          status: "failed",
          diagnostics: [
            {
              code: "E_NO_SNAPSHOT",
              severity: "error",
              pointer: `/data/${id}`,
              message: "snapshot was fetched for a different spec or entry",
              suggestion: `run miraviz fetch ${specFile} --data ${id}`,
              file: specFile,
            },
          ],
        };
        continue;
      }
      note(id, { dataset: deserializeDataset(snap.data), provenance: snap.provenance }, snapAbs);
    } catch (e) {
      if (isMiravizError(e) && e.diagnostics[0]?.code === "E_FILE_NOT_FOUND") {
        out.entries[id] = (await absent(resolve(cwd, snapAbs)))
          ? { status: "not-fetched" }
          : {
              status: "failed",
              diagnostics: [
                {
                  code: "E_PATH",
                  severity: "error",
                  pointer: `/data/${id}`,
                  message: `snapshot "${sanitizeText(snapPath, 200)}" exists but cannot be read`,
                  suggestion: `delete it and run miraviz fetch ${specFile} --data ${id}`,
                  file: specFile,
                },
              ],
            };
      } else out.entries[id] = failed(e, snapPath, id);
    }
  }
  return out;
}
