// contracts §5.2.3 / §5.2.1: the `jaeger` connector (Jaeger, VictoriaTraces; D-07, D-16).
// Two query APIs, picked once per source by asking `GET /api/v3/services`:
//  - 200 with a `services` array: the v3 API (Jaeger >= 2.0, OTLP JSON). By id `GET /api/v3/traces/<id>`; search
//    `GET /api/v3/traces` (query.service_name, query.operation_name, query.attributes as JSON, query.duration_min,
//    query.num_traces, query.start_time_min/max in RFC 3339). Parsed as `otlp-traces` (D-21 `{"result":…}` lines).
//  - 400/404/405 (VictoriaTraces answers 400, Jaeger that dropped v3 404/405): the legacy API. By id `GET /api/traces/<id>`;
//    search `GET /api/traces` (service, operation, tags as JSON, minDuration, limit, start/end in µs). Parsed as `jaeger`.
// Other failures (auth, timeout, unreachable) surface as their F_* code. Searches ask for limit + 1 traces so the extra
// one flags `maxTracesPerSearch` exactly (the adapter drops it). Probe: the same detection, then the strict check of
// the chosen API's services document.
import { canonicalJson, isFetchError } from "@miraviz/core";
import type {
  Connector,
  ConnectorRequest,
  ConnectorResult,
  HttpClient,
  ProbeResult,
  ResolvedSource,
} from "@miraviz/core";
import { backendError, backendMessage, fetchError } from "./errors.js";
import {
  emptyTraceData,
  guardProbe,
  isObj,
  limitPlusOne,
  parseJsonBody,
  parseTraceBody,
  probeRequest,
  requireField,
  requireBody,
  requireRange,
  searchLimit,
  searchOf,
  searchResult,
  traceByIdResult,
  traceIdOf,
} from "./shared.js";

type Api = "v3" | "legacy";
/** One in-flight or settled API detection per source; a rejection removes itself so the next call probes again. */
const chosen = new WeakMap<ResolvedSource, Promise<Api>>();
const V3_SERVICES = ["api", "v3", "services"];
/** "No /api/v3 here": 404/405 (Jaeger >= 2.16 with v3 off, proxies), and 400 only with VictoriaTraces' "unsupported path" body. */
const LEGACY_STATUS = new Set([404, 405]);

/** The backend's own message out of a mapped, scrubbed FetchError (`<source>: query failed: <message>`). */
function backendText(source: ResolvedSource, e: { message: string }): string {
  const prefix = `${source.name}: query failed: `;
  return (e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message).trim();
}
function isLegacySignal(source: ResolvedSource, e: unknown): boolean {
  if (!isFetchError(e)) return false;
  const st = e.status ?? 0;
  if (LEGACY_STATUS.has(st)) return true;
  return st === 400 && backendText(source, e).startsWith("unsupported path");
}

/** Bodies are already bounded by maxResponseBytes, so any size is parsed (a services list can exceed 64 KB). */
function jsonOrUndefined(body: Uint8Array): unknown {
  try {
    return parseJsonBody(body);
  } catch {
    return undefined;
  }
}

async function probeApi(
  source: ResolvedSource,
  http: HttpClient,
  signal: AbortSignal,
): Promise<Api> {
  try {
    const res = await http.request({ method: "GET", path: V3_SERVICES }, signal);
    const doc = jsonOrUndefined(res.body);
    if (isObj(doc) && Array.isArray(doc["services"])) return "v3";
  } catch (e) {
    if (isLegacySignal(source, e)) return "legacy";
    throw e;
  }
  // A 2xx that is not a services document (HTML proxy page, non-JSON, wrong shape): do not guess, do not cache.
  throw fetchError(
    source,
    "F_QUERY",
    `${source.name}: /api/v3/services returned an unexpected response; cannot tell which Jaeger API this is`,
  );
}

/** setTimeout fires at once above 2^31-1 ms. */
const MAX_TIMER_MS = 2147483647;
/** A-Q05 (D-143): the probe reads a services document up to 1 MiB (+1 to tell "over"): big installs list more than the
 *  64 KiB of a status document, and fetch-time detection (D-77) accepts any size. A larger 2xx body is "not a Jaeger API". */
const SERVICES_PROBE_BYTES = 1024 * 1024 + 1;

/** The shared detection runs on its own AbortController with its own timeoutMs deadline (A-Q06, D-143), never on the
 *  first caller's signal: one caller aborting must not fail the parallel callers that share the promise. */
