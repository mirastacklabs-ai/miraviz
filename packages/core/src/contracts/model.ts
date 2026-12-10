// contracts §2: normalized data model.
import type { ConnectorType, QueryObject } from "./spec.js";

export type Kind = "metric" | "log" | "trace" | "profile";
/** Kind after transforms: `diff` (§3.6) produces 'profile-diff'. */
export type PanelKind = Kind | "profile-diff";

/** Label maps: keys are sorted (UTF-16 code-unit order) when created; values are strings. */
export type Labels = Record<string, string>;

// ---------- metric ----------
export type MetricType = "counter" | "gauge" | "histogram" | "summary" | "unknown";
/** value is null for NaN, ±Inf or a missing sample. */
export type MetricPoint = [tsMs: number, value: number | null];
export interface MetricSeries {
  labels: Labels;
  points: MetricPoint[];
}
export interface MetricMeta {
  type: MetricType;
  unit?: string;
  step?: number;
}
export interface MetricData {
  kind: "metric";
  series: MetricSeries[];
  meta: MetricMeta;
  truncation: Truncation;
}

// ---------- log ----------
export interface LogEntry {
  ts: number;
  level?: string;
  labels: Labels;
  message: string;
}
export interface LogData {
  kind: "log";
  entries: LogEntry[];
  truncation: Truncation;
}

// ---------- trace ----------
export type SpanStatus = "ok" | "error" | "unset";
export type AttrValue = string | number | boolean;
export interface Span {
  traceId: string;
  spanId: string;
  parentId?: string;
  name: string;
  service: string;
  startNs: bigint;
  endNs: bigint;
  status: SpanStatus;
  attrs: Record<string, AttrValue>;
}
export interface TraceData {
  kind: "trace";
  spans: Span[];
  truncation: Truncation;
}

// ---------- profile ----------
export type ProfileUnit = "cpu-ns" | "bytes" | "count";
export interface ProfileSample {
  stack: string[];
  value: number;
}
export interface ProfileData {
  kind: "profile";
  samples: ProfileSample[];
  unit: ProfileUnit;
  truncation: Truncation;
}

/** Output of the `diff` transform only (never from an adapter). */
export interface ProfileDiffSample {
  stack: string[];
  value: number;
  baseline: number;
}
export interface ProfileDiffData {
  kind: "profile-diff";
  unit: ProfileUnit;
  samples: ProfileDiffSample[];
  totals: { value: number; baseline: number };
  truncation: Truncation;
}

export type Dataset = MetricData | LogData | TraceData | ProfileData;
export type PanelDataset = Dataset | ProfileDiffData;

// ---------- limits and truncation ----------
export type LimitName =
  | "maxSeries"
  | "maxPointsPerSeries"
  | "maxLogLines"
  | "maxSpansPerTrace"
  | "maxTracesPerSearch"
  | "maxStackDepth" // fixed profile cap (100000 frames, D-115), not a FetchLimits field
  | "maxFrameNameLength" // fixed profile cap (1024 code points per frame name, D-115), not a FetchLimits field
  | "spansWithoutTimestamp"; // count of skipped Zipkin spans (D-189), not a cap and not a FetchLimits field
/** The limits that are configurable fields of FetchLimits. */
export type FetchLimitName = Exclude<
  LimitName,
  "maxStackDepth" | "maxFrameNameLength" | "spansWithoutTimestamp"
>;
export interface Truncation {
  truncated: boolean;
  hits: Array<{ limit: LimitName; max: number }>;
}
export interface FetchLimits {
  maxSeries: number;
  maxPointsPerSeries: number;
  maxLogLines: number;
  maxSpansPerTrace: number;
  maxTracesPerSearch: number;
  timeoutMs: number;
  maxResponseBytes: number;
  maxConcurrency: number;
}

// ---------- provenance ----------
export type FormatId =
  | "prometheus-matrix"
  | "vm-export"
  | "csv"
  | "otlp-metrics"
  | "loki-streams"
  | "es-search"
  | "ndjson-logs"
  | "otlp-logs"
  | "otlp-traces"
  | "jaeger"
  | "zipkin-v2"
  | "pprof"
  | "collapsed"
  | "speedscope"
  | "cpuprofile"
  | "miraviz-snapshot";

export interface FileProvenance {
  type: "file";
  file: string;
  format: FormatId;
}
export interface ResolvedRangeJson {
  from: string;
  to: string;
  fromMs: number;
  toMs: number;
  stepMs: number;
}
export interface SourceProvenance {
  type: "source";
  source: string;
  connector: ConnectorType;
  flavor?: string;
  query: QueryObject;
  range: ResolvedRangeJson | null;
  fetchedAt: string;
  format: FormatId;
}
export type Provenance = FileProvenance | SourceProvenance;

export interface LoadedData {
  dataset: Dataset;
  provenance: Provenance;
}
