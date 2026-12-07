// contracts §5.2.1 / §5.2.3: the `tempo` connector.
// Trace by id: GET /api/traces/<id> (Accept: application/json), parsed as `otlp-traces` (Tempo `batches`).
// Search: GET /api/search (q = TraceQL, limit, start/end in integer seconds) returns trace ids; each is fetched by id
// (in batches of at most maxConcurrency) and the traces are merged canonically (D-78), so results always carry full spans.
// The search asks for limit + 1 ids so the extra trace flags `maxTracesPerSearch` exactly. The sum of fetched trace bodies
// is capped by maxResponseBytes (D-56, per-request ceilings): reaching it stops fetching and flags `maxTracesPerSearch`;
// an id that 404s is skipped and flagged the same way. Probe: GET /api/echo ("echo").
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  FetchLimitName,
  ProbeResult,
  ResolvedSource,
  TraceData,
} from "@miraviz/core";
import { isFetchError } from "@miraviz/core";
import { fetchError, wrapAdapterError } from "./errors.js";
import {
  TRACE_ID_RE,
  isObj,
  limitPlusOne,
  finishTraces,
  parseJsonBody,
  parseTraceBody,
  rangeSeconds,
  requireField,
  requireRange,
  runProbe,
  searchLimit,
  searchResult,
  traceByIdResult,
  traceIdOf,
} from "./shared.js";

function traceBy(req: ConnectorRequest, traceId: string, signal: AbortSignal, maxBytes?: number) {
  return req.http.request(
    {
      method: "GET",
      path: ["api", "traces", traceId],
      headers: { accept: "application/json" },
      ...(maxBytes === undefined ? {} : { maxBytes }),
    },
    signal,
  );
}

/** Outcome of one per-id fetch in a search: a body, a skipped id (404), a byte-cap hit, or a fatal failure. */
type Fetched = { body: Uint8Array } | "missing" | "capped" | "failed";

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
    const lower = id.toLowerCase();
    if (!ids.includes(lower)) ids.push(lower);
  }
  // D-78: a canonical id order, so the fetched set does not depend on the backend's hit order.
  return ids.sort();
}

export const tempoConnector: Connector = {
  type: "tempo",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const traceId = traceIdOf(source, "tempo", query);
    if (traceId !== undefined) {
      const res = await traceBy(req, traceId, signal);
      return traceByIdResult(source, "otlp-traces", traceId, res.body, limits);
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
    // limit + 1 ids are fetched: the canonical order (earliest start, then id) is only known from the spans, so the
    // extra trace is fetched too and the cut happens in finishTraces (D-78).
    const ids = all.slice(0, limit + 1);
    const extra: FetchLimitName[] = all.length > limit + 1 ? ["maxTracesPerSearch"] : [];

    const parts: TraceData[] = [];
    let spent = 0;
    let capped = false;
    let skipped = false;
    let format: ConnectorResult["format"] = "otlp-traces";
    const batch = Math.max(1, Math.floor(limits.maxConcurrency));
    for (let i = 0; i < ids.length && !capped; i += batch) {
      const group = ids.slice(i, i + batch);
      // D-56: maxResponseBytes caps the TOTAL of trace bodies. Each request of the batch gets an equal share of what
      // is left as its ceiling, so the transfer can never exceed the budget; a trace over its share is dropped and
      // flagged. A first request that already has the whole budget is a plain F_LIMIT.
      const share = Math.floor((limits.maxResponseBytes - spent) / group.length);
      const whole = share >= limits.maxResponseBytes;
      const child = new AbortController();
      const onAbort = (): void => child.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) child.abort();
      let fatal: unknown;
      let results: Fetched[];
      try {
        results = await Promise.all(
          group.map(async (id): Promise<Fetched> => {
            try {
              return { body: (await traceBy(req, id, child.signal, share)).body };
            } catch (e) {
              if (isFetchError(e) && e.status === 404) return "missing";
              if (isFetchError(e) && e.code === "F_LIMIT" && !whole) return "capped";
              if (fatal === undefined) {
                fatal = e;
                child.abort(); // cancel the siblings: nothing else of this batch is needed
              }
              return "failed";
            }
          }),
        );
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (fatal !== undefined) throw fatal;
      for (const res of results) {
        if (res === "missing") skipped = true;
        else if (res === "capped" || res === "failed") capped = true;
        else {
          spent += res.body.byteLength;
          const parsed = await parseTraceBody(source, "otlp-traces", res.body, limits);
          format = parsed.format;
          parts.push(parsed.dataset);
        }
      }
    }
    // A skipped (404) or byte-capped trace makes the result incomplete: never silent.
    if (capped || skipped) extra.push("maxTracesPerSearch");
    return searchResult(finishTraces(parts, limits, limit, extra), format);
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
