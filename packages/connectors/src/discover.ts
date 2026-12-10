// contracts §5.2.4 (D-168): `miraviz sources discover`. Bounded lists of NAMES (metric names, label keys and values,
// log fields and streams, trace services and operations, profile types) so the skill can write a live query without
// guessing. Never data: no samples, log lines or spans are requested or returned.
//
// Bounds, each applied before the names are kept or printed: every request reads at most
// min(DISCOVER_MAX_RESPONSE_BYTES, maxResponseBytes) (F_LIMIT past it) within timeoutMs (F_TIMEOUT); the whole discovery
// (Jaeger API detection + the list) runs within DISCOVER_DEADLINE_FACTOR x timeoutMs; backends that can cut their list
// are asked for limit + 1 names, so `truncated` is exact. Each name is scrubbed of the source's secrets and cut to
// DISCOVER_NAME_MAX_BYTES UTF-8 bytes (code point safe, ending in "…"); it is otherwise kept EXACT (D-189: no
// sanitizing, trimming or whitespace collapsing; the CLI escapes unsafe characters on output). Only "" is dropped; the
// set is deduplicated and sorted by UTF-16 code units on the exact names and cut to `limit`.
import {
  DISCOVER_DEADLINE_FACTOR,
  DISCOVER_KINDS,
  DISCOVER_MAX_LIMIT,
  DISCOVER_MAX_RESPONSE_BYTES,
  DISCOVER_NAME_MAX_BYTES,
  isFetchError,
  protoReader,
  protoWrite,
  sanitizeText,
  type ConnectorType,
  type DiscoverRequest,
  type DiscoverResult,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  type ResolvedSource,
  type SourcesConfig,
} from "@miraviz/core";
import {
  backendError,
  backendMessage,
  fetchError,
  preSourceError,
  rescrub,
  wrapAdapterError,
} from "./errors.js";
import { createSharedHttp, type SharedHttp } from "./http.js";
import { detectApi } from "./jaeger.js";
import { formatSeconds, isObj, msToNs, rangeSeconds } from "./shared.js";
import { resolveSource, sourceInternals } from "./source.js";

/** What a backend answered, before the common name pipeline. `more`: the backend itself said its list was cut. */
interface RawNames {
  names: unknown[];
  more: boolean;
}
interface Ctx {
  source: ResolvedSource;
  http: HttpClient;
  req: DiscoverRequest;
  signal: AbortSignal;
}
type Discoverer = (ctx: Ctx) => Promise<RawNames>;

/** Prometheus-style label names (Prometheus, Loki, Pyroscope): they go into a URL path or a protobuf field. */
const PROM_LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
/** A Tempo attribute (`resource.service.name`, `span.http.method`, `name`): a URL path segment. */
const TEMPO_ATTR = /^[A-Za-z_.][A-Za-z0-9_.:-]{0,255}$/;
/** contracts §3.5 index pattern (as the elasticsearch connector), used for `--match` on elasticsearch. */
const INDEX_RE = /^(?!_)[A-Za-z0-9.*,:+-]{1,256}$/;
/** Control characters, bidi overrides and invisible marks (the §11 sanitizer's classes): refused in user input. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060\u061c]/;
/** VictoriaLogs fields whose values are log content or ids, not names (Q01): `--kind label-values` refuses them. */
const VL_DATA_FIELDS = new Set(["_msg", "_time", "_stream", "_stream_id"]);
/** Largest epoch ms a Date (RFC 3339 range params) can hold. */
const MAX_RANGE_MS = 8.64e15;
const MATCH_MAX = 4096;
const TEXT_MAX = 256;
const PPROF_PROFILES = ["allocs", "block", "cpu", "goroutine", "heap", "mutex"];
/** setTimeout fires at once above 2^31-1 ms. */
const MAX_TIMER_MS = 2147483647;

