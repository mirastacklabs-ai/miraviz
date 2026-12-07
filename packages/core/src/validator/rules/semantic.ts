// contracts §5.6 semantic-phase rules owned by P2 (transform-kind, unknown-label, signal-chart).
// The metric rules (counter-no-rate, hist-raw-buckets, too-many-series, unit-mix, log-scale, gaps,
// stacked-gauge) belong to MT5 and register in `RULES` (../run.ts).
import type {
  Diagnostic,
  PanelKind,
  PanelState,
  Rule,
  RuleContext,
  Transform,
} from "../../contracts/index.js";
import { panelDataIds, volumeConnectorOf } from "../context.js";
import { makeDiagnostic, ptr, suggestFrom } from "../diag.js";
import { chartsForKind, INTENT_CHARTS, INTENT_KIND } from "../tables.js";

const stateOf = (ctx: RuleContext, i: number): PanelState | undefined =>
  ctx.panels.find((p) => p.panelIndex === i);

export const transformKind: Rule = {
  id: "transform-kind",
  codes: ["E_TRANSFORM_KIND"],
  phase: "semantic",
  check(ctx) {
    const out: Diagnostic[] = [];
    const seen = new Set<string>();
    ctx.spec.panels.forEach((_p, i) => {
      for (const input of stateOf(ctx, i)?.inputs ?? []) {
        const o = input.outcome;
        if (o === null || o.ok || o.error.code !== "E_TRANSFORM_KIND") continue;
        const pointer = `${ptr("panels", i, "transform")}${o.error.pointer}`;
        const key = `${pointer}\0${o.error.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(
          makeDiagnostic(ctx, "E_TRANSFORM_KIND", pointer, o.error.message, o.error.suggestion),
        );
      }
    });
    return out;
  },
};

function labelRefs(op: Transform): Array<{ label: string; sub: Array<string | number> }> {
  switch (op.op) {
    case "filter":
      return [{ label: op.label, sub: ["label"] }];
    case "sum":
    case "avg":
    case "min":
    case "max":
    case "histogram_quantile":
    case "percentile":
    case "count_over_time":
      return (op.by ?? []).map((label, k) => ({ label, sub: ["by", k] }));
    default:
      return [];
  }
}

/** Index of the op a transform error points at (`/<j>/op`); 0 when it cannot be read, so no label check runs. */
function failingOp(pointer: string): number {
  const n = Number(pointer.split("/")[1]);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

export const unknownLabel: Rule = {
  id: "unknown-label",
  codes: ["E_UNKNOWN_LABEL"],
  phase: "semantic",
  check(ctx) {
    const out: Diagnostic[] = [];
    const seen = new Set<string>();
    const report = (pointer: string, label: string, labels: readonly string[]): void => {
      if (labels.includes(label) || seen.has(pointer)) return;
      seen.add(pointer);
      out.push(
        makeDiagnostic(
          ctx,
          "E_UNKNOWN_LABEL",
          pointer,
          `label "${label}" is not in the data at this step`,
          suggestFrom(label, labels, "labels"),
        ),
      );
    };
    ctx.spec.panels.forEach((p, i) => {
      for (const input of stateOf(ctx, i)?.inputs ?? []) {
        const o = input.outcome;
        if (o === null) continue;
        const failedAt = o.ok ? Infinity : failingOp(o.error.pointer);
        (p.transform ?? []).forEach((op, j) => {
          if (j >= failedAt) return;
          const step = o.steps[j];
          if (step === undefined) return;
          for (const ref of labelRefs(op)) {
            report(ptr("panels", i, "transform", j, ...ref.sub), ref.label, step.labels);
          }
        });
        const color = p.encoding?.color;
        const last = o.steps[o.steps.length - 1];
        if (o.ok && color !== undefined && last !== undefined) {
          report(ptr("panels", i, "encoding", "color"), color, last.labels);
        }
      }
    });
    return out;
  },
};

export const signalChart: Rule = {
  id: "signal-chart",
  codes: ["E_SIGNAL_CHART_MISMATCH"],
  phase: "semantic",
  check(ctx) {
    const out: Diagnostic[] = [];
    ctx.spec.panels.forEach((p, i) => {
      if (!INTENT_CHARTS[p.intent].includes(p.chart)) return; // E_INTENT_CHART_MISMATCH owns it
      const inputs = stateOf(ctx, i)?.inputs ?? [];
      const outcomes = inputs.map((x) => x.outcome);
      if (inputs.length === 0 || outcomes.some((o) => o === null || !o.ok)) return;
      const done = outcomes.flatMap((o) => (o !== null && o.ok ? [o] : []));
      const pointer = ptr("panels", i, "chart");
      const kinds = [...new Set(done.map((o) => o.output.kind))].sort() as PanelKind[];
      if (kinds.length > 1) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_SIGNAL_CHART_MISMATCH",
            pointer,
            `chart "${p.chart}" cannot mix ${kinds.join(" and ")} data`,
            "use data entries of one kind in each panel",
          ),
        );
        return;
      }
      const kind = kinds[0] as PanelKind;
      const required = INTENT_KIND[p.intent];
      const mismatch = (message: string, suggestion: string): void => {
        out.push(makeDiagnostic(ctx, "E_SIGNAL_CHART_MISMATCH", pointer, message, suggestion));
      };
      if (kind !== required) {
        let s = `for ${kind} use: ${chartsForKind(kind).join(", ")}`;
        if (p.intent === "log-volume" && kind === "log") s += "; add group_by_level";
        if (p.intent === "flame-diff" && kind === "profile") s += "; add diff";
        mismatch(`chart "${p.chart}" cannot show ${kind} data`, s);
        return;
      }
      if (p.intent === "distribution" && (p.chart === "histogram" || p.chart === "heatmap")) {
        const notHist = done.some((o) => o.steps[o.steps.length - 1]?.metricType !== "histogram");
        if (notHist) {
          mismatch(
            `chart "${p.chart}" cannot show non-histogram metric data`,
            "add bucketize, or use chart boxplot",
          );
        }
      }
      if (p.intent === "log-volume") {
        const ids = panelDataIds(p.data);
        const bad = ids.some((id) => {
          const e = Object.hasOwn(ctx.entries, id) ? ctx.entries[id] : undefined;
          if (e?.status !== "loaded") return false;
          if (e.kind === "log") return false;
          const type = volumeConnectorOf(ctx, id);
          return !(type === "loki" || type === "victorialogs");
        });
        if (bad) {
          mismatch(
            `chart "${p.chart}" cannot show metric data that is not a log volume`,
            "use log data with group_by_level, or a LogQL/LogsQL metric query",
          );
        }
      }
    });
    return out;
  },
};