function sharedProbe(source: ResolvedSource, http: HttpClient): Promise<Api> {
  const ac = new AbortController();
  let expired = false;
  const timeoutMs = source.limits.timeoutMs;
  const timer = setTimeout(
    () => {
      expired = true;
      ac.abort();
    },
    Math.min(timeoutMs, MAX_TIMER_MS),
  );
  return probeApi(source, http, ac.signal)
    .catch((e: unknown) => {
      if (expired && !(isFetchError(e) && e.code === "F_TIMEOUT")) {
        throw fetchError(
          source,
          "F_TIMEOUT",
          `${source.name}: no answer from /api/v3/services within ${timeoutMs} ms`,
        );
      }
      throw e;
    })
    .finally(() => clearTimeout(timer));
}

/** Waits for the shared detection, but gives up (F_UNREACHABLE "request aborted", as the HTTP client says) when THIS
 *  caller's signal aborts; the detection itself keeps running for the others. */
function untilAborted<T>(source: ResolvedSource, p: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = (): Error =>
    fetchError(source, "F_UNREACHABLE", `${source.name}: request aborted`);
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(aborted());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Asks `/api/v3/services` which API the backend speaks (D-77): v3 only on a `services` array, legacy only on 404/405
 *  or a 400 whose body starts with "unsupported path" (D-112), anything else is an error and is not cached. The
 *  in-flight detection is shared by parallel first fetches. */
export function detectApi(
  source: ResolvedSource,
  http: HttpClient,
  signal: AbortSignal,
): Promise<Api> {
  let p = chosen.get(source);
  if (p === undefined) {
    const q = sharedProbe(source, http);
    chosen.set(source, q);
    q.catch(() => {
      if (chosen.get(source) === q) chosen.delete(source);
    });
    p = q;
  }
  return untilAborted(source, p, signal);
}

/** `ms s m h` pass through; an integer `d` or `w` becomes hours (Go durations have no days) (§5.2.1). Anything else
 *  (fractions such as `1.5d`, other units, mixed forms) is passed through unchanged for the backend to accept or refuse. */
export function goDuration(d: string): string {
  const m = /^(\d+)(ms|s|m|h|d|w)$/.exec(d);
  if (m === null) return d;
  const n = Number(m[1]);
  if (m[2] === "d") return `${n * 24}h`;
  if (m[2] === "w") return `${n * 168}h`;
  return d;
}

function searchFields(
  source: ResolvedSource,
  query: unknown,
): {
  operation?: string;
  tags?: Record<string, string>;
  minDuration?: string;
} {
  const q: { operation?: unknown; tags?: unknown; minDuration?: unknown } = isObj(query)
    ? query
    : {};
  let tags: Record<string, string> | undefined;
  if (q.tags !== undefined) {
    if (!isObj(q.tags) || Object.values(q.tags).some((v) => typeof v !== "string")) {
      throw fetchError(source, "F_QUERY", `${source.name}: jaeger tags must map names to strings`);
    }
    if (Object.keys(q.tags).length > 0) tags = q.tags as Record<string, string>;
  }
  return {
    ...(typeof q.operation === "string" && q.operation !== "" ? { operation: q.operation } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(typeof q.minDuration === "string" && q.minDuration !== ""
      ? { minDuration: goDuration(q.minDuration) }
      : {}),
  };
}

/** A legacy 200 may carry `{"data":null,"errors":[…]}`: that is a backend error, not an unparsable body. Partial errors
 *  next to data (Jaeger reports per-trace problems that way) are ignored: the data we got is kept. */
function checkLegacyErrors(source: ResolvedSource, body: Uint8Array): void {
  const doc = jsonOrUndefined(body);
  if (!isObj(doc) || !Array.isArray(doc["errors"]) || doc["errors"].length === 0) return;
  const data = doc["data"];
  if (data === undefined || data === null || (Array.isArray(data) && data.length === 0)) {
    throw backendError(source, backendMessage(body) || "backend returned errors");
  }
}

/** v3 streams one JSON document per line; an error is `{"error":{…}}`, possibly under a 200 and possibly after result
 *  lines: every line is checked. */
function checkV3Error(source: ResolvedSource, body: Uint8Array): void {
  for (const line of new TextDecoder().decode(body).split("\n")) {
    const t = line.trim();
    if (t === "") continue;
    let doc: unknown;
    try {
      doc = JSON.parse(t);
    } catch {
      continue; // the adapter reports unparsable lines
    }
    if (isObj(doc) && doc["error"] !== undefined && doc["result"] === undefined) {
      throw backendError(source, backendMessage(t) || "backend returned an error");
    }
  }
}

export const jaegerConnector: Connector = {
  type: "jaeger",
  timeless: false,

  async fetch(req: ConnectorRequest): Promise<ConnectorResult> {
    const { source, query, limits, http, signal } = req;
    const traceId = traceIdOf(source, "jaeger", query);
    const headers = { accept: "application/json" };

    if (traceId !== undefined) {
      const api = await detectApi(source, http, signal);
      if (api === "v3") {
        const res = await http.request(
          { method: "GET", path: ["api", "v3", "traces", traceId], headers },
          signal,
        );
        requireBody(source, traceId, res.body);
        checkV3Error(source, res.body);
        return traceByIdResult(source, "otlp-traces", traceId, res.body, limits);
      }
      const res = await http.request(
        { method: "GET", path: ["api", "traces", traceId], headers },
        signal,
      );
      requireBody(source, traceId, res.body);
      checkLegacyErrors(source, res.body);
      return traceByIdResult(source, "jaeger", traceId, res.body, limits);
    }

    const service = requireField(source, "jaeger", query, "service");
    const range = requireRange(source, "jaeger", req.range);
    const api = await detectApi(source, http, signal);
    const limit = searchLimit(limits, query);
    const num = limitPlusOne(limit);
    const f = searchFields(source, query);
    if (api === "v3") {
      const params: Record<string, string> = {
        "query.service_name": service,
        "query.num_traces": num,
        "query.start_time_min": new Date(Math.round(range.fromMs)).toISOString(),
        "query.start_time_max": new Date(Math.round(range.toMs)).toISOString(),
      };
      if (f.operation !== undefined) params["query.operation_name"] = f.operation;
      if (f.tags !== undefined) params["query.attributes"] = canonicalJson(f.tags);
      if (f.minDuration !== undefined) params["query.duration_min"] = f.minDuration;
      let res;
      try {
        res = await http.request(
          { method: "GET", path: ["api", "v3", "traces"], params, headers },
          signal,
        );
      } catch (e) {
        // Jaeger v3 answers a search without hits with HTTP 404 {"error":{"httpCode":404,"message":"No traces found"}}.
        if (isFetchError(e) && e.status === 404 && backendText(source, e) === "No traces found") {
          return searchResult(emptyTraceData(), "otlp-traces");
        }
        throw e;
      }
      if (new TextDecoder().decode(res.body).trim() === "") {
        return searchResult(emptyTraceData(), "otlp-traces");
      }
      checkV3Error(source, res.body);
      return searchOf(await parseTraceBody(source, "otlp-traces", res.body, limits), limits, limit);
    }
    const params: Record<string, string> = {
      service,
      limit: num,
      start: String(Math.round(range.fromMs) * 1000),
      end: String(Math.round(range.toMs) * 1000),
    };
    if (f.operation !== undefined) params["operation"] = f.operation;
    if (f.tags !== undefined) params["tags"] = canonicalJson(f.tags);
    if (f.minDuration !== undefined) params["minDuration"] = f.minDuration;
    const res = await http.request(
      { method: "GET", path: ["api", "traces"], params, headers },
      signal,
    );
    checkLegacyErrors(source, res.body);
    return searchOf(await parseTraceBody(source, "jaeger", res.body, limits), limits, limit);
  },

  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult> {
    return guardProbe(
      source,
      async () => {
        // A-Q05: at most SERVICES_PROBE_BYTES of a 2xx body is read; more is "not this API" (undefined below).
        const services = async (path: string[], key: string): Promise<unknown> => {
          const res = await probeRequest(
            http,
            { method: "GET", path },
            signal,
            SERVICES_PROBE_BYTES,
          );
          if (res === null) return undefined;
          const doc = jsonOrUndefined(res.body);
          return isObj(doc) ? doc[key] : undefined;
        };
        try {
          if (Array.isArray(await services(V3_SERVICES, "services"))) return true;
        } catch (e) {
          if (!isLegacySignal(source, e)) throw e;
        }
        const list = await services(["api", "services"], "data");
        return Array.isArray(list) || list === null;
      },
      "not a Jaeger API",
    );
  },
};
