// The reference-phase checks `fetch` needs before it touches the network (contracts §5.10: "validates the parse,
// schema and reference phases first"): duplicate-id, data-ref, source-unknown, query-shape and time (D-12). The
// remaining reference rules (intent-chart, path) belong to the validator (P2); P2 replaces this file with `runRules`.
import type { Diagnostic, DiagnosticCode, Spec, SourcesConfig } from "../contracts/index.js";
import { didYouMean, didYouMeanText } from "../spec/did-you-mean.js";
import { checkQueryShape } from "../spec/query-shape.js";
import { sanitizeText } from "../helpers/text.js";
import { MiravizError } from "../errors.js";
import { parseDuration, parseTimeExpr } from "../time.js";

export function diag(
  code: DiagnosticCode,
  pointer: string,
  message: string,
  suggestion: string | undefined,
  file: string,
): Diagnostic {
  return {
    code,
    severity: "error",
    pointer,
    message: sanitizeText(message, 300),
    ...(suggestion !== undefined ? { suggestion: sanitizeText(suggestion, 300) } : {}),
    file,
  };
}

/** Reference time used only to compare two relative expressions with each other (offsets), never as "now". */
const REF_NOW = 2_000_000_000_000;

const isRelative = (t: string): boolean => t === "now" || t.startsWith("now-");

function timeIssues(spec: Spec, file: string): Diagnostic[] {
  const t = spec.time;
  if (t === undefined) return [];
  const out: Diagnostic[] = [];
  const parsed: Record<string, number | undefined> = {};
  for (const k of ["from", "to"] as const) {
    try {
      parsed[k] = parseTimeExpr(t[k], isRelative(t[k]) ? REF_NOW : null);
    } catch (e) {
      const m = e instanceof MiravizError ? e.message : "invalid time";
      out.push(diag("E_TIME", `/time/${k}`, `time.${k}: ${m}`, undefined, file));
    }
  }
  if (t.step !== undefined) {
    try {
      parseDuration(t.step);
    } catch (e) {
      const m = e instanceof MiravizError ? e.message : "invalid duration";
      out.push(diag("E_TIME", "/time/step", `time.step: ${m}`, undefined, file));
    }
  }
  const { from, to } = parsed;
  if (
    from !== undefined &&
    to !== undefined &&
    isRelative(t.from) === isRelative(t.to) && // a mixed pair is checked once resolved
    from >= to
  ) {
    out.push(diag("E_TIME", "/time", "time range is empty: from ≥ to", "swap from and to", file));
  }
  return out;
}

function panelIssues(spec: Spec, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const ids = Object.keys(spec.data);
  const ref = (id: string, pointer: string): void => {
    if (Object.hasOwn(spec.data, id)) return;
    const near = didYouMean(id, ids);
    out.push(
      diag(
        "E_UNKNOWN_DATA_REF",
        pointer,
        `data entry "${id}" does not exist`,
        near.length > 0 ? didYouMeanText(near) : `defined: ${ids.join(", ")}`,
        file,
      ),
    );
  };
  const seen = new Set<string>();
  spec.panels.forEach((panel, i) => {
    if (seen.has(panel.id)) {
      out.push(
        diag(
          "E_DUPLICATE_ID",
          `/panels/${i}/id`,
          `panel id "${panel.id}" is used more than once`,
          "use a unique kebab-case id",
          file,
        ),
      );
    }
    seen.add(panel.id);
    if (typeof panel.data === "string") ref(panel.data, `/panels/${i}/data`);
    else panel.data.forEach((id, j) => ref(id, `/panels/${i}/data/${j}`));
    (panel.transform ?? []).forEach((t, j) => {
      if (t.op === "diff") ref(t.baseline, `/panels/${i}/transform/${j}/baseline`);
    });
  });
  return out;
}

/** Errors from the checks above, in pointer order. `sources` is required (fetch needs it). `rangeGiven`: the
 *  caller supplies the whole range (`fetch --from --to`, D-37), so a missing `time` is not an error. */
export function referenceIssues(
  spec: Spec,
  sources: SourcesConfig,
  file: string,
  rangeGiven = false,
): Diagnostic[] {
  const out: Diagnostic[] = panelIssues(spec, file);
  let timeRanged = false;
  for (const id of Object.keys(spec.data)) {
    const entry = spec.data[id];
    if (entry === undefined || !("source" in entry)) continue;
    const def = Object.hasOwn(sources.sources, entry.source)
      ? sources.sources[entry.source]
      : undefined;
    if (def === undefined) {
      const near = didYouMean(entry.source, Object.keys(sources.sources));
      out.push(
        diag(
          "E_SOURCE_UNKNOWN",
          `/data/${id}/source`,
          `source "${entry.source}" is not in miraviz.sources.json`,
          near.length > 0 ? didYouMeanText(near) : "run miraviz sources list",
          file,
        ),
      );
      continue;
    }
    if (def.type !== "pprof-http") timeRanged = true;
    for (const issue of checkQueryShape(def.type, entry.query)) {
      out.push(
        diag(
          "E_QUERY_SHAPE",
          `/data/${id}/query${issue.pointer}`,
          `query for ${def.type}: ${issue.message}`,
          `check the query against the ${def.type} query shape`,
          file,
        ),
      );
    }
  }
  if (timeRanged && spec.time === undefined && !rangeGiven) {
    out.push(
      diag(
        "E_TIME",
        "",
        "time is required: a data entry uses a time-ranged source",
        'add "time": {"from": "now-1h", "to": "now"}',
        file,
      ),
    );
  }
  out.push(...timeIssues(spec, file));
  return out;
}
