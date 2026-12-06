import type { MetricData, MetricType, ParseOptions } from "@miraviz/core";
import { buildMeta } from "../infer.js";
import type { MetricCollector } from "./collector.js";

/** Collector → `MetricData`: canonical series order, truncation, type/unit/step meta. */
export function finishMetric(
  collector: MetricCollector,
  opts: ParseOptions,
  hints: { otlpType?: MetricType; otlpUnit?: string } = {},
): MetricData {
  const { series, truncation } = collector.finish();
  const h: { override?: MetricType; otlpType?: MetricType; otlpUnit?: string } = { ...hints };
  if (opts.metricTypeOverride !== undefined) h.override = opts.metricTypeOverride;
  return { kind: "metric", series, meta: buildMeta(series, h), truncation };
}
