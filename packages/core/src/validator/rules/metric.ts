// contracts §5.6 / §8 semantic-phase metric rules owned by MT5: counter-no-rate, hist-raw-buckets,
// too-many-series, unit-mix, log-scale, gaps, stacked-gauge. All read the final `DatasetShape` of each input.
import type {
  Chart,
  DatasetShape,
  Diagnostic,
  Panel,
  Rule,
  RuleContext,
} from "../../contracts/index.js";
import { makeDiagnostic, ptr } from "../diag.js";

export const MAX_SERIES = 20;
export const MAX_SPAN_ORDERS = 3;
export const MAX_GAPS_PCT = 5;

interface Final {
  dataId: string;
  shape: DatasetShape;
}

/** Final metric shapes of a panel's inputs, in input order; unloaded, failed and non-metric inputs are skipped. */
function finals(ctx: RuleContext, i: number): Final[] {
  const out: Final[] = [];
  for (const input of ctx.panels.find((p) => p.panelIndex === i)?.inputs ?? []) {
    const o = input.outcome;
    if (o === null || !o.ok) continue;
    const shape = o.steps[o.steps.length - 1];
    if (shape !== undefined && shape.kind === "metric") out.push({ dataId: input.dataId, shape });
  }
  return out;
}

function eachPanel(
  ctx: RuleContext,
  fn: (p: Panel, i: number, f: Final[]) => Diagnostic | undefined,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  ctx.spec.panels.forEach((p, i) => {
    const d = fn(p, i, finals(ctx, i));
    if (d !== undefined) out.push(d);
  });
  return out;
}

export const counterNoRate: Rule = {
  id: "counter-no-rate",
  codes: ["E_COUNTER_NO_RATE"],
  phase: "semantic",
  check(ctx) {
    const out: Diagnostic[] = [];
    ctx.spec.panels.forEach((_p, i) => {
      const seen = new Set<string>();
      for (const f of finals(ctx, i)) {
        if (f.shape.metricType !== "counter" || seen.has(f.dataId)) continue;
        seen.add(f.dataId);
        out.push(
          makeDiagnostic(
            ctx,
            "E_COUNTER_NO_RATE",
            ptr("panels", i, "data"),
            `"${f.dataId}" is a counter plotted raw`,
            'add rate in the query (rate(x[5m])) or {"op": "rate"} as the first transform; if it is not a counter, set "metricType": "gauge" on the data entry',
          ),
        );
      }
    });
    return out;
  },
};

export const histRawBuckets: Rule = {
  id: "hist-raw-buckets",
  codes: ["E_HIST_RAW_BUCKETS"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (p, i, f) =>
      p.chart !== "histogram" &&
      p.chart !== "heatmap" &&
      f.some((x) => x.shape.metricType === "histogram")
        ? makeDiagnostic(
            ctx,
            "E_HIST_RAW_BUCKETS",
            ptr("panels", i, "chart"),
            `histogram buckets plotted directly on ${p.chart}`,
            'add {"op": "histogram_quantile", "q": 0.95} or use intent distribution with chart heatmap',
          )
        : undefined,
    ),
};

const SERIES_CHARTS: readonly Chart[] = [
  "line",
  "area",
  "area-stacked",
  "bar-stacked",
  "line-dual-axis",
];

export const tooManySeries: Rule = {
  id: "too-many-series",
  codes: ["E_TOO_MANY_SERIES"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (p, i, f) => {
      if (!SERIES_CHARTS.includes(p.chart) || f.length === 0) return undefined;
      // line-dual-axis: data[0] on the left axis, data[1] on the right (per axis); others share one axis.
      const perAxis =
        p.chart === "line-dual-axis"
          ? f.map((x) => x.shape.seriesCount)
          : [f.reduce((n, x) => n + x.shape.seriesCount, 0)];
      const n = Math.max(...perAxis);
      if (n <= MAX_SERIES) return undefined;
      return makeDiagnostic(
        ctx,
        "E_TOO_MANY_SERIES",
        ptr("panels", i, "chart"),
        `${n} series on ${p.chart} (max ${MAX_SERIES})`,
        'add {"op": "topk", "k": 10, "by": "max"} or {"op": "sum", "by": [...]}',
      );
    }),
};

/** Charts whose inputs share one value axis (line-dual-axis and scatter give each input its own axis). */
const SHARED_AXIS_EXCLUDED: readonly Chart[] = ["line-dual-axis", "scatter"];

export const unitMix: Rule = {
  id: "unit-mix",
  codes: ["E_UNIT_MIX"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (p, i, f) => {
      if (SHARED_AXIS_EXCLUDED.includes(p.chart) || f.length < 2) return undefined;
      const set = new Set(f.map((x) => p.encoding?.y?.unit ?? x.shape.unit ?? "(none)"));
      if (set.size < 2) return undefined;
      const [u1, u2] = [...set].sort();
      return makeDiagnostic(
        ctx,
        "E_UNIT_MIX",
        ptr("panels", i, "data"),
        `units ${u1} and ${u2} share one axis`,
        "use chart line-dual-axis or split into two panels",
      );
    }),
};

