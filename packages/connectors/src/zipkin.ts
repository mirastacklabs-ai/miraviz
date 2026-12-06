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
import {
  limitPlusOne,
  parseJsonBody,
  parseTraceBody,
  requireField,
  requireRange,
  runProbe,
  searchLimit,
  searchResult,
  traceIdOf,
  traceResult,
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
      return traceResult(
        source,
        traceId,
        await parseTraceBody(source, "zipkin-v2", res.body, limits),
      );
    }
    const serviceName = requireField(source, "zipkin", query, "serviceName");
    const spanName = (query as { spanName?: unknown }).spanName;
    const range = requireRange(source, "zipkin", req.range);
    const params: Record<string, string> = {
      serviceName,
      limit: limitPlusOne(searchLimit(limits, query)),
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
    const parsed = await parseTraceBody(source, "zipkin-v2", res.body, limits);
    return searchResult(parsed.dataset, parsed.format);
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