/** Where `--match` is accepted, and what it is. */
const MATCH_OK: Record<ConnectorType, boolean> = {
  prometheus: true, // series selector (match[])
  loki: true, // stream selector (query)
  victorialogs: true, // LogsQL filter (query, default *)
  elasticsearch: true, // index pattern (default *)
  jaeger: false,
  tempo: true, // TraceQL (q)
  zipkin: false,
  pyroscope: true, // label selector (matchers)
  "pprof-http": false,
};

/** The usage problem with `req` for a source of `type`, or undefined. The CLI reports it as E_USAGE before any
 *  request; `discover` re-checks it (F_QUERY) for direct callers. */
export function checkDiscoverRequest(
  type: ConnectorType,
  req: DiscoverRequest,
): string | undefined {
  const kinds = DISCOVER_KINDS[type];
  if (!kinds.includes(req.kind)) {
    return `${type} sources cannot discover ${req.kind}; kinds: ${kinds.join(", ")}`;
  }
  if (!Number.isInteger(req.limit) || req.limit < 1 || req.limit > DISCOVER_MAX_LIMIT) {
    return `--limit must be an integer from 1 to ${DISCOVER_MAX_LIMIT}`;
  }
  const { fromMs, toMs } = req.range;
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(toMs) ||
    fromMs < 0 ||
    toMs > MAX_RANGE_MS ||
    toMs <= fromMs
  ) {
    return "--from must be before --to";
  }
  for (const [flag, v, max] of [
    ["--label", req.label, TEXT_MAX],
    ["--service", req.service, TEXT_MAX],
    ["--match", req.match, MATCH_MAX],
  ] as const) {
    if (v === undefined) continue;
    if (v === "" || v.length > max || CONTROL.test(v)) {
      return `${flag} must be 1 to ${max} characters without control characters`;
    }
    // Some values become a URL path segment: "." and ".." would be refused by the client after validation (Q04).
    if (v === "." || v === "..") return `${flag} must not be . or ..`;
  }
  if (req.kind === "label-values") {
    if (req.label === undefined) return "--kind label-values needs --label <name>";
    const re = type === "tempo" ? TEMPO_ATTR : type === "victorialogs" ? undefined : PROM_LABEL;
    if (type === "victorialogs" && VL_DATA_FIELDS.has(req.label)) {
      return `--label ${req.label} holds log content, not names; list fields with --kind labels and streams with --kind logs`;
    }
    if (re !== undefined && !re.test(req.label)) {
      return type === "tempo"
        ? "--label must be a TraceQL attribute such as resource.service.name or span.http.method"
        : "--label must be a label name ([A-Za-z_][A-Za-z0-9_]*)";
    }
  } else if (req.label !== undefined) {
    return "--label is only used with --kind label-values";
  }
  if (req.kind === "operations") {
    if (req.service === undefined && type !== "tempo") {
      return "--kind operations needs --service <name>";
    }
    if (req.service !== undefined && /[/?#\\]/.test(req.service) && type === "jaeger") {
      return "--service must not contain / ? # or \\";
    }
    if (req.service !== undefined && req.match !== undefined) {
      return "use --service or --match, not both";
    }
  } else if (req.service !== undefined) {
    return "--service is only used with --kind operations";
  }
  if (req.match !== undefined) {
    if (!MATCH_OK[type]) return `--match is not supported for ${type} sources`;
    if (type === "elasticsearch" && !INDEX_RE.test(req.match)) {
      return "--match must be an index pattern such as logs-* (letters, digits, . * , : + -)";
    }
  }
  return undefined;
}

// ---------- the common name pipeline ----------

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const utf8 = new TextEncoder();

