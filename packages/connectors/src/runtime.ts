// contracts §5.2: createConnectorRuntime (deps.connectors for the pipeline).
import {
  isFetchError,
  isMiravizError,
  type FetchError,
  sanitizeText,
  type Connector,
  type ConnectorRequest,
  type ConnectorResult,
  type ConnectorRuntime,
  type ConnectorType,
  type FetchLimits,
  type HttpClient,
  type MetricType,
  type ProbeResult,
  type QueryObject,
  type ResolvedRange,
  type ResolvedSource,
  type SourcesConfig,
} from "@miraviz/core";
import { fetchError, preSourceError, rescrub, wrapAdapterError } from "./errors.js";
import { createSharedHttp, type SharedHttp } from "./http.js";
import { CONNECTORS } from "./registry.js";
import { isObj } from "./shared.js";
import { resolveSource } from "./source.js";

export interface RuntimeOptions {
  config: SourcesConfig;
  env: Record<string, string>;
  /** Test seam: a prepared client pool (e.g. over the fixture fake fetch). Default: Node's fetch. */
  http?: SharedHttp;
  /** Test seam: replaces the CONNECTORS registry. */
  connectors?: Partial<Record<ConnectorType, Connector>>;
}

/** §3.5: `query.limit` applies as min() to the source limit it governs. */
export function effectiveLimits(source: ResolvedSource, query: QueryObject): FetchLimits {
  const limits: FetchLimits = { ...source.limits };
  const lim = isObj(query) ? query["limit"] : undefined;
  if (typeof lim === "number" && Number.isFinite(lim)) {
    switch (source.type) {
      case "loki":
      case "victorialogs":
        limits.maxLogLines = Math.min(limits.maxLogLines, lim);
        break;
      case "jaeger":
      case "tempo":
      case "zipkin":
        limits.maxTracesPerSearch = Math.min(limits.maxTracesPerSearch, lim);
        break;
      default:
        break;
    }
  }
  return limits;
}

export function createConnectorRuntime(opts: RuntimeOptions): ConnectorRuntime {
  const { config } = opts;
  // The env record stays in this closure; the runtime object exposes only `sources` and methods.
  const env = opts.env;
  const shared = opts.http ?? createSharedHttp();
  const registry: Partial<Record<ConnectorType, Connector>> = opts.connectors ?? CONNECTORS;
  const resolved = new Map<string, { source: ResolvedSource; http: HttpClient }>();

  /** Lazy: only the sources actually used are resolved (§4), so a missing env var elsewhere never fails. */
  function lookup(name: string): {
    source: ResolvedSource;
    http: HttpClient;
    connector: Connector;
  } {
    let hit = resolved.get(name);
    if (hit === undefined) {
      const def = Object.hasOwn(config.sources, name) ? config.sources[name] : undefined;
      if (def === undefined) throw preSourceError("F_QUERY", `unknown source "${name}"`);
      const source = resolveSource(name, def, env);
      hit = { source, http: shared.client(source) };
      resolved.set(name, hit);
    }
    const connector = registry[hit.source.type];
    if (connector === undefined) {
      throw preSourceError("F_QUERY", `${name}: no connector for type ${hit.source.type}`);
    }
    return { ...hit, connector };
  }

  return {
    sources: config,

    async fetch(
      sourceName: string,
      query: QueryObject,
      range: ResolvedRange | null,
      o: { metricTypeOverride?: MetricType; signal: AbortSignal },
    ): Promise<ConnectorResult> {
      const { source, http, connector } = lookup(sourceName);
      const req: ConnectorRequest = {
        source,
        query,
        range,
        limits: effectiveLimits(source, query),
        http,
        signal: o.signal,
      };
      if (o.metricTypeOverride !== undefined) req.metricTypeOverride = o.metricTypeOverride;
      try {
        return await connector.fetch(req);
      } catch (e) {
        // Connector.fetch throws only FetchError; anything else is an adapter failure on a response body.
        throw isFetchError(e) ? rescrub(source, e) : wrapAdapterError(source, e);
      }
    },

    async probe(sourceName: string, signal: AbortSignal): Promise<ProbeResult> {
      let type: ConnectorType | undefined;
      const started = performance.now();
      const failed = (code: FetchError["code"], message: string): ProbeResult => ({
        name: sourceName,
        type: type ?? "prometheus",
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        error: { code, message },
      });
      try {
        const def = Object.hasOwn(config.sources, sourceName)
          ? config.sources[sourceName]
          : undefined;
        type = def?.type;
        const { source, http, connector } = lookup(sourceName);
        try {
          const r = await connector.probe(source, http, signal);
          if (r.error === undefined) return r;
          // A connector may echo a secret in a failed probe's message: same scrub as every other error path.
          return {
            ...r,
            error: {
              code: r.error.code,
              message: fetchError(source, r.error.code, r.error.message).message,
            },
          };
        } catch (e) {
          const fe = isFetchError(e) ? rescrub(source, e) : wrapAdapterError(source, e);
          return failed(fe.code, fe.message);
        }
      } catch (e) {
        if (isFetchError(e)) return failed(e.code, e.message);
        // A config rule broken while resolving the source (U1/A2-Q05: E_SOURCES_CONFIG) is not a probe outcome: it is
        // thrown, so `sources test` reports the config error and its exit code (contracts §5.2 amended, D-144).
        if (isMiravizError(e)) throw e;
        return failed(
          "F_QUERY",
          sanitizeText(e instanceof Error ? e.message : "probe failed", 300),
        );
      }
    },
  };
}
