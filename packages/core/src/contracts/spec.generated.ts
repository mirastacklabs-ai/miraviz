// Generated from schema/v1.json by `pnpm schema:types`. Generated, do not edit.

/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "TimeExpr".
 */
export type TimeExpr = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Duration".
 */
export type Duration = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "DataEntry".
 */
export type DataEntry = FileEntry | SourceEntry;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "SourceName".
 */
export type SourceName = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Id".
 */
export type Id = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Intent".
 */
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
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Transform".
 */
export type Transform =
  | {
      op: "rate";
    }
  | {
      op: "increase";
    }
  | {
      op: "sum" | "avg" | "min" | "max";
      /**
       * @maxItems 16
       */
      by: LabelName[];
    }
  | {
      op: "histogram_quantile";
      q: number;
      /**
       * @maxItems 16
       */
      by?: LabelName[];
    }
  | {
      op: "percentile";
      q: number;
      /**
       * @maxItems 16
       */
      by?: LabelName[];
      step?: Duration;
    }
  | {
      op: "topk" | "bottomk";
      k: number;
      by: "max" | "avg" | "last";
    }
  | {
      op: "filter";
      label: LabelName;
      operator: "=" | "!=" | "=~" | "!~";
      value: string;
    }
  | {
      op: "window";
      start: IsoTime;
      end: IsoTime;
    }
  | {
      op: "resample";
      step: Duration;
    }
  | {
      op: "count_over_time";
      step?: Duration;
      /**
       * @maxItems 16
       */
      by?: LabelName[];
    }
  | {
      op: "group_by_level";
      step?: Duration;
    }
  | {
      op: "bucketize";
      buckets?: number;
      scale?: "linear" | "log";
    }
  | {
      op: "self_time" | "total_time";
    }
  | {
      op: "diff";
      baseline: Id;
    };
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "LabelName".
 */
export type LabelName = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "IsoTime".
 */
export type IsoTime = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Chart".
 */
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
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Unit".
 */
export type Unit = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "PlainText".
 */
export type PlainText = string;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/jaeger".
 */
export type JaegerQuery = JaegerTraceIdQuery | JaegerSearchQuery;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/tempo".
 */
export type TempoQuery = TempoTraceIdQuery | TempoSearchQuery;
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/zipkin".
 */
export type ZipkinQuery = ZipkinTraceIdQuery | ZipkinSearchQuery;
/**
 * TS generation only; never validate against it
 *
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "QueryObject".
 */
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

/**
 * miraviz spec v1 (docs/contracts.md section 3).
 */
export interface Spec {
  $schema?: string;
  version: "1";
  title: string;
  ask: string;
  time?: TimeRange;
  data: {
    [k: string]: DataEntry;
  };
  layout?: Layout;
  theme?: "light" | "dark";
  /**
   * @minItems 1
   * @maxItems 12
   */
  panels: Panel[];
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "TimeRange".
 */
export interface TimeRange {
  from: TimeExpr;
  to: TimeExpr;
  step?: Duration;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "FileEntry".
 */
export interface FileEntry {
  file: string;
  metricType?: "counter" | "gauge" | "histogram" | "summary" | "unknown";
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "SourceEntry".
 */
export interface SourceEntry {
  source: SourceName;
  query: {
    [k: string]: unknown;
  };
  metricType?: "counter" | "gauge" | "histogram" | "summary" | "unknown";
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Layout".
 */
export interface Layout {
  columns?: 1 | 2 | 3 | 4;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Panel".
 */
export interface Panel {
  id: Id;
  title: string;
  intent: Intent;
  data: Id | Id[];
  /**
   * @maxItems 8
   */
  transform?: Transform[];
  chart: Chart;
  encoding?: Encoding;
  rationale: string;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "Encoding".
 */
export interface Encoding {
  x?: AxisEncoding;
  y?: AxisEncoding;
  y2?: AxisEncoding;
  color?: LabelName;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "AxisEncoding".
 */
export interface AxisEncoding {
  unit?: Unit;
  scale?: "linear" | "log";
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/prometheus".
 */
export interface PrometheusQuery {
  expr: string;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/loki".
 */
export interface LokiQuery {
  expr: string;
  limit?: number;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/victorialogs".
 */
export interface VictoriaLogsQuery {
  expr: string;
  limit?: number;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/elasticsearch".
 */
export interface ElasticsearchQuery {
  index: string;
  query: {
    [k: string]: unknown;
  };
  timeField: string;
  fields: ElasticsearchFields;
}
export interface ElasticsearchFields {
  message: string;
  level?: string;
  /**
   * @maxItems 20
   */
  labels?: string[];
}
export interface JaegerTraceIdQuery {
  traceId: string;
}
export interface JaegerSearchQuery {
  service: string;
  operation?: string;
  tags?: {
    [k: string]: string;
  };
  minDuration?: Duration;
  limit: number;
}
export interface TempoTraceIdQuery {
  traceId: string;
}
export interface TempoSearchQuery {
  traceql: string;
  limit: number;
}
export interface ZipkinTraceIdQuery {
  traceId: string;
}
export interface ZipkinSearchQuery {
  serviceName: string;
  spanName?: string;
  limit: number;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/pyroscope".
 */
export interface PyroscopeQuery {
  query: string;
}
/**
 * This interface was referenced by `Spec`'s JSON-Schema
 * via the `definition` "query/pprof-http".
 */
export interface PprofHttpQuery {
  profile: "cpu" | "heap" | "allocs" | "goroutine" | "mutex" | "block";
  seconds?: number;
}
