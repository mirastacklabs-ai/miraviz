// contracts §5.2.1 / §5.2.3: the `tempo` connector.
// Trace by id: GET /api/traces/<id> (Accept: application/json), parsed as `otlp-traces` (Tempo `batches`).
// Search: GET /api/search (q = TraceQL, limit, start/end in integer seconds) returns trace ids; each is fetched by id
// (in batches of at most maxConcurrency) and the traces are concatenated, so results always carry full spans. The search
// asks for limit + 1 ids so the extra id flags `maxTracesPerSearch` exactly. The sum of fetched trace bodies is capped
// by maxResponseBytes (D-56): reaching it stops fetching and flags `maxTracesPerSearch`. Probe: GET /api/echo ("echo").
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  LimitName,
  ProbeResult,
  ResolvedSource,
  TraceData,
} from "@miraviz/core";
import { fetchError, wrapAdapterError } from "./errors.js";
import {
  TRACE_ID_RE,
  isObj,
  limitPlusOne,
  mergeTraceData,
  parseJsonBody,
  parseTraceBody,
  rangeSeconds,
  requireField,
  requireRange,
  runProbe,
  searchLimit,
  searchResult,
  traceIdOf,
  traceResult,
} from "./shared.js";

function traceBy(req: ConnectorRequest, traceId: string) {
  return req.http.request(
    {
      method: "GET",
      path: ["api", "traces", traceId],
      headers: { accept: "application/json" },
    },
    req.signal,
  );
}

/** Trace ids of a search response `{"traces":[{"traceID":…}]}`, in order, without repeats. */
function searchIds(source: ResolvedSource, body: Uint8Array): string[] {
  let doc: unknown;
  try {
    doc = parseJsonBody(body);
  } catch (e) {
    throw wrapAdapterError(source, e);
  }
  const traces = isObj(doc) ? doc["traces"] : undefined;
  if (traces === undefined || traces === null) return [];
  if (!Array.isArray(traces)) {
    throw fetchError(
      source,
      "F_QUERY",
      `unexpected response from ${source.name}: traces is not an array`,
    );
  }
  const ids: string[] = [];
  for (const t of traces) {
    const id = isObj(t) ? t["traceID"] : undefined;
    if (typeof id !== "string" || !TRACE_ID_RE.test(id)) {
      throw fetchError(
        source,
        "F_QUERY",
        `unexpected response from ${source.name}: a search hit has no valid traceID`,
      );
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export const tempoConnector: Connector = {
  type: "tempo",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const traceId = traceIdOf(source, "tempo", query);
    if (traceId !== undefined) {
      const res = await traceBy(req, traceId);
      return traceResult(
        source,
        traceId,
        await parseTraceBody(source, "otlp-traces", res.body, limits),
      );
    }
    const traceql = requireField(source, "tempo", query, "traceql");
    const range = requireRange(source, "tempo", req.range);
    const limit = searchLimit(limits, query);
    const { start, end } = rangeSeconds(range);
    const search = await http.request(
      {
        method: "GET",
        path: ["api", "search"],
        params: { q: traceql, limit: limitPlusOne(limit), start, end },
        headers: { accept: "application/json" },
      },
      signal,
    );
    const all = searchIds(source, search.body);
    const extra: LimitName[] = [];
    const ids = all.slice(0, limit);
    if (all.length > limit) extra.push("maxTracesPerSearch");

    const parts: TraceData[] = [];
    let total = 0;
    let capped = false;
    let format: ConnectorResult["format"] = "otlp-traces";
    const batch = Math.max(1, Math.floor(limits.maxConcurrency));
    for (let i = 0; i < ids.length && !capped; i += batch) {
      const bodies = await Promise.all(ids.slice(i, i + batch).map((id) => traceBy(req, id)));
      for (const res of bodies) {
        // D-56: maxResponseBytes caps the sum of trace bodies; the remaining traces are dropped and flagged.
        if (total + res.body.byteLength > limits.maxResponseBytes) {
          capped = true;
          break;
        }
        total += res.body.byteLength;
        const parsed = await parseTraceBody(source, "otlp-traces", res.body, limits);
        format = parsed.format;
        parts.push(parsed.dataset);
      }
    }
    if (capped && !extra.includes("maxTracesPerSearch")) extra.push("maxTracesPerSearch");
    const dataset = mergeTraceData(parts, limits, extra);
    return searchResult(dataset, format);
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return runProbe(
      source,
      http,
      signal,
      { method: "GET", path: ["api", "echo"] },
      (body) => new TextDecoder().decode(body).trim() === "echo",
      "not a Tempo API",
    );
  },
};
