// Owning task: MT3 (profile command: summaries for data files and snapshots). contracts §5.10, §9.
import { isAbsolute, relative, resolve, sep } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type { PipelineDeps, ShapeSummary, SummarySource } from "../contracts/index.js";
import { canonicalJson } from "../format.js";

/** The part of `PipelineDeps` that `profile` uses, so the CLI need not build the other stages. */
export type ProfileDeps = Pick<PipelineDeps, "cwd" | "adapters" | "profile">;

const shown = (cwd: string, path: string): string => {
  const rel = relative(resolve(cwd), resolve(cwd, path)).split(sep).join("/");
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? (rel.split("/").pop() ?? "") : rel;
};

/** Loads a data file or snapshot (files use FILE_LIMITS, D-13) and summarizes it. Never touches the network. */
export async function profile(deps: ProfileDeps, path: string): Promise<ShapeSummary> {
  const loaded = await deps.adapters.parseFile(path, {
    cwd: deps.cwd,
    limits: FILE_LIMITS,
    maxBytes: MAX_FILE_BYTES,
  });
  const p = loaded.provenance;
  let source: SummarySource;
  if (p.type === "file") {
    source = { file: p.file, format: p.format };
  } else {
    source = {
      file: shown(deps.cwd, path),
      format: "miraviz-snapshot",
      source: p.source,
      connector: p.connector,
      query: canonicalJson(p.query),
      time:
        p.range === null
          ? null
          : {
              from: new Date(p.range.fromMs).toISOString(),
              to: new Date(p.range.toMs).toISOString(),
            },
    };
  }
  return deps.profile.summarize(loaded.dataset, source);
}
