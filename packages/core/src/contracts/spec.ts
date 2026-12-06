// contracts §3: spec v1 and query object shapes.
// Hand-written until task A4 replaces this file's body with types generated from schema/v1.json.
// Keep every §3 type in this one file.
import type { MetricType } from "./model.js";

// ---------- §3.2 top level ----------
export interface Spec {
  $schema?: string;
  version: "1";
  title: string;
  ask: string;
  time?: TimeRange;
  data: Record<string, DataEntry>;
  layout?: Layout;
  theme?: "light" | "dark";
  panels: Panel[];
}

// ---------- §3.3 time ----------
export interface TimeRange {
  from: string; // TimeExpr
  to: string; // TimeExpr
  step?: string; // Duration
}

// ---------- §3.4 data entries ----------
export type DataEntry = FileEntry | SourceEntry;
export interface FileEntry {
  file: string;
  metricType?: MetricType;
}
export interface SourceEntry {
  source: string;
  query: Record<string, unknown>;
  metricType?: MetricType;
}

// ---------- §3.5 query object shapes ----------
export type ConnectorType =
  | "prometheus"
  | "loki"
  | "victorialogs"
  | "elasticsearch"
  | "jaeger"
  | "tempo"
  | "zipkin"
  | "pyroscope"
  | "pprof-http";

export interface PrometheusQuery {
  expr: string;
}
export interface LokiQuery {
  expr: string;
  limit?: number;
}
export interface VictoriaLogsQuery {
  expr: string;
  limit?: number;
}
export interface ElasticsearchQuery {
  index: string;
  query: Record<string, unknown>;
  timeField: string;
  fields: {
    message: string;
    level?: string;
    labels?: string[];
  };
}
export interface JaegerTraceIdQuery {
  traceId: string;
}
export interface JaegerSearchQuery {
  service: string;
  operation?: string;
  tags?: Record<string, string>;
  minDuration?: string;
  limit: number;
}
export type JaegerQuery = JaegerTraceIdQuery | JaegerSearchQuery;
export interface TempoTraceIdQuery {
  traceId: string;
}
export interface TempoSearchQuery {
  traceql: string;
  limit: number;
}
export type TempoQuery = TempoTraceIdQuery | TempoSearchQuery;
export interface ZipkinTraceIdQuery {
  traceId: string;
}
export interface ZipkinSearchQuery {
  serviceName: string;
  spanName?: string;
  limit: number;
}
export type ZipkinQuery = ZipkinTraceIdQuery | ZipkinSearchQuery;
export interface PyroscopeQuery {
  query: string;
}
export interface PprofHttpQuery {
  profile: "cpu" | "heap" | "allocs" | "goroutine" | "mutex" | "block";
  seconds?: number;
}
export type QueryObject =
  | PrometheusQuery
  | LokiQuery
  | VictoriaLogsQuery
  | ElasticsearchQuery
  | JaegerQuery
  | TempoQuery
  | ZipkinQuery
  | PyroscopeQuery
  | PprofHttpQuery;

// ---------- §3.6 panels ----------
export type Intent =
  | "trend"
  | "distribution"
  | "ranking"
  | "comparison"
  | "composition"
  | "correlation"
  | "single-value"
  | "log-volume"
  | "log-table"
  | "trace-waterfall"
  | "trace-list"
  | "flame"
  | "flame-diff";

export type Chart =
  | "line"
  | "area"
  | "area-stacked"
  | "bar"
  | "bar-horizontal"
  | "bar-grouped"
  | "bar-stacked"
  | "line-dual-axis"
  | "scatter"
  | "histogram"
  | "heatmap"
  | "boxplot"
  | "stat"
  | "gauge"
  | "table"
  | "waterfall"
  | "flamegraph";

export interface Panel {
  id: string;
  title: string;
  intent: Intent;
  data: string | string[];
  transform?: Transform[];
  chart: Chart;
  encoding?: Encoding;
  rationale: string;
}

export interface AxisEncoding {
  unit?: string;
  scale?: "linear" | "log";
}
export interface Encoding {
  x?: AxisEncoding;
  y?: AxisEncoding;
  y2?: AxisEncoding;
  color?: string;
}

// ---------- §3.7 transforms ----------
export type Transform =
  | { op: "rate" }
  | { op: "increase" }
  | { op: "sum" | "avg" | "min" | "max"; by: string[] }
  | { op: "histogram_quantile"; q: number; by?: string[] }
  | { op: "percentile"; q: number; by?: string[]; step?: string }
  | { op: "topk" | "bottomk"; k: number; by: "max" | "avg" | "last" }
  | { op: "filter"; label: string; operator: "=" | "!=" | "=~" | "!~"; value: string }
  | { op: "window"; start: string; end: string }
  | { op: "resample"; step: string }
  | { op: "count_over_time"; step?: string; by?: string[] }
  | { op: "group_by_level"; step?: string }
  | { op: "bucketize"; buckets?: number; scale?: "linear" | "log" }
  | { op: "self_time" }
  | { op: "total_time" }
  | { op: "diff"; baseline: string };

// ---------- §3.8 layout ----------
export interface Layout {
  columns?: 1 | 2 | 3 | 4;
}
