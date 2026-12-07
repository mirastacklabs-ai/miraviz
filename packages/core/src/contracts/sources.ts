// contracts §4: sources config.
import type { FetchLimits } from "./model.js";

export interface SourcesConfig {
  $schema?: string;
  sources: Record<string, SourceDef>;
}

export type SourceDef =
  | PrometheusSource
  | ElasticsearchSource
  | (SourceCommon & {
      type: "loki" | "victorialogs" | "jaeger" | "tempo" | "zipkin" | "pyroscope" | "pprof-http";
    });

export interface SourceCommon {
  url: string;
  auth?: Auth;
  /** Static, non-secret headers (e.g. X-Scope-OrgID). */
  headers?: Record<string, string>;
  /** Secret headers: header name -> env-var name (U3). Same name rules and denylist as `headers`; a name may not be in both. */
  headersEnv?: Record<string, string>;
  limits?: Partial<FetchLimits>;
}
export interface PrometheusSource extends SourceCommon {
  type: "prometheus";
  flavor?: "prometheus" | "victoriametrics" | "thanos" | "mimir" | "cortex";
}
export interface ElasticsearchSource extends SourceCommon {
  type: "elasticsearch";
  flavor?: "elasticsearch" | "opensearch";
}

/** D-05: the v1 auth set only. */
export type Auth =
  | { type: "none" }
  | { type: "basic"; userEnv: string; passwordEnv: string }
  | { type: "bearer"; tokenEnv: string }
  | { type: "apikey"; keyEnv: string };
