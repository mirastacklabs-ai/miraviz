// contracts §3: spec v1 and query object shapes.
// The §3 types are generated from schema/v1.json (`pnpm schema:types`). Only ConnectorType is hand-written.
export * from "./spec.generated.js";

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
