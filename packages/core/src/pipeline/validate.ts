// Owning task: P2 (validator). contracts §5.6 (phases), §5.10 (pipeline), §7 (snapshots), §9 (`validate`).
import { posix, resolve } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type {
  Dataset,
  Diagnostic,
  EntryState,
  PanelState,
  PipelineDeps,
  RuleContext,
  Spec,
  Truncation,
  ValidateResult,
} from "../contracts/index.js";
import { isMiravizError } from "../errors.js";
import { deserializeDataset } from "../serialize.js";
import { parseSpec } from "../spec/parse-spec.js";
import { panelDataIds } from "../validator/context.js";
import { checkEntryStates } from "../validator/entries.js";
import { runRules, sortDiagnostics } from "../validator/run.js";
import { readUnderCwd } from "./paths.js";
import { summarizeLoaded } from "./profile.js";

const SPEC_MAX_BYTES = 262144;
/** `validate` returns at most this many diagnostics (§5.6). */
const MAX_DIAGNOSTICS = 50;

const hasErrors = (d: readonly Diagnostic[]): boolean => d.some((x) => x.severity === "error");

/** Min..max timestamp of a dataset in ms (the `TransformContext.range` of a file entry, §3.7). */
function extentOf(d: Dataset): { fromMs: number; toMs: number } | undefined {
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
  return Number.isFinite(lo) && Number.isFinite(hi) ? { fromMs: lo, toMs: hi } : undefined;
}

interface Loaded {
  entries: Record<string, EntryState>;
  datasets: Record<string, Dataset>;
  ranges: Record<string, { fromMs: number; toMs: number } | undefined>;
  truncations: Record<string, Truncation>;
}

const failed = (e: unknown, file: string): EntryState => {
  if (!isMiravizError(e)) throw e;
  return {
    status: "failed",
    diagnostics: e.diagnostics.map((d) => (d.file === undefined ? { ...d, file } : d)),
  };
};

/** Phase 4: loads each data entry (files through the adapters, source entries from their snapshot). */
async function loadEntries(deps: PipelineDeps, spec: Spec, specPath: string, specFile: string) {
  const { cwd } = deps;
  const out: Loaded = { entries: {}, datasets: {}, ranges: {}, truncations: {} };
  const note = (id: string, loaded: Parameters<typeof summarizeLoaded>[1], path: string): void => {
    const summary = summarizeLoaded(deps, loaded, path);
    const state: EntryState = {
      status: "loaded",
      kind: loaded.dataset.kind,
      provenance: loaded.provenance,
      summary,
      ...(loaded.provenance.type === "source" ? { snapshotFile: path } : {}),
    };
    out.entries[id] = state;
    out.datasets[id] = loaded.dataset;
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
        });
        note(id, loaded, path);
      } catch (e) {
        out.entries[id] = failed(e, path);
      }
      continue;
    }
    const snapPath = deps.snapshots.path(cwd, resolve(cwd, specPath), id);
    try {
      const snap = await deps.snapshots.read(snapPath, cwd);
      if (snap.spec.file !== specFile || snap.spec.dataId !== id) {
        out.entries[id] = { status: "not-fetched" };
        continue;
      }
      note(id, { dataset: deserializeDataset(snap.data), provenance: snap.provenance }, snapPath);
    } catch (e) {
      if (isMiravizError(e) && e.diagnostics[0]?.code === "E_FILE_NOT_FOUND") {
        out.entries[id] = { status: "not-fetched" };
      } else out.entries[id] = failed(e, snapPath);
    }
  }
  return out;
}

/** Phase 5 input: every panel's inputs through the transforms. An input whose entry is not loaded has `outcome: null`. */
function applyPanels(deps: PipelineDeps, spec: Spec, loaded: Loaded): PanelState[] {
  return spec.panels.map((panel, panelIndex) => {
    const ids = panelDataIds(panel.data);
    const all = ids.every((id) => Object.hasOwn(loaded.datasets, id));
    return {
      panelIndex,
      inputs: ids.map((dataId) => {
        // A panel whose inputs are not all loaded is skipped by the rules (§5.6 phase 5).
        if (!all) return { dataId, outcome: null };
        const range = loaded.ranges[dataId];
        return {
          dataId,
          outcome: deps.transform.apply(loaded.datasets[dataId] as Dataset, panel.transform ?? [], {
            entries: loaded.datasets,
            ...(range !== undefined ? { range } : {}),
          }),
        };
      }),
    };
  });
}

export async function validate(deps: PipelineDeps, specPath: string): Promise<ValidateResult> {
  const { text, rel: specFile } = await readUnderCwd(deps.cwd, specPath, SPEC_MAX_BYTES);
  const diagnostics: Diagnostic[] = [];
  const finish = (): ValidateResult => {
    const all = sortDiagnostics(diagnostics);
    return {
      valid: !hasErrors(all),
      errorCount: all.filter((d) => d.severity === "error").length,
      warningCount: all.filter((d) => d.severity === "warning").length,
      diagnostics: all.slice(0, MAX_DIAGNOSTICS),
      truncated: all.length > MAX_DIAGNOSTICS,
    };
  };

  // 1-2. parse and schema.
  const parsed = parseSpec(text, specFile);
  diagnostics.push(...parsed.diagnostics);
  if (parsed.spec === undefined || hasErrors(parsed.diagnostics)) return finish();
  const spec = parsed.spec;
  const sources = deps.loadSources();

  // 3. reference.
  const base: RuleContext = { spec, specFile, sources, entries: {}, panels: [] };
  const reference = runRules(base, "reference");
  diagnostics.push(...reference);
  if (hasErrors(reference)) return finish();

  // 4. data (+ the post-data pass when the sources config is absent).
  const loaded = await loadEntries(deps, spec, specPath, specFile);
  const withData: RuleContext = { ...base, entries: loaded.entries };
  diagnostics.push(...checkEntryStates(withData, loaded.truncations));
  diagnostics.push(...runRules(withData, "post-data"));

  // 5. semantic: panels whose inputs are not all loaded are skipped by the rules (outcome null).
  const panels = applyPanels(deps, spec, loaded);
  diagnostics.push(...runRules({ ...withData, panels }, "semantic"));
  return finish();
}
