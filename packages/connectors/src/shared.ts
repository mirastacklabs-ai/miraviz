// Helpers shared by the HTTP connectors (prometheus, loki, victorialogs, elasticsearch): range validation (D-45),
// seconds formatting, one-shot body streams, bounded JSON probes, and the log truncation flag.
import type {
  Dataset,
  HttpClient,
  ProbeResult,
  ResolvedRange,
  ResolvedSource,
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

/** Runs a probe request, turning any failure into a not-ok result. `check` decides ok on a 2xx body. */
export async function runProbe(
  source: ResolvedSource,
  http: HttpClient,
  signal: AbortSignal,
  request: Parameters<HttpClient["request"]>[0],
  check: (body: Uint8Array) => boolean,
  notOkMessage: string,
): Promise<ProbeResult> {
  const started = performance.now();
  const latency = (): number => Math.round(performance.now() - started);
  try {
    const res = await http.request(request, signal);
    if (res.body.byteLength > ERROR_SNIFF_BYTES || !check(res.body)) {
      return {
        name: source.name,
        type: source.type,
        ok: false,
        latencyMs: latency(),
        error: { code: "F_QUERY", message: `${source.name}: ${notOkMessage}` },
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
}
