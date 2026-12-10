// Helpers shared by the HTTP connectors (prometheus, loki, victorialogs, elasticsearch): range validation (D-45),
// seconds formatting, one-shot body streams, bounded JSON probes, and the log truncation flag.
import { parseStream } from "@miraviz/adapters";
import type {
  ConnectorResult,
  Dataset,
  FetchError,
  FetchLimits,
  FormatId,
  HttpClient,
  HttpResponse,
  FetchLimitName,
  LimitName,
  ProbeResult,
  ResolvedRange,
  ResolvedSource,
  Span,
  TraceData,
  Truncation,
} from "@miraviz/core";
import { isFetchError } from "@miraviz/core";
import { fetchError, wrapAdapterError } from "./errors.js";

/** Largest body inspected for status/probe documents. */
export const ERROR_SNIFF_BYTES = 65536;

/** Epoch ms -> seconds string with up to 3 decimals, by integer arithmetic (no float rounding), zeros trimmed. */
export function formatSeconds(ms: number): string {
  ms = Math.round(ms);
  const whole = Math.floor(ms / 1000);
  const frac = String(ms - whole * 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole}.${frac}`;
}

export async function* once(body: Uint8Array): AsyncGenerator<Uint8Array> {
  await Promise.resolve();
  yield body;
}

/** Largest epoch ms a JS Date (and so an RFC 3339 string) can hold; beyond it conversions throw a raw RangeError. */
export const MAX_DATE_MS = 8.64e15;

/** D-45: a missing or invalid range is F_QUERY before any request. */
export function requireRange(
  source: ResolvedSource,
  label: string,
  range: ResolvedRange | null,
): ResolvedRange {
  if (range === null) {
    throw fetchError(source, "F_QUERY", `${source.name}: ${label} queries need a time range`);
  }
  if (
    !Number.isFinite(range.fromMs) ||
    !Number.isFinite(range.toMs) ||
    !Number.isFinite(range.stepMs) ||
    range.fromMs < 0 ||
    range.toMs < 0 ||
    range.toMs <= range.fromMs ||
    range.fromMs > MAX_DATE_MS ||
    range.toMs > MAX_DATE_MS ||
    range.stepMs < 1
  ) {
    throw fetchError(source, "F_QUERY", `${source.name}: invalid time range or step`);
  }
  return range;
}

export function requireExpr(source: ResolvedSource, label: string, query: unknown): string {
  const expr = isObj(query) ? query["expr"] : undefined;
  if (typeof expr !== "string" || expr === "") {
    throw fetchError(source, "F_QUERY", `${source.name}: ${label} query needs a non-empty expr`);
  }
  return expr;
}

/** Epoch ms -> decimal nanosecond string (exact). */
export function msToNs(ms: number): string {
  return (BigInt(Math.round(ms)) * 1_000_000n).toString();
}

/** Marks a log dataset truncated by the connector's own line limit (paging stopped at `max` with more possible). */
export function flagLineLimit(dataset: Dataset, max: number): ConnectorResultParts {
  const t = dataset.truncation;
  const hits = t.hits.some((h) => h.limit === "maxLogLines")
    ? t.hits
    : [...t.hits, { limit: "maxLogLines" as const, max }];
  const truncation: Truncation = { truncated: true, hits };
  return { dataset: { ...dataset, truncation } as Dataset, truncation };
}
export interface ConnectorResultParts {
  dataset: Dataset;
  truncation: Truncation;
}

export function parseJsonBody(body: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(body));
}

/** Runs a probe flow that never throws: `check` resolves true for ok, false for "not this API"; a throw is mapped
 *  to the not-ok result with its F_* code. */
export async function guardProbe(
  source: ResolvedSource,
  check: () => Promise<boolean>,
  notOkMessage: string,
): Promise<ProbeResult> {
  const started = performance.now();
  const latency = (): number => Math.round(performance.now() - started);
  try {
    if (await check()) {
      return { name: source.name, type: source.type, ok: true, latencyMs: latency() };
    }
    return {
      name: source.name,
      type: source.type,
      ok: false,
      latencyMs: latency(),
      error: { code: "F_QUERY", message: `${source.name}: ${notOkMessage}` },
    };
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
}

/** A-Q05 (D-143): the most a probe reads of a 2xx body. One byte past ERROR_SNIFF_BYTES, so "too big for a status
 *  document" is told apart from "exactly at the limit" without reading the rest. */
export const PROBE_MAX_BYTES = ERROR_SNIFF_BYTES + 1;

/** True for the HTTP client's body-size F_LIMIT on a 2xx answer (not a 429 or a backend size refusal). */
export function isBodyCap(e: unknown): boolean {
  return (
    isFetchError(e) &&
    e.code === "F_LIMIT" &&
    e.status !== undefined &&
    e.status >= 200 &&
    e.status < 300
  );
}

/** A probe request capped at `maxBytes` (default PROBE_MAX_BYTES): a 2xx body over the cap resolves to null ("not
 *  this API"); every other failure is thrown. */
export async function probeRequest(
  http: HttpClient,
  request: Parameters<HttpClient["request"]>[0],
  signal: AbortSignal,
  maxBytes = PROBE_MAX_BYTES,
): Promise<HttpResponse | null> {
  try {
    return await http.request({ ...request, maxBytes }, signal);
  } catch (e) {
    if (isBodyCap(e)) return null;
    throw e;
  }
}

/** Runs a probe request, turning any failure into a not-ok result. `check` decides ok on a 2xx body of at most
 *  ERROR_SNIFF_BYTES; a larger body is never read past PROBE_MAX_BYTES and is "not this API". */
export function runProbe(
  source: ResolvedSource,
  http: HttpClient,
  signal: AbortSignal,
  request: Parameters<HttpClient["request"]>[0],
  check: (body: Uint8Array) => boolean,
  notOkMessage: string,
): Promise<ProbeResult> {
  return guardProbe(
    source,
    async () => {
      const res = await probeRequest(http, request, signal);
      return res !== null && res.body.byteLength <= ERROR_SNIFF_BYTES && check(res.body);
    },
    notOkMessage,
  );
}

/** A-Q04 (D-143): a paging fetch (loki, elasticsearch) may run at most this many timeoutMs in total. Each page is
 *  already bounded by timeoutMs; without a total, 20 Loki pages (100 000 lines / 5 000) could take 20 x timeoutMs. Four
 *  gives two minutes at the default 30 s, room for a full default-limit fetch from a healthy backend. */
export const PAGING_DEADLINE_FACTOR = 4;
/** setTimeout fires at once above 2^31-1 ms. */
const MAX_TIMER_MS = 2147483647;

export interface PagingDeadline {
  /** Aborts on the caller's signal or at the deadline; pass it to every page request. */
  readonly signal: AbortSignal;
  expired(): boolean;
  dispose(): void;
}

/** The total deadline of one paging fetch: `timeoutMs x PAGING_DEADLINE_FACTOR` from now. When it expires, the page in
 *  flight is aborted and the connector keeps the pages it has, flagged as truncated (never silent). */
export function pagingDeadline(signal: AbortSignal, timeoutMs: number): PagingDeadline {
  const ac = new AbortController();
  let expired = false;
  const timer = setTimeout(
    () => {
      expired = true;
      ac.abort();
    },
    Math.min(timeoutMs * PAGING_DEADLINE_FACTOR, MAX_TIMER_MS),
  );
  const onAbort = (): void => ac.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) ac.abort();
  return {
    signal: ac.signal,
    expired: () => expired,
    dispose: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    },
  };
}

/** A later page of a paging fetch, under the D-56 byte budget and the A-Q03/A-Q04 rules: the request may read only
 *  what is left of `maxResponseBytes`; a body over that share, the total deadline, or no budget left ends paging
 *  (`null`, the caller flags truncation). The first page is a plain request (its failures are errors). */
export async function nextPage(
  source: ResolvedSource,
  send: (maxBytes: number | undefined, signal: AbortSignal) => Promise<HttpResponse>,
  first: boolean,
  budgetLeft: number,
  deadline: PagingDeadline,
): Promise<HttpResponse | null> {
  if (!first && (deadline.expired() || budgetLeft <= 0)) return null;
  try {
    return await send(first ? undefined : budgetLeft, deadline.signal);
  } catch (e) {
    if (deadline.expired()) {
      if (!first) return null;
      throw fetchError(
        source,
        "F_TIMEOUT",
        `${source.name}: paging did not finish within ${PAGING_DEADLINE_FACTOR} x timeoutMs`,
      );
    }
    if (!first && isBodyCap(e)) return null;
    throw e;
  }
}

// ---------- trace connectors (jaeger, tempo, zipkin) ----------

/** contracts §3.5 trace id pattern, re-checked by the connectors (it becomes a URL path segment). */
export const TRACE_ID_RE = /^[0-9a-fA-F]{16,32}$/;

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Decides between trace-by-id and search, and validates required fields before any request (D-45 style): a bad
 *  id or an empty required field is F_QUERY. Returns the id, or undefined for a search. */
export function traceIdOf(
  source: ResolvedSource,
  label: string,
  query: unknown,
): string | undefined {
  const id = isObj(query) ? query["traceId"] : undefined;
  if (id === undefined) return undefined;
  if (typeof id !== "string" || !TRACE_ID_RE.test(id)) {
    throw fetchError(
      source,
      "F_QUERY",
      `${source.name}: ${label} traceId must be 16 to 32 hex characters`,
    );
  }
  return id;
}

export function requireField(
  source: ResolvedSource,
  label: string,
  query: unknown,
  field: string,
): string {
  const v = isObj(query) ? query[field] : undefined;
  if (typeof v !== "string" || v === "") {
    throw fetchError(
      source,
      "F_QUERY",
      `${source.name}: ${label} query needs a non-empty ${field}`,
    );
  }
  return v;
}

/** Number of traces a search may return: the effective limit (query.limit applied as min()), at least 1. */
export function searchLimit(limits: FetchLimits, query: unknown): number {
  const lim = isObj(query) ? query["limit"] : undefined;
  const n =
    typeof lim === "number" && Number.isFinite(lim)
      ? Math.min(lim, limits.maxTracesPerSearch)
      : limits.maxTracesPerSearch;
  return Math.max(1, Math.floor(n));
}

/** Backends are asked for one trace more than the limit: getting it back proves truncation exactly, and the trace
 *  adapters then cut the extra trace and flag `maxTracesPerSearch`. */
export function limitPlusOne(limit: number): string {
  return String(limit + 1);
}

/** Integer epoch seconds covering the range: start rounded down, end rounded up. */
export function rangeSeconds(range: ResolvedRange): { start: string; end: string } {
  return {
    start: String(Math.floor(range.fromMs / 1000)),
    end: String(Math.ceil(range.toMs / 1000)),
  };
}

export function emptyTraceData(): TraceData {
  return { kind: "trace", spans: [], truncation: { truncated: false, hits: [] } };
}

const UNBOUNDED = Number.MAX_SAFE_INTEGER;

const cmpBig = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);
const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** D-78: spans in a canonical order (start, then end, then span id), independent of the backend's order. */
function compareSpans(a: Span, b: Span): number {
  return cmpBig(a.startNs, b.startNs) || cmpBig(a.endNs, b.endNs) || cmpStr(a.spanId, b.spanId);
}

/** Same span with its keys in one fixed order, whichever adapter built it (the formats add `parentId` at different points). */
function withKeyOrder(s: Span): Span {
  return {
    traceId: s.traceId,
    spanId: s.spanId,
    ...(s.parentId === undefined ? {} : { parentId: s.parentId }),
    name: s.name,
    service: s.service,
    startNs: s.startNs,
    endNs: s.endNs,
    status: s.status,
    attrs: s.attrs,
  };
}

/** D-78: canonical trace order (and the order of the per-search cut): earliest span start, then trace id. */
export function canonicalTraces(spans: Span[]): Span[][] {
  const byTrace = new Map<string, Span[]>();
  for (const s of spans) {
    const list = byTrace.get(s.traceId);
    if (list === undefined) byTrace.set(s.traceId, [s]);
    else list.push(s);
  }
  const traces = [...byTrace.values()].map((t) => t.sort(compareSpans));
  return traces.sort(
    (a, b) =>
      cmpBig((a[0] as Span).startNs, (b[0] as Span).startNs) ||
      cmpStr((a[0] as Span).traceId, (b[0] as Span).traceId),
  );
}

/** Finishes a trace result (D-78): orders traces and spans canonically BEFORE the limits cut, so the kept set and the
 *  bytes are identical across runs and backends. Keeps the first `limit` traces (flag `maxTracesPerSearch` when more
 *  existed) and the first `maxSpansPerTrace` spans of each (flag `maxSpansPerTrace`), plus `extra` hits and the hits of
 *  `parts` (adapter results parsed with the limits lifted by `parseTraceBody`). */
export function finishTraces(
  parts: TraceData[],
  limits: FetchLimits,
  limit: number,
  extra: FetchLimitName[] = [],
): TraceData {
  const names = new Set<FetchLimitName>(extra);
  const all: Span[] = [];
  let skipped = 0; // D-189: the Zipkin spans without a timestamp, summed over the parts (a count, not a fetch limit)
  for (const p of parts) {
    for (const s of p.spans) all.push(s);
    for (const h of p.truncation.hits) {
      if (h.limit === "spansWithoutTimestamp") skipped += h.max;
      else names.add(h.limit as FetchLimitName); // trace data never carries the profile caps
    }
  }
  const traces = canonicalTraces(all);
  if (traces.length > limit) names.add("maxTracesPerSearch");
  const spans: Span[] = [];
  for (const t of traces.slice(0, limit)) {
    if (t.length > limits.maxSpansPerTrace) names.add("maxSpansPerTrace");
    for (const s of t.slice(0, limits.maxSpansPerTrace)) spans.push(withKeyOrder(s));
  }
  const hits: Truncation["hits"] = [...names]
    .map((l) => ({ limit: l as LimitName, max: limits[l] }))
    .concat(skipped > 0 ? [{ limit: "spansWithoutTimestamp", max: skipped }] : [])
    .sort((a, b) => (a.limit < b.limit ? -1 : a.limit > b.limit ? 1 : 0));
  const truncation: Truncation = { truncated: hits.length > 0, hits };
  return { kind: "trace", spans, truncation };
}

/** Parses a trace response body with the adapter for `format`. The adapter's trace and span cuts are lifted (they
 *  would keep the backend's first N); `finishTraces` applies them canonically (D-78). Adapter failures map to F_*. */
export async function parseTraceBody(
  source: ResolvedSource,
  format: "otlp-traces" | "jaeger" | "zipkin-v2",
  body: Uint8Array,
  limits: FetchLimits,
): Promise<{ dataset: TraceData; format: FormatId }> {
  try {
    const parsed = await parseStream(format, once(body), {
      limits: { ...limits, maxTracesPerSearch: UNBOUNDED, maxSpansPerTrace: UNBOUNDED },
      maxBytes: limits.maxResponseBytes,
    });
    return { dataset: parsed.dataset as TraceData, format: parsed.format };
  } catch (e) {
    throw wrapAdapterError(source, e);
  }
}

/** Q08: a blank by-id body is "trace not found" for every connector. */
export function requireBody(source: ResolvedSource, traceId: string, body: Uint8Array): void {
  if (new TextDecoder().decode(body).trim() === "") throw traceNotFound(source, traceId);
}

/** Search result of a parsed body (canonical order, limits applied). */
export function searchOf(
  parsed: { dataset: TraceData; format: FormatId },
  limits: FetchLimits,
  limit: number,
): ConnectorResult {
  return searchResult(finishTraces([parsed.dataset], limits, limit), parsed.format);
}

/** Trace-by-id from a response body: blank or empty is "not found" (F_QUERY). */
export async function traceByIdResult(
  source: ResolvedSource,
  format: "otlp-traces" | "jaeger" | "zipkin-v2",
  traceId: string,
  body: Uint8Array,
  limits: FetchLimits,
): Promise<ConnectorResult> {
  requireBody(source, traceId, body);
  const parsed = await parseTraceBody(source, format, body, limits);
  if (parsed.dataset.spans.length === 0) throw traceNotFound(source, traceId);
  const dataset = finishTraces([parsed.dataset], limits, limits.maxTracesPerSearch);
  return { dataset, format: parsed.format, truncation: dataset.truncation };
}

export function traceNotFound(source: ResolvedSource, traceId: string): FetchError {
  return fetchError(source, "F_QUERY", `${source.name}: trace ${traceId} not found`);
}

export function searchResult(dataset: TraceData, format: FormatId): ConnectorResult {
  return { dataset, format, truncation: dataset.truncation };
}

// ---------- profile connectors (pyroscope, pprof-http) ----------

/** Parses a pprof response body (gzip or raw; the format is given, never detected). The decompressed size is held to
 *  `maxResponseBytes` by the adapter (zip-bomb guard: E_FILE_TOO_LARGE -> F_LIMIT); the compressed size was already
 *  capped by the HTTP client. Profile caps are applied by the adapter and flagged in `truncation`. */
export async function parsePprofBody(
  source: ResolvedSource,
  body: Uint8Array,
  limits: FetchLimits,
): Promise<ConnectorResult> {
  try {
    const parsed = await parseStream("pprof", once(body), {
      limits,
      maxBytes: limits.maxResponseBytes,
    });
    return {
      dataset: parsed.dataset,
      format: parsed.format,
      truncation: parsed.dataset.truncation,
    };
  } catch (e) {
    throw wrapAdapterError(source, e);
  }
}
