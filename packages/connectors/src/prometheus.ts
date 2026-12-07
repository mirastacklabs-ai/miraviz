// contracts §5.2.3 / §5.2.1: the `prometheus` connector (Prometheus, VictoriaMetrics, Thanos, Mimir, Cortex).
// POST /api/v1/query_range, form body: query, start, end (s, <= 3 decimals), step (s). Parsed as `prometheus-matrix`.
// `flavor` changes no behaviour: tenant headers (X-Scope-OrgID) come from the source's static `headers`, and any path
// prefix (e.g. /prometheus for Mimir) from `url`.
import { parseStream } from "@miraviz/adapters";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { isFetchError, type FetchError } from "@miraviz/core";
import {
  ERROR_SNIFF_BYTES,
  formatSeconds,
  isObj,
  once,
  probeRequest,
  requireRange,
} from "./shared.js";
import { backendError, backendMessage, fetchError, wrapAdapterError } from "./errors.js";

export { formatSeconds };

/** The backend's hard resolution cap (§5.2.1). */
const MAX_RANGE_POINTS = 11000;

/** A 200 body of `{"status":"error","error":...}` is a backend error (§5.2.2), not an unparsable response. */
function errorBodyOf(source: ResolvedSource, body: Uint8Array): FetchError | undefined {
  if (body.byteLength > ERROR_SNIFF_BYTES) return undefined;
  try {
    const j = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    if (j["status"] === "error") {
      const msg = backendMessage(body);
      return backendError(source, msg === "" ? "backend returned status error" : msg);
    }
  } catch {
    /* not JSON */
  }
  return undefined;
}

/** Probe body check: bounded JSON with `status:"success"`. */
function isPrometheusSuccess(body: Uint8Array): boolean {
  if (body.byteLength > ERROR_SNIFF_BYTES) return false;
  try {
    const j = JSON.parse(new TextDecoder().decode(body)) as unknown;
    return (
      typeof j === "object" && j !== null && (j as Record<string, unknown>)["status"] === "success"
    );
  } catch {
    return false;
  }
}

export const prometheusConnector: Connector = {
  type: "prometheus",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const expr = isObj(query) ? query["expr"] : undefined;
    if (typeof expr !== "string" || expr === "") {
      throw fetchError(
        source,
        "F_QUERY",
        `${source.name}: prometheus query needs a non-empty expr`,
      );
    }
    const range = requireRange(source, "prometheus", req.range);
    if ((range.toMs - range.fromMs) / range.stepMs + 1 > MAX_RANGE_POINTS) {
      throw fetchError(
        source,
        "F_LIMIT",
        `${source.name}: range has more than ${MAX_RANGE_POINTS} points per series; use a larger step or a shorter range`,
      );
    }
    const body = new URLSearchParams([
      ["query", expr],
      ["start", formatSeconds(range.fromMs)],
      ["end", formatSeconds(range.toMs)],
      ["step", formatSeconds(range.stepMs)],
    ]).toString();
    const res = await http.request(
      {
        method: "POST",
        path: ["api", "v1", "query_range"],
        body,
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
      },
      signal,
    );
    try {
      const parsed = await parseStream("prometheus-matrix", once(res.body), {
        limits,
        maxBytes: limits.maxResponseBytes,
        ...(req.metricTypeOverride !== undefined
          ? { metricTypeOverride: req.metricTypeOverride }
          : {}),
      });
      return {
        dataset: parsed.dataset,
        format: parsed.format,
        truncation: parsed.dataset.truncation,
      };
    } catch (e) {
      if (isFetchError(e)) throw e;
      throw errorBodyOf(source, res.body) ?? wrapAdapterError(source, e);
    }
  },

  async probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    const started = performance.now();
    const latency = (): number => Math.round(performance.now() - started);
    try {
      // A-Q05: a status document is small; a 2xx body over PROBE_MAX_BYTES is not read further ("not this API").
      const res = await probeRequest(
        http,
        { method: "GET", path: ["api", "v1", "status", "buildinfo"] },
        signal,
      );
      if (res === null || !isPrometheusSuccess(res.body)) {
        return {
          name: source.name,
          type: source.type,
          ok: false,
          latencyMs: latency(),
          error: { code: "F_QUERY", message: `${source.name}: not a Prometheus-compatible API` },
        };
      }
      return { name: source.name, type: source.type, ok: true, latencyMs: latency() };
    } catch (e) {
      const fe = isFetchError(e) ? e : wrapAdapterError(source, e);
      return {
        name: source.name,
        type: source.type,
        ok: false,
        latencyMs: latency(),
        error: { code: fe.code, message: fe.message },
      };
    }
  },
};
