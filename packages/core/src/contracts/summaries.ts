// contracts §5.4: profile summaries.
import type { NormalizedLevel } from "@miraviz/themes";
import type { FormatId, MetricType, ProfileUnit } from "./model.js";
import type { ConnectorType } from "./spec.js";

export type SummarySource =
  | { file: string; format: FormatId }
  | {
      file: string;
      format: "miraviz-snapshot";
      source: string;
      connector: ConnectorType;
      query: string;
      time: { from: string; to: string } | null;
    };

export interface LabelSummary {
  name: string;
  cardinality: number;
  sample?: string[];
  role?: "bucket" | "quantile";
  highCardinality?: true;
}
interface SummaryBase {
  source: SummarySource;
  truncated: boolean;
  hints: string[];
}

export interface MetricSummary extends SummaryBase {
  kind: "metric";
  metric: {
    name?: string;
    inferredType: MetricType;
    unit?: string;
    seriesCount: number;
    labels: LabelSummary[];
    labelsOmitted?: number;
    time: { start: string; end: string; stepSec?: number; points: number; gapsPct: number };
    value: { min: number | null; max: number | null; spanOrders: number };
  };
}
export interface LogSummary extends SummaryBase {
  kind: "log";
  log: {
    count: number;
    levels: Array<{ level: NormalizedLevel; count: number }>;
    labels: LabelSummary[];
    labelsOmitted?: number;
    time: { start: string; end: string };
    templates: Array<{ template: string; count: number }>;
  };
}
export interface TraceSummary extends SummaryBase {
  kind: "trace";
  trace: {
    traceCount: number;
    spanCount: number;
    services: Array<{ name: string; spans: number }>;
    servicesOmitted?: number;
    maxDepth: number;
    durationMs: { min: number; max: number };
    time: { start: string; end: string };
  };
}
export interface ProfileKindSummary extends SummaryBase {
  kind: "profile";
  profile: {
    sampleCount: number;
    unit: ProfileUnit;
    total: number;
    maxDepth: number;
    topSelf: Array<{ frame: string; self: number; selfPct: number }>;
  };
}
export type ShapeSummary = MetricSummary | LogSummary | TraceSummary | ProfileKindSummary;
