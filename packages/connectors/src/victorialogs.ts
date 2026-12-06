// contracts §5.2.3 / §5.2.1: the `victorialogs` connector.
// An expr matching /\|\s*stats\b/ -> GET /select/logsql/stats_query_range (query, start, end, step) parsed as
// `prometheus-matrix`; anything else -> GET /select/logsql/query (query, start, end, limit) parsed as `ndjson-logs`.
// start/end are RFC 3339 (UTC, millisecond precision).
import { parseStream } from "@miraviz/adapters";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { wrapAdapterError } from "./errors.js";
import { once, requireExpr, requireRange, runProbe } from "./shared.js";

// Known limitation (D-58): detection is a plain regex on the expression text, so a quoted `| stats` inside a string
// literal (e.g. `"a | stats b"`) is misrouted to the stats endpoint. The expression is never rewritten or parsed.
// Range: VictoriaLogs treats `start` and `end` as inclusive. With `limit`, which lines come back when the result is
// larger than the limit is backend-defined (flagged truncated; LG5 checks newest-first against a real backend).
const STATS = /\|\s*stats\b/;

/** `<n>s` for whole seconds, else `<n>ms` (a LogsQL duration). */
function stepParam(stepMs: number): string {
  const ms = Math.round(stepMs);
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

export const victorialogsConnector: Connector = {
  type: "victorialogs",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, limits, http, signal } = req;
    const expr = requireExpr(source, "victorialogs", req.query);
    const range = requireRange(source, "victorialogs", req.range);
    const start = new Date(range.fromMs).toISOString();
    const end = new Date(range.toMs).toISOString();
    const stats = STATS.test(expr);
    // One extra line is requested so that a result larger than the limit is detected and flagged (never silent).
    const res = await http.request(
      stats
        ? {
            method: "GET",
            path: ["select", "logsql", "stats_query_range"],
            params: { query: expr, start, end, step: stepParam(range.stepMs) },
            headers: { accept: "application/json" },
          }
        : {
            method: "GET",
            path: ["select", "logsql", "query"],
            params: { query: expr, start, end, limit: String(limits.maxLogLines + 1) },
            headers: { accept: "application/x-ndjson" },
          },
      signal,
    );
    try {
      const parsed = await parseStream(
        stats ? "prometheus-matrix" : "ndjson-logs",
        once(res.body),
        {
          limits,
          maxBytes: limits.maxResponseBytes,
          ...(stats && req.metricTypeOverride !== undefined
            ? { metricTypeOverride: req.metricTypeOverride }
            : {}),
        },
      );
      return {
        dataset: parsed.dataset,
        format: parsed.format,
        truncation: parsed.dataset.truncation,
      };
    } catch (e) {
      throw wrapAdapterError(source, e);
    }
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return runProbe(
      source,
      http,
      signal,
      { method: "GET", path: ["health"] },
      (body) => new TextDecoder().decode(body).trim().toUpperCase() === "OK",
      "not a VictoriaLogs API",
    );
  },
};
