// @miraviz/transform: the closed transform set (contracts §3.7, §5.3).
import {
  MiravizError,
  compileFilterRegex,
  type ApplyTransformsFn,
  type Dataset,
  type DatasetShape,
  type PanelDataset,
  type PanelKind,
  type Transform,
  type TransformDef,
  type TransformOp,
} from "@miraviz/core";
import * as M from "./metric.js";
import * as O from "./other.js";
import { asLog, asMetric, asProfile, kindError } from "./util.js";
import { shapeOf } from "./shape.js";

export { shapeOf } from "./shape.js";
export { downsample, lttb } from "./lttb.js";

type Of<O extends TransformOp> = Extract<Transform, { op: O }>;

function def<O extends TransformOp>(
  op: O,
  accepts: readonly PanelKind[],
  produces: PanelKind | ((i: PanelKind) => PanelKind),
  apply: (input: PanelDataset, p: Of<O>, ctx: Parameters<TransformDef["apply"]>[2]) => PanelDataset,
): [TransformOp, TransformDef] {
  return [
    op,
    {
      op,
      accepts,
      produces: typeof produces === "function" ? produces : () => produces,
      apply: apply as unknown as TransformDef["apply"],
    },
  ];
}

/** Builds the label test of `filter`; regexes use core's linear-time compiler (D-18) on the value cut to 1024. */
function filterTest(p: Of<"filter">): (v: string) => boolean {
  if (p.operator === "=") return (v) => v === p.value;
  if (p.operator === "!=") return (v) => v !== p.value;
  let re: RegExp;
  try {
    re = compileFilterRegex(p.value);
  } catch {
    throw new MiravizError("E_SCHEMA", "filter value is not an accepted regular expression");
  }
  const negate = p.operator === "!~";
  return (v) => re.test(v.length > 1024 ? v.slice(0, 1024) : v) !== negate;
}

const METRIC: PanelKind[] = ["metric"];

export const TRANSFORMS: Readonly<Record<TransformOp, TransformDef>> = Object.freeze(
  Object.fromEntries([
    def("rate", METRIC, "metric", (i) => M.rate(asMetric("rate", i))),
    def("increase", METRIC, "metric", (i) => M.increase(asMetric("increase", i))),
    ...(["sum", "avg", "min", "max"] as const).map((op) =>
      def(op, METRIC, "metric", (i, p) => M.aggregate(asMetric(op, i), p as Of<typeof op>)),
    ),
    def("histogram_quantile", METRIC, "metric", (i, p) =>
      M.histogramQuantile(asMetric("histogram_quantile", i), p),
    ),
    def("percentile", METRIC, "metric", (i, p) => M.percentile(asMetric("percentile", i), p)),
    ...(["topk", "bottomk"] as const).map((op) =>
      def(op, METRIC, "metric", (i, p) => M.topk(asMetric(op, i), p as Of<typeof op>)),
    ),
    def(
      "filter",
      ["metric", "log"],
      (k) => k,
      (i, p) => {
        if (i.kind === "log") return O.filterLog(i, p, filterTest(p));
        return M.filterMetric(asMetric("filter", i), p, filterTest(p));
      },
    ),
    def(
      "window",
      ["metric", "log", "trace"],
      (k) => k,
      (i, p) => {
        if (i.kind === "log") return O.windowLog(i, p);
        if (i.kind === "trace") return O.windowTrace(i, p);
        return M.windowMetric(asMetric("window", i), p);
      },
    ),
    def("resample", METRIC, "metric", (i, p) => M.resample(asMetric("resample", i), p)),
    def("count_over_time", ["log"], "metric", (i, p, ctx) =>
      O.countOverTime("count_over_time", asLog("count_over_time", i), p.by ?? [], p.step, ctx),
    ),
    def("group_by_level", ["log"], "metric", (i, p, ctx) =>
      O.countOverTime("group_by_level", asLog("group_by_level", i), ["level"], p.step, ctx),
    ),
    def("bucketize", METRIC, "metric", (i, p) => M.bucketize(asMetric("bucketize", i), p)),
    def("self_time", ["profile"], "metric", (i) => O.frameTime(asProfile("self_time", i), true)),
    def("total_time", ["profile"], "metric", (i) => O.frameTime(asProfile("total_time", i), false)),
    def("diff", ["profile"], "profile-diff", (i, p, ctx) => O.diff(asProfile("diff", i), p, ctx)),
  ]) as Record<TransformOp, TransformDef>,
);

export const applyTransforms: ApplyTransformsFn = (input, ops, ctx) => {
  const steps: DatasetShape[] = [shapeOf(input)];
  let cur: PanelDataset = input as Dataset;
  const notices: string[] = [];
  const tctx = {
    ...ctx,
    notice: (text: string) => {
      if (!notices.includes(text)) notices.push(text);
    },
  };
  for (let i = 0; i < ops.length; i++) {
    const p = ops[i] as Transform;
    if (!Object.hasOwn(TRANSFORMS, p.op))
      throw new MiravizError("E_SCHEMA", `unknown transform "${String(p.op)}"`);
    const t = TRANSFORMS[p.op] as TransformDef;
    try {
      if (!t.accepts.includes(cur.kind)) throw kindError(p.op, cur.kind);
      cur = t.apply(cur, p, tctx);
    } catch (e) {
      if (e instanceof MiravizError && e.diagnostics[0]?.code === "E_TRANSFORM_KIND") {
        const d = e.diagnostics[0];
        return { ok: false, error: { ...d, pointer: `/${i}/op` }, steps };
      }
      throw e;
    }
    steps.push(shapeOf(cur));
  }
  return notices.length > 0
    ? { ok: true, output: cur, steps, notices }
    : { ok: true, output: cur, steps };
};