/** Cuts `s` to at most `max` UTF-8 bytes, never inside a code point; a cut name ends with "…" (within the budget). */
export function cutUtf8(s: string, max: number): string {
  if (utf8.encode(s).length <= max) return s;
  const budget = max - 3; // "…" is 3 bytes
  let used = 0;
  let out = "";
  for (const cp of s) {
    const n = utf8.encode(cp).length;
    if (used + n > budget) break;
    used += n;
    out += cp;
  }
  return `${out}…`;
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** Scrub (secret values) -> cut by bytes; the name is otherwise exact (D-189). Security fallback: when the §11
 *  sanitized form of the scrubbed name would still lose a secret (one split by control characters, which sanitizing
 *  joins), the sanitized scrubbed form is used instead. The secret is gone before any cut, so a cut can never leave
 *  half of one. */
export function cleanName(scrub: (t: string) => string, raw: string): string {
  let s = scrub(raw);
  // A secret split by control or invisible characters is joined by removing them. Two views: the §11 sanitized
  // form, and the form with only those characters stripped (no ANSI parsing, no collapsing; catches `se\x1b[cret`).
  // Both views run in sequence, each only when scrubbing it changes the text, so a name without such a secret
  // stays exact and the same secret split two ways in one name is fully scrubbed.
  for (const view of [
    (t: string) => sanitizeText(t, t.length),
    (t: string) => t.replace(HIDDEN, ""),
  ]) {
    const v = view(s);
    const again = scrub(v);
    if (again !== v) s = again;
  }
  return cutUtf8(s, DISCOVER_NAME_MAX_BYTES);
}

export function finishNames(source: ResolvedSource, raw: RawNames, limit: number): DiscoverResult {
  const { scrub } = sourceInternals(source);
  const seen = new Set<string>();
  for (const r of raw.names) {
    if (typeof r !== "string") continue;
    const name = cleanName(scrub, r);
    if (name !== "") seen.add(name);
  }
  const sorted = [...seen].sort(cmp);
  return { names: sorted.slice(0, limit), truncated: raw.more || sorted.length > limit };
}

// ---------- request helpers ----------

function bad(source: ResolvedSource, detail: string): Error {
  return fetchError(source, "F_QUERY", `unexpected response from ${source.name}: ${detail}`);
}

function send(ctx: Ctx, req: HttpRequest): Promise<HttpResponse> {
  return ctx.http.request({ ...req, maxBytes: DISCOVER_MAX_RESPONSE_BYTES }, ctx.signal);
}

async function getJson(
  ctx: Ctx,
  path: string[],
  params?: Record<string, string>,
): Promise<unknown> {
  const res = await send(ctx, {
    method: "GET",
    path,
    ...(params !== undefined ? { params } : {}),
    headers: { accept: "application/json" },
  });
  try {
    return JSON.parse(new TextDecoder().decode(res.body)) as unknown;
  } catch {
    throw bad(ctx.source, "not JSON");
  }
}

const plusOne = (ctx: Ctx): string => String(ctx.req.limit + 1);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const field = (key: string) => (v: unknown) => (isObj(v) ? v[key] : undefined);

/** `{status, data, warnings}` of the Prometheus and Loki APIs. */
function promData(ctx: Ctx, doc: unknown): RawNames {
  if (!isObj(doc)) throw bad(ctx.source, "not a JSON object");
  if (doc["status"] === "error") {
    const msg = backendMessage(JSON.stringify(doc));
    throw backendError(ctx.source, msg === "" ? "backend returned status error" : msg);
  }
  if (doc["status"] !== "success") throw bad(ctx.source, "no status");
  const data = doc["data"];
  if (data !== undefined && data !== null && !Array.isArray(data))
    throw bad(ctx.source, "data is not a list");
  const more = arr(doc["warnings"]).some((w) => typeof w === "string" && /truncat/i.test(w));
  // Asked for limit + 1: getting more than limit back is exact, whatever cleaning later merges (Q03).
  return { names: arr(data), more: more || arr(data).length > ctx.req.limit };
}

// ---------- per connector type ----------

const prometheus: Discoverer = async (ctx) => {
  const { req } = ctx;
  const params: Record<string, string> = {
    start: formatSeconds(req.range.fromMs),
    end: formatSeconds(req.range.toMs),
    limit: plusOne(ctx),
  };
  if (req.match !== undefined) params["match[]"] = req.match;
  const path =
    req.kind === "labels"
      ? ["api", "v1", "labels"]
      : [
          "api",
          "v1",
          "label",
          req.kind === "metrics" ? "__name__" : (req.label as string),
          "values",
        ];
  return promData(ctx, await getJson(ctx, path, params));
};

const loki: Discoverer = async (ctx) => {
  const { req } = ctx;
  const params: Record<string, string> = {
    start: msToNs(req.range.fromMs),
    end: msToNs(req.range.toMs),
  };
  if (req.match !== undefined) params["query"] = req.match;
  const path =
    req.kind === "labels"
      ? ["loki", "api", "v1", "labels"]
      : ["loki", "api", "v1", "label", req.label as string, "values"];
  return promData(ctx, await getJson(ctx, path, params));
};

const victorialogs: Discoverer = async (ctx) => {
  const { req } = ctx;
  const params: Record<string, string> = {
    query: req.match ?? "*",
    start: new Date(req.range.fromMs).toISOString(),
    end: new Date(req.range.toMs).toISOString(),
  };
  let path: string[];
  if (req.kind === "labels") path = ["select", "logsql", "field_names"];
  else if (req.kind === "label-values") {
    path = ["select", "logsql", "field_values"];
    params["field"] = req.label as string;
    params["limit"] = plusOne(ctx);
  } else {
    path = ["select", "logsql", "streams"];
    params["limit"] = plusOne(ctx);
  }
  const doc = await getJson(ctx, path, params);
  if (!isObj(doc) || !Array.isArray(doc["values"])) throw bad(ctx.source, "no values list");
  const values = doc["values"];
  // field_values and streams were asked for limit + 1 (Q03); field_names returns the whole list.
  return {
    names: values.map(field("value")),
    more: req.kind !== "labels" && values.length > req.limit,
  };
};

const elasticsearch: Discoverer = async (ctx) => {
  const pattern = ctx.req.match ?? "*";
  if (ctx.req.kind === "logs") {
    const doc = await getJson(ctx, ["_resolve", "index", pattern], { expand_wildcards: "open" });
    if (!isObj(doc)) throw bad(ctx.source, "not a JSON object");
    const names = [...arr(doc["indices"]), ...arr(doc["aliases"]), ...arr(doc["data_streams"])].map(
      field("name"),
    );
    return { names, more: false };
  }
  const doc = await getJson(ctx, [pattern, "_field_caps"], {
    fields: "*",
    ignore_unavailable: "true",
    allow_no_indices: "true",
  });
  const fields = isObj(doc) ? doc["fields"] : undefined;
  if (!isObj(fields)) throw bad(ctx.source, "no fields object");
  const names: string[] = [];
  for (const name of Object.keys(fields)) {
    const types = fields[name];
    // A leading "_" is the metadata convention (OpenSearch lists `_doc_count` as a plain long, with no flag).
    if (!isObj(types) || name.startsWith("_")) continue;
    // Metadata fields (_id, _index, ...; OpenSearch has no metadata_field flag, their type starts with "_") and object
    // parents are not queryable leaf fields.
    const leaf = Object.values(types).some((t) => {
      if (!isObj(t) || t["metadata_field"] === true) return false;
      const ty = t["type"];
      return typeof ty === "string" && !ty.startsWith("_") && ty !== "object" && ty !== "nested";
    });
    if (leaf) names.push(name);
  }
  return { names, more: false };
};

/** A legacy Jaeger 200 may carry `{"data":null,"errors":[...]}`. */
function jaegerData(ctx: Ctx, doc: unknown): unknown[] {
  if (!isObj(doc)) throw bad(ctx.source, "not a JSON object");
  const data = doc["data"];
  if (
    (data === null || data === undefined) &&
    Array.isArray(doc["errors"]) &&
    doc["errors"].length > 0
  ) {
    throw backendError(ctx.source, backendMessage(JSON.stringify(doc)));
  }
  return arr(data);
}

const jaeger: Discoverer = async (ctx) => {
  const api = await detectApi(ctx.source, ctx.http, ctx.signal);
  if (ctx.req.kind === "services") {
    if (api === "v3") {
      const doc = await getJson(ctx, ["api", "v3", "services"]);
      if (!isObj(doc) || !Array.isArray(doc["services"])) throw bad(ctx.source, "no services list");
      return { names: doc["services"], more: false };
    }
    return { names: jaegerData(ctx, await getJson(ctx, ["api", "services"])), more: false };
  }
  const service = ctx.req.service as string;
  if (api === "v3") {
    const doc = await getJson(ctx, ["api", "v3", "operations"], { service });
    if (!isObj(doc)) throw bad(ctx.source, "not a JSON object");
    return { names: arr(doc["operations"]).map(field("name")), more: false };
  }
  const data = jaegerData(ctx, await getJson(ctx, ["api", "services", service, "operations"]));
  return { names: data.map((d) => (isObj(d) ? d["name"] : d)), more: false };
};

/** TraceQL string literal. */
const traceqlString = (s: string): string =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const tempo: Discoverer = async (ctx) => {
  const { req } = ctx;
  const { start, end } = rangeSeconds({ ...req.range, stepMs: 1 });
  const params: Record<string, string> = { start, end, limit: plusOne(ctx) };
  if (req.match !== undefined) params["q"] = req.match;
  if (req.kind === "labels") {
    const doc = await getJson(ctx, ["api", "v2", "search", "tags"], params);
    if (!isObj(doc) || !Array.isArray(doc["scopes"])) throw bad(ctx.source, "no scopes list");
    const names: unknown[] = [];
    let more = false;
    for (const scope of doc["scopes"]) {
      if (!isObj(scope) || typeof scope["name"] !== "string") continue;
      const tags = arr(scope["tags"]);
      if (tags.length > req.limit) more = true;
      const prefix = scope["name"] === "intrinsic" ? "" : `${scope["name"]}.`;
      for (const t of tags) if (typeof t === "string") names.push(`${prefix}${t}`);
    }
    return { names, more };
  }
  let tag: string;
  if (req.kind === "services") tag = "resource.service.name";
  else if (req.kind === "operations") {
    tag = "name";
    if (req.service !== undefined)
      params["q"] = `{resource.service.name=${traceqlString(req.service)}}`;
  } else tag = req.label as string;
  const doc = await getJson(ctx, ["api", "v2", "search", "tag", tag, "values"], params);
  if (!isObj(doc) || !Array.isArray(doc["tagValues"])) throw bad(ctx.source, "no tagValues list");
  return {
    names: doc["tagValues"].map(field("value")),
    more: doc["tagValues"].length > req.limit, // asked for limit + 1 (Q03)
  };
};

const zipkin: Discoverer = async (ctx) => {
  const doc =
    ctx.req.kind === "services"
      ? await getJson(ctx, ["api", "v2", "services"])
      : await getJson(ctx, ["api", "v2", "spans"], { serviceName: ctx.req.service as string });
  if (!Array.isArray(doc)) throw bad(ctx.source, "not a JSON list");
  return { names: doc, more: false };
};

const PYRO = "querier.v1.QuerierService";

/** The length-delimited field-1 entries of a protobuf message (ProfileTypesResponse, LabelNames/ValuesResponse). */
function protoField1(body: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  const r = protoReader(body);
  for (let f = r.next(); f !== null; f = r.next()) {
    if (f.field === 1 && f.value instanceof Uint8Array) out.push(f.value);
  }
  return out;
}

const pyroscope: Discoverer = async (ctx) => {
  const { req } = ctx;
  const start = BigInt(Math.round(req.range.fromMs));
  const end = BigInt(Math.round(req.range.toMs));
  const matchers = req.match !== undefined ? [req.match] : [];
  let method: string;
  let fields: Array<{ field: number; value: string | bigint }>;
  if (req.kind === "profile-types") {
    method = "ProfileTypes";
    fields = [
      { field: 1, value: start },
      { field: 2, value: end },
    ];
  } else if (req.kind === "labels") {
    method = "LabelNames";
    fields = [
      ...matchers.map((m) => ({ field: 1, value: m })),
      { field: 2, value: start },
      { field: 3, value: end },
    ];
  } else {
    method = "LabelValues";
    fields = [
      { field: 1, value: req.label as string },
      ...matchers.map((m) => ({ field: 2, value: m })),
      { field: 3, value: start },
      { field: 4, value: end },
    ];
  }
  const res = await send(ctx, {
    method: "POST",
    path: [PYRO, method],
    body: protoWrite(fields),
    headers: { accept: "application/proto", "content-type": "application/proto" },
  });
  const dec = new TextDecoder("utf-8");
  const entries = protoField1(res.body);
  if (req.kind !== "profile-types")
    return { names: entries.map((b) => dec.decode(b)), more: false };
  // ProfileType { string ID = 1; ... }: the ID is what a query names.
  const names: unknown[] = [];
  for (const msg of entries) names.push(protoField1(msg).map((b) => dec.decode(b))[0]);
  return { names, more: false };
};

const pprofHttp: Discoverer = () => Promise.resolve({ names: PPROF_PROFILES, more: false });

const DISCOVERERS: Record<ConnectorType, Discoverer> = {
  prometheus,
  loki,
  victorialogs,
  elasticsearch,
  jaeger,
  tempo,
  zipkin,
  pyroscope,
  "pprof-http": pprofHttp,
};

/** Runs one discovery against a resolved source. Throws only FetchError (scrubbed). */
export async function discover(
  source: ResolvedSource,
  http: HttpClient,
  req: DiscoverRequest,
  signal: AbortSignal,
): Promise<DiscoverResult> {
  const problem = checkDiscoverRequest(source.type, req);
  if (problem !== undefined) throw fetchError(source, "F_QUERY", `${source.name}: ${problem}`);
  const timeoutMs = source.limits.timeoutMs * DISCOVER_DEADLINE_FACTOR;
  const ac = new AbortController();
  let expired = false;
  const timer = setTimeout(
    () => {
      expired = true;
      ac.abort();
    },
    Math.min(timeoutMs, MAX_TIMER_MS),
  );
  const onAbort = (): void => ac.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) ac.abort();
  try {
    // Every request of the discovery, the Jaeger API detection included, reads at most DISCOVER_MAX_RESPONSE_BYTES (Q02).
    const capped: HttpClient = {
      request: (r, s) =>
        http.request(
          {
            ...r,
            maxBytes: Math.min(
              r.maxBytes ?? DISCOVER_MAX_RESPONSE_BYTES,
              DISCOVER_MAX_RESPONSE_BYTES,
            ),
          },
          s,
        ),
    };
    const raw = await DISCOVERERS[source.type]({ source, http: capped, req, signal: ac.signal });
    return finishNames(source, raw, req.limit);
  } catch (e) {
    if (expired && !(isFetchError(e) && e.code === "F_TIMEOUT")) {
      throw fetchError(
        source,
        "F_TIMEOUT",
        `${source.name}: discovery did not finish within ${timeoutMs} ms`,
      );
    }
    throw isFetchError(e) ? rescrub(source, e) : wrapAdapterError(source, e);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** Resolves `name` from `config` (D-140 allowlist, plain-http rule, headers and auth, as `fetch` does) and runs one
 *  discovery. Throws FetchError (F_*), or MiravizError E_SOURCES_CONFIG from resolveSource. */
export async function discoverSource(
  opts: { config: SourcesConfig; env: Record<string, string>; http?: SharedHttp },
  name: string,
  req: DiscoverRequest,
  signal: AbortSignal,
): Promise<DiscoverResult> {
  const def = Object.hasOwn(opts.config.sources, name) ? opts.config.sources[name] : undefined;
  if (def === undefined) throw preSourceError("F_QUERY", `unknown source "${name}"`);
  const source = resolveSource(name, def, opts.env);
  const shared = opts.http ?? createSharedHttp();
  return discover(source, shared.client(source), req, signal);
}
