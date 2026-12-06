// Owning task: MT3 (profile command: summaries for data files and snapshots). contracts §5.10, §9.
import { isAbsolute, relative, resolve, sep } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type { LoadedData, PipelineDeps, ShapeSummary, SummarySource } from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { canonicalJson } from "../format.js";

/** The part of `PipelineDeps` that `profile` uses, so the CLI need not build the other stages. */
export type ProfileDeps = Pick<PipelineDeps, "cwd" | "adapters" | "profile">;

const shown = (cwd: string, path: string): string => {
  const rel = relative(resolve(cwd), resolve(cwd, path)).split(sep).join("/");
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? (rel.split("/").pop() ?? "") : rel;
};

const MAX_MS = 8.64e15; // Date's range
const iso = (ms: number): string => {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_MS) {
    throw new MiravizError("E_PARSE", "snapshot time range is outside the supported range");
  }
  return new Date(ms).toISOString();
};

/** Loads a data file or snapshot (files use FILE_LIMITS, D-13) and summarizes it. Never touches the network. */
export async function profile(deps: ProfileDeps, path: string): Promise<ShapeSummary> {
  const loaded = await deps.adapters.parseFile(path, {
    cwd: deps.cwd,
    limits: FILE_LIMITS,
    maxBytes: MAX_FILE_BYTES,
  });
  return summarizeLoaded(deps, loaded, path);
}

/** Summarizes data that is already loaded from `path` (shared with `validate`). */
export function summarizeLoaded(deps: ProfileDeps, loaded: LoadedData, path: string): ShapeSummary {
  const p = loaded.provenance;
  let source: SummarySource;
  if (p.type === "file") {
    source = { file: shown(deps.cwd, p.file), format: p.format };
  } else {
    let query: string;
    try {
      query = canonicalJson(p.query);
    } catch {
      throw new MiravizError(
        "E_PARSE",
        "snapshot query contains a value that cannot be serialized",
      );
    }
    source = {
      file: shown(deps.cwd, path),
      format: "miraviz-snapshot",
      source: p.source,
      connector: p.connector,
      query,
      time: p.range === null ? null : { from: iso(p.range.fromMs), to: iso(p.range.toMs) },
    };
  }
  return deps.profile.summarize(loaded.dataset, source);
}
