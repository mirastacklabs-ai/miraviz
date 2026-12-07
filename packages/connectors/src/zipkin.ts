// contracts §5.2.3: the `zipkin` connector.
// Trace by id: GET /api/v2/trace/<id> (Span[]). Search: GET /api/v2/traces (serviceName, spanName, limit, endTs and
// lookback in ms; Span[][]). Both parsed as `zipkin-v2`. The search asks for limit + 1 traces so that getting the extra
// one flags `maxTracesPerSearch` exactly (the adapter drops it). Probe: GET /api/v2/services (a JSON array).
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { fetchError } from "./errors.js";
import {
  isObj,
  limitPlusOne,
  parseJsonBody,
  parseTraceBody,
  requireField,
  requireRange,
  runProbe,
  searchLimit,
  searchOf,
  traceByIdResult,
  traceIdOf,
} from "./shared.js";

export const zipkinConnector: Connector = {
  type: "zipkin",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const traceId = traceIdOf(source, "zipkin", query);
    if (traceId !== undefined) {
      const res = await http.request(
        {
          method: "GET",
          path: ["api", "v2", "trace", traceId],
          headers: { accept: "application/json" },
        },
        signal,
      );
      return traceByIdResult(source, "zipkin-v2", traceId, res.body, limits);
    }
    const serviceName = requireField(source, "zipkin", query, "serviceName");
    const spanName = isObj(query) ? query["spanName"] : undefined;
    // Fail loud: Zipkin's `annotationQuery` and `minDuration` are not mapped, so a spec asking for them cannot be honoured.
    const q = (isObj(query) ? query : {}) as { tags?: unknown; minDuration?: unknown };
    const hasTags = isObj(q.tags) ? Object.keys(q.tags).length > 0 : q.tags !== undefined;
    if (hasTags || (q.minDuration !== undefined && q.minDuration !== "")) {
      throw fetchError(
        source,
        "F_QUERY",
        `${source.name}: zipkin searches do not support tags or minDuration`,
      );
    }
    const range = requireRange(source, "zipkin", req.range);
    const limit = searchLimit(limits, query);
    const params: Record<string, string> = {
      serviceName,
      limit: limitPlusOne(limit),
      endTs: String(Math.round(range.toMs)),
      lookback: String(Math.round(range.toMs - range.fromMs)),
    };
    if (typeof spanName === "string" && spanName !== "") params["spanName"] = spanName;
    const res = await http.request(
      {
        method: "GET",
        path: ["api", "v2", "traces"],
        params,
        headers: { accept: "application/json" },
      },
      signal,
    );
    return searchOf(await parseTraceBody(source, "zipkin-v2", res.body, limits), limits, limit);
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return runProbe(
      source,
      http,
      signal,
      { method: "GET", path: ["api", "v2", "services"] },
      (body) => {
        try {
          return Array.isArray(parseJsonBody(body));
        } catch {
          return false;
        }
      },
      "not a Zipkin API",
    );
  },
};
