// contracts §5.6 phase 4 (data): load diagnostics, E_NO_SNAPSHOT, W_STALE_SNAPSHOT, W_TRUNCATED.
import type { Diagnostic, RuleContext, Truncation } from "../contracts/index.js";
import { canonicalJson } from "../format.js";
import { makeDiagnostic, ptr } from "./diag.js";

/**
 * Pure. `truncations` (optional) carries each loaded dataset's `Truncation`, which `EntryState` does not hold; without
 * it the W_TRUNCATED message omits the limit.
 */
export function checkEntryStates(
  ctx: RuleContext,
  truncations: Readonly<Record<string, Truncation>> = {},
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const id of Object.keys(ctx.spec.data).sort()) {
    const entry = ctx.spec.data[id];
    const state = ctx.entries[id];
    if (entry === undefined || state === undefined) continue;
    if (state.status === "failed") {
      out.push(...state.diagnostics);
    } else if (state.status === "not-fetched") {
      if ("source" in entry) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_NO_SNAPSHOT",
            ptr("data", id),
            `data entry "${id}" has not been fetched`,
            `run miraviz fetch ${ctx.specFile} --data ${id}`,
          ),
        );
      }
    } else {
      if ("source" in entry && state.provenance.type === "source") {
        const sourceDiffers = state.provenance.source !== entry.source;
        const queryDiffers = canonicalJson(state.provenance.query) !== canonicalJson(entry.query);
        if (sourceDiffers || queryDiffers) {
          out.push(
            makeDiagnostic(
              ctx,
              "W_STALE_SNAPSHOT",
              ptr("data", id, "query"),
              `snapshot for "${id}" was fetched with a different ${sourceDiffers ? "source" : "query"}`,
              `run miraviz fetch ${ctx.specFile} --data ${id}`,
            ),
          );
        }
      }
      if (state.summary.truncated) {
        const hit = truncations[id]?.hits[0];
        out.push(
          makeDiagnostic(
            ctx,
            "W_TRUNCATED",
            ptr("data", id),
            hit
              ? `data was truncated at ${hit.limit}=${hit.max}`
              : "data was truncated at a fetch limit",
            "aggregate in the query or narrow the range",
          ),
        );
      }
    }
  }
  return out;
}
