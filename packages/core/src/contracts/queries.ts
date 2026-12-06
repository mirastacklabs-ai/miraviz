// contracts §3.5: hand-written query helpers (not generated; they survive the A4 spec.ts replacement).
import type {
  ConnectorType,
  ElasticsearchQuery,
  JaegerQuery,
  LokiQuery,
  PprofHttpQuery,
  PrometheusQuery,
  PyroscopeQuery,
  TempoQuery,
  VictoriaLogsQuery,
  ZipkinQuery,
} from "./spec.js";

export interface QueryByType {
  prometheus: PrometheusQuery;
  loki: LokiQuery;
  victorialogs: VictoriaLogsQuery;
  elasticsearch: ElasticsearchQuery;
  jaeger: JaegerQuery;
  tempo: TempoQuery;
  zipkin: ZipkinQuery;
  pyroscope: PyroscopeQuery;
  "pprof-http": PprofHttpQuery;
}
export type QueryOf<T extends ConnectorType> = QueryByType[T];

export interface QueryShapeIssue {
  /** Relative to the query object. */
  pointer: string;
  message: string;
}
