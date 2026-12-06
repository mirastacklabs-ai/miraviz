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
  LimitName,
  ProbeResult,
  ResolvedRange,
  ResolvedSource,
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
    range.stepMs < 1
  ) {
    throw fetchError(source, "F_QUERY", `${source.name}: invalid time range or step`);
  }
  return range;
}

export function requireExpr(source: ResolvedSource, label: string, query: unknown): string {
  const expr = (query as { expr?: unknown }).expr;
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

/** Runs a probe request, turning any failure into a not-ok result. `check` decides ok on a 2xx body. */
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
      const res = await http.request(request, signal);
      return res.body.byteLength <= ERROR_SNIFF_BYTES && check(res.body);
    },
    notOkMessage,
  );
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
  const id = (query as { traceId?: unknown }).traceId;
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
  const v = (query as Record<string, unknown>)[field];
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
  const lim = (query as { limit?: unknown }).limit;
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

/** Concatenates trace datasets (in order) and unions their truncation hits, plus `extra` hits (by limit name). */
export function mergeTraceData(
  parts: TraceData[],
  limits: FetchLimits,
  extra: LimitName[] = [],
): TraceData {
  const names = new Set<LimitName>(extra);
  const spans = [];
  for (const p of parts) {
    for (const s of p.spans) spans.push(s);
    for (const h of p.truncation.hits) names.add(h.limit);
  }
  const sorted = [...names].sort();
  const truncation: Truncation = {
    truncated: sorted.length > 0,
    hits: sorted.map((limit) => ({ limit, max: limits[limit] })),
  };
  return { kind: "trace", spans, truncation };
}

/** Parses a trace response body with the adapter for `format` and the request's limits. Adapter failures map to F_*. */
export async function parseTraceBody(
  source: ResolvedSource,
  format: "otlp-traces" | "jaeger" | "zipkin-v2",
  body: Uint8Array,
  limits: FetchLimits,
): Promise<{ dataset: TraceData; format: FormatId }> {
  try {
    const parsed = await parseStream(format, once(body), {
      limits,
      maxBytes: limits.maxResponseBytes,
    });
    return { dataset: parsed.dataset as TraceData, format: parsed.format };
  } catch (e) {
    throw wrapAdapterError(source, e);
  }
}

export function traceNotFound(source: ResolvedSource, traceId: string): FetchError {
  return fetchError(source, "F_QUERY", `${source.name}: trace ${traceId} not found`);
}

/** Result for trace-by-id: an empty trace is "not found" (F_QUERY). */
export function traceResult(
  source: ResolvedSource,
  traceId: string,
  parsed: { dataset: TraceData; format: FormatId },
): ConnectorResult {
  if (parsed.dataset.spans.length === 0) throw traceNotFound(source, traceId);
  return { dataset: parsed.dataset, format: parsed.format, truncation: parsed.dataset.truncation };
}

export function searchResult(dataset: TraceData, format: FormatId): ConnectorResult {
  return { dataset, format, truncation: dataset.truncation };
}
