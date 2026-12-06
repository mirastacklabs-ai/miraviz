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
import { backendError, backendMessage, fetchError, wrapAdapterError } from "./errors.js";

/** The backend's hard resolution cap (§5.2.1). */
const MAX_RANGE_POINTS = 11000;
/** Largest body inspected for a `status:"error"` document after a parse failure. */
const ERROR_SNIFF_BYTES = 65536;

/** Epoch ms -> seconds string with up to 3 decimals, by integer arithmetic (no float rounding), zeros trimmed. */
export function formatSeconds(ms: number): string {
  const whole = Math.floor(ms / 1000);
  const frac = String(Math.round(ms - whole * 1000))
    .padStart(3, "0")
    .replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole}.${frac}`;
}

async function* once(body: Uint8Array): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  yield body;
}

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

export const prometheusConnector: Connector = {
  type: "prometheus",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, range, limits, http, signal } = req;
    if (range === null) {
      throw fetchError(source, "F_QUERY", `${source.name}: prometheus queries need a time range`);
    }
    if (!(range.stepMs > 0) || !(range.toMs > range.fromMs)) {
      throw fetchError(source, "F_QUERY", `${source.name}: invalid time range or step`);
    }
    if ((range.toMs - range.fromMs) / range.stepMs + 1 > MAX_RANGE_POINTS) {
      throw fetchError(
        source,
        "F_LIMIT",
        `${source.name}: range has more than ${MAX_RANGE_POINTS} points per series; use a larger step or a shorter range`,
      );
    }
    const expr = (query as { expr: string }).expr;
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
      await http.request({ method: "GET", path: ["api", "v1", "status", "buildinfo"] }, signal);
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
