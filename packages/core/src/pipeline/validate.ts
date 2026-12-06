// Owning task: P2 (validator). contracts §5.6 (phases), §5.10 (pipeline), §7 (snapshots), §9 (`validate`).
import type {
  Dataset,
  Diagnostic,
  PanelState,
  PipelineDeps,
  RuleContext,
  Spec,
  ValidateResult,
} from "../contracts/index.js";
import { parseSpec } from "../spec/parse-spec.js";
import { panelDataIds } from "../validator/context.js";
import { checkEntryStates } from "../validator/entries.js";
import { runRules, sortDiagnostics } from "../validator/run.js";
import { readUnderCwd } from "./paths.js";
import { loadEntries, type Loaded } from "./load-entries.js";

const SPEC_MAX_BYTES = 262144;
/** `validate` returns at most this many diagnostics (§5.6). */
const MAX_DIAGNOSTICS = 50;

const hasErrors = (d: readonly Diagnostic[]): boolean => d.some((x) => x.severity === "error");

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

/** What `validate` found, with the data it loaded (so `render` need not load it again). */
export interface Validated {
  /** Every diagnostic, sorted, before the 50 cap. */
  all: Diagnostic[];
  spec?: Spec;
  specFile: string;
  loaded?: Loaded;
  /** Every panel's inputs after the transforms (set when the data phase ran). */
  panels?: PanelState[];
}

export async function validateDetailed(deps: PipelineDeps, specPath: string): Promise<Validated> {
  const { text, rel: specFile } = await readUnderCwd(deps.cwd, specPath, SPEC_MAX_BYTES);
  const diagnostics: Diagnostic[] = [];
  const finish = (extra: Partial<Validated> = {}): Validated => ({
    all: sortDiagnostics(diagnostics),
    specFile,
    ...extra,
  });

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
  if (hasErrors(reference)) return finish({ spec });

  // 4. data (+ the post-data pass when the sources config is absent).
  const loaded = await loadEntries(deps, spec, specPath, specFile);
  const withData: RuleContext = { ...base, entries: loaded.entries };
  diagnostics.push(...checkEntryStates(withData, loaded.truncations));
  diagnostics.push(...runRules(withData, "post-data"));

  // 5. semantic: panels whose inputs are not all loaded are skipped by the rules (outcome null).
  const panels = applyPanels(deps, spec, loaded);
  diagnostics.push(...runRules({ ...withData, panels }, "semantic"));
  return finish({ spec, loaded, panels });
}

export const toResult = (all: readonly Diagnostic[]): ValidateResult => ({
  valid: !hasErrors(all),
  errorCount: all.filter((d) => d.severity === "error").length,
  warningCount: all.filter((d) => d.severity === "warning").length,
  diagnostics: all.slice(0, MAX_DIAGNOSTICS),
  truncated: all.length > MAX_DIAGNOSTICS,
});

export async function validate(deps: PipelineDeps, specPath: string): Promise<ValidateResult> {
  return toResult((await validateDetailed(deps, specPath)).all);
}

/** The result plus every diagnostic before the cap (the CLI computes the exit class over all of them, W-Q02). */
export async function validateAll(
  deps: PipelineDeps,
  specPath: string,
): Promise<{ result: ValidateResult; all: Diagnostic[] }> {
  const { all } = await validateDetailed(deps, specPath);
  return { result: toResult(all), all };
}