const LOG_CHARTS: readonly Chart[] = [
  "line",
  "area",
  "area-stacked",
  "bar",
  "bar-stacked",
  "bar-horizontal",
  "bar-grouped",
  "line-dual-axis",
  "scatter",
  "boxplot",
];

/** The axis an input is drawn on: dual axis input 0 -> y, others -> y2; scatter input 0 -> x, others -> y; else y. */
function axisOf(p: Panel, position: number): "x" | "y" | "y2" {
  if (p.chart === "line-dual-axis") return position === 0 ? "y" : "y2";
  if (p.chart === "scatter") return position === 0 ? "x" : "y";
  return "y";
}

/** `scale` of the axis an input is drawn on. */
function axisScale(p: Panel, position: number): "linear" | "log" | undefined {
  return p.encoding?.[axisOf(p, position)]?.scale;
}

/** D-189: any non-null value <= 0 in a metric output (a log axis cannot show it). Absent series are no data. */
function hasNonPositive(output: unknown): boolean {
  const series = (output as { series?: unknown }).series;
  if (!Array.isArray(series)) return false;
  for (const s of series as Array<{ points?: unknown }>) {
    if (!Array.isArray(s.points)) continue;
    for (const pt of s.points as Array<[number, number | null]>) {
      if (pt[1] !== null && pt[1] <= 0) return true;
    }
  }
  return false;
}

export const logScale: Rule = {
  id: "log-scale",
  codes: ["W_LOG_SCALE"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (p, i) => {
      if (!LOG_CHARTS.includes(p.chart)) return undefined;
      // Per axis: the inputs drawn on it and the widest span among them (only inputs that would warn).
      const axes = new Map<string, { worst: number; outputs: unknown[] }>();
      (ctx.panels.find((s) => s.panelIndex === i)?.inputs ?? []).forEach((input, pos) => {
        const o = input.outcome;
        const shape = o !== null && o.ok ? o.steps[o.steps.length - 1] : undefined;
        if (o === null || !o.ok || shape === undefined || shape.kind !== "metric") return;
        const axis = axisOf(p, pos);
        const a = axes.get(axis) ?? { worst: 0, outputs: [] };
        axes.set(axis, a);
        a.outputs.push(o.output);
        const span = shape.spanOrders ?? 0;
        if (span > MAX_SPAN_ORDERS && axisScale(p, pos) !== "log")
          a.worst = Math.max(a.worst, span);
      });
      let worst = 0;
      let worstAxis = "y";
      for (const [axis, a] of axes) {
        // Scan lazily: only an axis that would warn is read, and a value <= 0 on it drops the suggestion.
        if (a.worst > MAX_SPAN_ORDERS && !a.outputs.some(hasNonPositive)) {
          if (a.worst > worst) {
            worst = a.worst;
            worstAxis = axis;
          }
        }
      }
      if (worst === 0) return undefined;
      return makeDiagnostic(
        ctx,
        "W_LOG_SCALE",
        ptr("panels", i, "encoding"),
        `values span ${worst} orders of magnitude`,
        `set encoding.${worstAxis}.scale to "log"`,
      );
    }),
};

export const gaps: Rule = {
  id: "gaps",
  codes: ["W_GAPS"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (_p, i, f) => {
      const worst = Math.max(0, ...f.map((x) => x.shape.gapsPct ?? 0));
      if (worst <= MAX_GAPS_PCT) return undefined;
      return makeDiagnostic(
        ctx,
        "W_GAPS",
        ptr("panels", i, "data"),
        `${worst}% of points are missing`,
        "check scrape gaps, or resample to a coarser step",
      );
    }),
};

const ADDITIVE_OPS = new Set(["rate", "increase", "count_over_time", "group_by_level"]);

export const stackedGauge: Rule = {
  id: "stacked-gauge",
  codes: ["W_STACKED_GAUGE"],
  phase: "semantic",
  check: (ctx) =>
    eachPanel(ctx, (p, i, f) => {
      if (p.chart !== "area-stacked" && p.chart !== "bar-stacked") return undefined;
      if ((p.transform ?? []).some((t) => ADDITIVE_OPS.has(t.op))) return undefined;
      if (!f.some((x) => x.shape.metricType === "gauge")) return undefined;
      return makeDiagnostic(
        ctx,
        "W_STACKED_GAUGE",
        ptr("panels", i, "chart"),
        "stacking gauge values that may not add up",
        "use line/area, or stack rates and counts only",
      );
    }),
};

export const METRIC_RULES: readonly Rule[] = [
  counterNoRate,
  histRawBuckets,
  tooManySeries,
  unitMix,
  logScale,
  gaps,
  stackedGauge,
];
