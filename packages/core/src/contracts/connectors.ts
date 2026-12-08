// contracts §5.2: connectors.
import type { Dataset, FetchLimits, FormatId, MetricType, Truncation } from "./model.js";
import type { ConnectorType, QueryObject } from "./spec.js";
import type { SourcesConfig } from "./sources.js";

/** Holds secrets (a #private field in the implementation); toJSON() and util.inspect return { name, type }. */
export interface ResolvedSource {
  readonly name: string;
  readonly type: ConnectorType;
  readonly flavor?: string;
  readonly url: URL;
  readonly limits: Readonly<FetchLimits>;
  toJSON(): { name: string; type: ConnectorType };
}
export interface ResolvedRange {
  fromMs: number;
  toMs: number;
  stepMs: number;
}

export interface HttpRequest {
  method: "GET" | "POST";
  path: string[];
  params?: Record<string, string>;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Per-request ceiling on the decoded body (F_LIMIT past it); the effective cap is min(this, source maxResponseBytes). */
  maxBytes?: number;
  /** Added to the source's `timeoutMs` for this request only (pprof-http cpu capture: timeout = timeoutMs + seconds x 1000). */
  extraTimeoutMs?: number;
  /** Appends a final "/" to the URL path (the Go pprof index lives at /debug/pprof/, which redirects without it). */
  trailingSlash?: boolean;
}
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}
export interface HttpClient {
  request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse>;
}

export interface ConnectorRequest<Q extends QueryObject = QueryObject> {
  source: ResolvedSource;
  query: Q;
  range: ResolvedRange | null;
  limits: FetchLimits;
  metricTypeOverride?: MetricType;
  http: HttpClient;
  signal: AbortSignal;
}
export interface ConnectorResult {
  dataset: Dataset;
  format: FormatId;
  truncation: Truncation;
}
export type FetchErrorCode = "F_AUTH" | "F_TIMEOUT" | "F_QUERY" | "F_UNREACHABLE" | "F_LIMIT";
export interface ProbeResult {
  name: string;
  type: ConnectorType;
  ok: boolean;
  latencyMs: number;
  error?: { code: FetchErrorCode; message: string };
}

export interface Connector<Q extends QueryObject = QueryObject> {
  readonly type: ConnectorType;
  readonly timeless: boolean;
  fetch(req: ConnectorRequest<Q>): Promise<ConnectorResult>;
  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult>;
}

/** deps.connectors for the pipeline (§5.10). */
export interface ConnectorRuntime {
  readonly sources: SourcesConfig;
  fetch(
    sourceName: string,
    query: QueryObject,
    range: ResolvedRange | null,
    opts: { metricTypeOverride?: MetricType; signal: AbortSignal },
  ): Promise<ConnectorResult>;
  probe(sourceName: string, signal: AbortSignal): Promise<ProbeResult>;
}

/** `miraviz sources discover` (D-168, contracts §5.2.4): what to list. */
export type DiscoverKind =
  "metrics" | "labels" | "label-values" | "logs" | "services" | "operations" | "profile-types";
export interface DiscoverRequest {
  kind: DiscoverKind;
  /** label-values only: the label / field / attribute whose values are listed. */
  label?: string;
  /** operations only: the service whose operations are listed. */
  service?: string;
  /** A backend-side filter: series selector, LogsQL filter, index pattern, TraceQL, Pyroscope selector (§5.2.4). */
  match?: string;
  /** Epoch ms; ignored by endpoints that take no time range. */
  range: { fromMs: number; toMs: number };
  /** 1..DISCOVER_MAX_LIMIT. */
  limit: number;
}
/** Names only (never values of data points, log lines or spans): sanitized, scrubbed, cut, deduplicated, sorted. */
export interface DiscoverResult {
  names: string[];
  /** More names existed than `limit` (or the backend said its own list was cut). */
  truncated: boolean;
}
