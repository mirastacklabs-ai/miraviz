// contracts §7: structural validation of a parsed snapshot, field by field (types, enums, required keys).
// Records keyed by untrusted strings (labels, attrs) are rebuilt with nullProtoRecord.
import {
  MAX_MS,
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  MiravizError,
  SAMPLE_FRAME_COST,
  SNAPSHOT_MAX_NAME_UNITS,
  canonicalJson,
  checkQueryShape,
  nullProtoRecord,
  parseJsonStrict,
} from "@miraviz/core";
import type {
  AttrValue,
  ConnectorType,
  FetchLimits,
  FormatId,
  LimitName,
  LogEntry,
  MetricSeries,
  ProfileSample,
  QueryObject,
  ResolvedRangeJson,
  SerializedDataset,
  SerializedProfileData,
  SerializedSpan,
  SnapshotFile,
  SnapshotFormatVersion,
  SourceProvenance,
  Truncation,
} from "@miraviz/core";

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const HEX = /^[0-9a-f]{1,64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const QUERY_MAX_BYTES = 65536;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const CONNECTORS: readonly ConnectorType[] = [
  "prometheus",
  "loki",
  "victorialogs",
  "elasticsearch",
  "jaeger",
  "tempo",
  "zipkin",
  "pyroscope",
  "pprof-http",
];
const FORMATS: readonly FormatId[] = [
  "prometheus-matrix",
  "vm-export",
  "csv",
  "otlp-metrics",
  "loki-streams",
  "es-search",
  "ndjson-logs",
  "otlp-logs",
  "otlp-traces",
  "jaeger",
  "zipkin-v2",
  "pprof",
  "collapsed",
  "speedscope",
  "cpuprofile",
  "miraviz-snapshot",
];
const LIMITS: readonly LimitName[] = [
  "maxSeries",
  "maxPointsPerSeries",
  "maxLogLines",
  "maxSpansPerTrace",
  "maxTracesPerSearch",
  "maxStackDepth",
  "maxFrameNameLength",
  "spansWithoutTimestamp",
];
const METRIC_TYPES = ["counter", "gauge", "histogram", "summary", "unknown"] as const;
const SPAN_STATUS = ["ok", "error", "unset"] as const;
const PROFILE_UNITS = ["cpu-ns", "bytes", "count"] as const;

/** A2-Q01 (D-145): the adapters' bounds for a snapshot read as a FILE data entry. `@miraviz/adapters` builds it from
 *  `ParseOptions.limits` and its profile helpers (this package may not import adapters, contracts §1.2), so nothing is
 *  duplicated. Each cap applies before the allocation it limits (arrays are cut before their elements are validated
 *  and copied) and is flagged in `truncation` as the adapters flag it. Snapshots under `.miraviz/` (source entries)
 *  are read without bounds: fetch wrote them within the source's limits. */
export interface SnapshotBounds {
  limits: Readonly<
    Pick<
      FetchLimits,
      "maxSeries" | "maxPointsPerSeries" | "maxLogLines" | "maxSpansPerTrace" | "maxTracesPerSearch"
    >
  >;
  /** Root-most frames kept per stack (MAX_STACK_DEPTH). */
  maxStackDepth: number;
  /** Frame budget of one profile (MAX_TOTAL_FRAMES); each kept sample costs its kept length + sampleFrameCost. */
  maxTotalFrames: number;
  sampleFrameCost: number;
  /** The adapters' frame-name cut (MAX_FRAME_NAME code points plus "…"). */
  cutFrameName: (name: string) => string;
  /** The adapters' profile truncation for a depth and/or name cut. */
  profileTruncation: (depthCut: boolean, nameCut: boolean) => Truncation;
}

/** Union of truncations by limit name (the first max of a name is kept), sorted by limit name, as the adapters do. */
function mergeTruncation(own: Truncation, added: Truncation["hits"]): Truncation {
  if (added.length === 0) return own;
  const byLimit = new Map<LimitName, number>();
  for (const h of [...own.hits, ...added]) if (!byLimit.has(h.limit)) byLimit.set(h.limit, h.max);
  const hits = [...byLimit.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([limit, max]) => ({ limit, max }));
  return { truncated: true, hits };
}

type Obj = Record<string, unknown>;

class Bad extends Error {
  constructor(
    readonly pointer: string,
    detail: string,
  ) {
    super(detail);
  }
}

const at = (p: string, k: string | number): string =>
  `${p}/${String(k).replace(/~/g, "~0").replace(/\//g, "~1")}`;
const fail = (p: string, detail: string): never => {
  throw new Bad(p, detail);
};

function obj(
  v: unknown,
  p: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return fail(p, "must be an object");
  const o = v as Obj;
  for (const k of required) if (!Object.hasOwn(o, k)) fail(p, `missing key "${k}"`);
  for (const k of Object.keys(o)) {
    if (!required.includes(k) && !optional.includes(k)) fail(p, `unknown key "${k}"`);
  }
  return o;
}
function str(v: unknown, p: string, max = 1_000_000, min = 0): string {
  if (typeof v !== "string") return fail(p, "must be a string");
  if (v.length < min || v.length > max) return fail(p, `length must be ${min}..${max}`);
  return v;
}
function num(v: unknown, p: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fail(p, "must be a finite number");
  return v;
}
function int(v: unknown, p: string): number {
  const n = num(v, p);
  if (!Number.isInteger(n)) fail(p, "must be an integer");
  return n;
}
/** Epoch ms: an integer within Date's range (the shared MAX_MS bound). */
function ts(v: unknown, p: string): number {
  const n = int(v, p);
  if (Math.abs(n) > MAX_MS) fail(p, "is outside the supported time range");
  return n;
}
function bool(v: unknown, p: string): boolean {
  if (typeof v !== "boolean") return fail(p, "must be a boolean");
  return v;
}
function oneOf<T extends string>(v: unknown, p: string, allowed: readonly T[]): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    return fail(p, `must be one of ${allowed.join(", ")}`);
  }
  return v as T;
}
function arr(v: unknown, p: string): unknown[] {
  if (!Array.isArray(v)) return fail(p, "must be an array");
  return v;
}

function record<V>(v: unknown, p: string, each: (x: unknown, p: string) => V): Record<string, V> {
  const o = obj(v, p, [], Object.keys((v ?? {}) as Obj));
  return nullProtoRecord(Object.keys(o).map((k): [string, V] => [k, each(o[k], at(p, k))]));
}

const labelValue = (x: unknown, p: string): string => str(x, p);
function attrValue(x: unknown, p: string): AttrValue {
  if (typeof x === "string") return x;
  if (typeof x === "boolean") return x;
  return num(x, p);
}

function truncation(v: unknown, p: string): Truncation {
  const o = obj(v, p, ["truncated", "hits"]);
  const truncated = bool(o["truncated"], at(p, "truncated"));
  const hits = arr(o["hits"], at(p, "hits")).map((h, i) => {
    const hp = at(at(p, "hits"), i);
    const ho = obj(h, hp, ["limit", "max"]);
    const max = int(ho["max"], at(hp, "max"));
    if (max < 1) fail(at(hp, "max"), "must be at least 1");
    return { limit: oneOf(ho["limit"], at(hp, "limit"), LIMITS), max };
  });
  if (truncated !== hits.length > 0)
    fail(p, "truncated must be true exactly when hits is not empty");
  return { truncated, hits };
}

function metricSeries(v: unknown, p: string, maxPoints: number, cut: () => void): MetricSeries {
  const o = obj(v, p, ["labels", "points"]);
  const raw = arr(o["points"], at(p, "points"));
  // The latest points are kept (a snapshot's points are in time order), as the adapters keep the latest.
  const skip = raw.length > maxPoints ? raw.length - maxPoints : 0;
  if (skip > 0) cut();
  const points = raw.slice(skip).map((pt, k) => {
    const i = k + skip;
    const pp = at(at(p, "points"), i);
    const a = arr(pt, pp);
    if (a.length !== 2) fail(pp, "must be [tsMs, value]");
    const value = a[1] === null ? null : num(a[1], at(pp, 1));
    return [ts(a[0], at(pp, 0)), value] as [number, number | null];
  });
  return { labels: record(o["labels"], at(p, "labels"), labelValue), points };
}

function logEntry(v: unknown, p: string): LogEntry {
  const o = obj(v, p, ["ts", "labels", "message"], ["level"]);
  return {
    ts: ts(o["ts"], at(p, "ts")),
    ...(o["level"] !== undefined ? { level: str(o["level"], at(p, "level")) } : {}),
    labels: record(o["labels"], at(p, "labels"), labelValue),
    message: str(o["message"], at(p, "message")),
  };
}

function span(v: unknown, p: string): SerializedSpan {
  const o = obj(
    v,
    p,
    ["traceId", "spanId", "name", "service", "startNs", "endNs", "status", "attrs"],
    ["parentId"],
  );
  const hex = (k: string): string => {
    const s = str(o[k], at(p, k));
    if (!HEX.test(s)) fail(at(p, k), "must be lowercase hex");
    return s;
  };
  const dec = (k: string): string => {
    const s = str(o[k], at(p, k), 40);
    if (!DECIMAL.test(s)) fail(at(p, k), "must be a decimal integer string");
    return s;
  };
  const startNs = dec("startNs");
  const endNs = dec("endNs");
  if (BigInt(endNs) < BigInt(startNs)) fail(at(p, "endNs"), "must not be before startNs");
  return {
    traceId: hex("traceId"),
    spanId: hex("spanId"),
    ...(o["parentId"] !== undefined ? { parentId: hex("parentId") } : {}),
    name: str(o["name"], at(p, "name")),
    service: str(o["service"], at(p, "service")),
    startNs,
    endNs,
    status: oneOf(o["status"], at(p, "status"), SPAN_STATUS),
    attrs: record(o["attrs"], at(p, "attrs"), attrValue),
  };
}

interface ProfileCuts {
  depth: boolean;
  name: boolean;
}

/** One sample. With bounds, the stack is cut to its root-most `maxStackDepth` frames before its frames are read, and
 *  every frame name goes through `cutFrameName`. */
function sample(
  v: unknown,
  p: string,
  b: SnapshotBounds | undefined,
  cuts: ProfileCuts,
): ProfileSample {
  const o = obj(v, p, ["stack", "value"]);
  let raw = arr(o["stack"], at(p, "stack"));
  if (b !== undefined && raw.length > b.maxStackDepth) {
    raw = raw.slice(0, b.maxStackDepth);
    cuts.depth = true;
  }
  const stack = raw.map((f, i) => {
    const name = str(f, at(at(p, "stack"), i));
    if (b === undefined) return name;
    const c = b.cutFrameName(name);
    if (c !== name) cuts.name = true;
    return c;
  });
  const value = num(o["value"], at(p, "value"));
  if (value < 0) fail(at(p, "value"), "must not be negative");
  return { stack, value };
}

/** Profile samples under the frame budget: a sample whose kept stack (+ sampleFrameCost) does not fit is dropped with
 *  every later one (flagged maxStackDepth), before its stack is copied. */
function samples(
  v: unknown,
  p: string,
  b: SnapshotBounds | undefined,
  cuts: ProfileCuts,
): ProfileSample[] {
  const raw = arr(v, p);
  if (b === undefined) return raw.map((s, i) => sample(s, at(p, i), undefined, cuts));
  const out: ProfileSample[] = [];
  let budget = b.maxTotalFrames;
  for (let i = 0; i < raw.length; i++) {
    const st = (raw[i] as { stack?: unknown } | null)?.stack;
    const len = Array.isArray(st) ? Math.min(st.length, b.maxStackDepth) : 0;
    if (len + b.sampleFrameCost > budget) {
      cuts.depth = true;
      break;
    }
    budget -= len + b.sampleFrameCost;
    out.push(sample(raw[i], at(p, i), b, cuts));
  }
  return out;
}

/** D-184 hard bounds on a version-2 profile, on every read path. */
const MAX_V2_STACKS = Math.floor(MAX_TOTAL_FRAMES / SAMPLE_FRAME_COST);
const MAX_V2_SAMPLES = MAX_V2_STACKS;

/** A version-2 profile (D-184): names, then stacks (each charged before its elements are read), then samples (each
 *  charged by its stack's length, the expansion bound), then every entry must be used, in first-seen order. */
function indexedProfile(
  o: Obj,
  p: string,
  b: SnapshotBounds | undefined,
  cuts: ProfileCuts,
): Pick<SerializedProfileData, "names" | "stacks" | "samples"> {
  const np = at(p, "names");
  const rawNames = arr(o["names"], np);
  if (rawNames.length > MAX_TOTAL_FRAMES) fail(np, `has more than ${MAX_TOTAL_FRAMES} entries`);
  const seenNames = new Set<string>();
  const names = rawNames.map((n, i) => {
    const name = str(n, at(np, i), SNAPSHOT_MAX_NAME_UNITS);
    if (seenNames.has(name)) fail(at(np, i), "repeats an earlier name");
    seenNames.add(name);
    if (b === undefined) return name;
    const c = b.cutFrameName(name);
    if (c !== name) cuts.name = true;
    return c;
  });
  const sp = at(p, "stacks");
  const rawStacks = arr(o["stacks"], sp);
  if (rawStacks.length > MAX_V2_STACKS) fail(sp, `has more than ${MAX_V2_STACKS} entries`);
  let budget = MAX_TOTAL_FRAMES;
  let nextName = 0;
  const lens: number[] = [];
  const seenStacks = new Set<string>();
  const stacks = rawStacks.map((st, i) => {
    const stp = at(sp, i);
    const a = arr(st, stp);
    if (a.length > MAX_STACK_DEPTH) fail(stp, `has more than ${MAX_STACK_DEPTH} entries`);
    if (a.length + SAMPLE_FRAME_COST > budget) fail(stp, "exceeds the profile frame budget");
    budget -= a.length + SAMPLE_FRAME_COST;
    lens.push(a.length);
    const ids = a.map((k, j) => {
      const kp = at(stp, j);
      const n = int(k, kp);
      if (Object.is(n, -0)) fail(kp, "must be written as 0");
      if (n < 0 || n >= names.length) fail(kp, "is not a valid name index");
      if (n > nextName) fail(kp, "is out of first-seen order");
      if (n === nextName) nextName++;
      return n;
    });
    const key = ids.join(",");
    if (seenStacks.has(key)) fail(stp, "repeats an earlier stack");
    seenStacks.add(key);
    return ids;
  });
  if (nextName !== names.length) fail(np, `entry ${nextName} is not used by any stack`);
  const mp = at(p, "samples");
  const rawSamples = arr(o["samples"], mp);
  if (rawSamples.length > MAX_V2_SAMPLES) fail(mp, `has more than ${MAX_V2_SAMPLES} entries`);
  let sampleBudget = MAX_TOTAL_FRAMES;
  let nextStack = 0;
  const samples = rawSamples.map((s, i) => {
    const smp = at(mp, i);
    const so = obj(s, smp, ["stack", "value"]);
    const kp = at(smp, "stack");
    const k = int(so["stack"], kp);
    if (Object.is(k, -0)) fail(kp, "must be written as 0");
    if (k < 0 || k >= stacks.length) fail(kp, "is not a valid stack index");
    if (k > nextStack) fail(kp, "is out of first-seen order");
    if (k === nextStack) nextStack++;
    const cost = (lens[k] as number) + SAMPLE_FRAME_COST;
    if (cost > sampleBudget) fail(smp, "exceeds the profile frame budget");
    sampleBudget -= cost;
    const value = num(so["value"], at(smp, "value"));
    if (value < 0) fail(at(smp, "value"), "must not be negative");
    return { stack: k, value };
  });
  if (nextStack !== stacks.length) fail(sp, `entry ${nextStack} is not used by any sample`);
  return { names, stacks, samples };
}

/** Spans under the trace caps (first `maxTracesPerSearch` traces in file order, first `maxSpansPerTrace` spans of
 *  each): a span over a cap is skipped before it is validated or copied. */
function spans(
  v: unknown,
  p: string,
  b: SnapshotBounds | undefined,
  hits: Truncation["hits"],
): SerializedSpan[] {
  const raw = arr(v, p);
  if (b === undefined) return raw.map((s, i) => span(s, at(p, i)));
  const perTrace = new Map<string, number>();
  let traceCut = false;
  let spanCut = false;
  const out: SerializedSpan[] = [];
  for (let i = 0; i < raw.length; i++) {
    const id = (raw[i] as { traceId?: unknown } | null)?.traceId;
    if (typeof id === "string") {
      const seen = perTrace.get(id);
      if (seen === undefined && perTrace.size >= b.limits.maxTracesPerSearch) {
        traceCut = true;
        continue;
      }
      if (seen !== undefined && seen >= b.limits.maxSpansPerTrace) {
        spanCut = true;
        continue;
      }
      perTrace.set(id, (seen ?? 0) + 1);
    }
    out.push(span(raw[i], at(p, i)));
  }
  if (spanCut) hits.push({ limit: "maxSpansPerTrace", max: b.limits.maxSpansPerTrace });
  if (traceCut) hits.push({ limit: "maxTracesPerSearch", max: b.limits.maxTracesPerSearch });
  return out;
}

function data(
  v: unknown,
  p: string,
  b?: SnapshotBounds,
  version: SnapshotFormatVersion = 1,
): SerializedDataset {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return fail(p, "must be an object");
  const kind = oneOf((v as Obj)["kind"], at(p, "kind"), [
    "metric",
    "log",
    "trace",
    "profile",
  ] as const);
  switch (kind) {
    case "metric": {
      const o = obj(v, p, ["kind", "series", "meta", "truncation"]);
      const mp = at(p, "meta");
      const m = obj(o["meta"], mp, ["type"], ["unit", "step"]);
      const own = truncation(o["truncation"], at(p, "truncation"));
      const hits: Truncation["hits"] = [];
      let rawSeries = arr(o["series"], at(p, "series"));
      if (b !== undefined && rawSeries.length > b.limits.maxSeries) {
        rawSeries = rawSeries.slice(0, b.limits.maxSeries);
        hits.push({ limit: "maxSeries", max: b.limits.maxSeries });
      }
      let pointsCut = false;
      const maxPoints = b?.limits.maxPointsPerSeries ?? Number.POSITIVE_INFINITY;
      const series = rawSeries.map((s, i) =>
        metricSeries(s, at(at(p, "series"), i), maxPoints, () => (pointsCut = true)),
      );
      if (b !== undefined && pointsCut) {
        hits.push({ limit: "maxPointsPerSeries", max: b.limits.maxPointsPerSeries });
      }
      let step: number | undefined;
      if (m["step"] !== undefined) {
        step = num(m["step"], at(mp, "step"));
        if (step <= 0) fail(at(mp, "step"), "must be greater than 0");
      }
      return {
        kind,
        series,
        meta: {
          type: oneOf(m["type"], at(mp, "type"), METRIC_TYPES),
          ...(m["unit"] !== undefined ? { unit: str(m["unit"], at(mp, "unit"), 32) } : {}),
          ...(step !== undefined ? { step } : {}),
        },
        truncation: mergeTruncation(own, hits),
      };
    }
    case "log": {
      const o = obj(v, p, ["kind", "entries", "truncation"]);
      const own = truncation(o["truncation"], at(p, "truncation"));
      const hits: Truncation["hits"] = [];
      // A snapshot's entries are newest first: the first maxLogLines are the newest, as the adapters keep.
      let raw = arr(o["entries"], at(p, "entries"));
      if (b !== undefined && raw.length > b.limits.maxLogLines) {
        raw = raw.slice(0, b.limits.maxLogLines);
        hits.push({ limit: "maxLogLines", max: b.limits.maxLogLines });
      }
      return {
        kind,
        entries: raw.map((e, i) => logEntry(e, at(at(p, "entries"), i))),
        truncation: mergeTruncation(own, hits),
      };
    }
    case "trace": {
      const o = obj(v, p, ["kind", "spans", "truncation"]);
      const own = truncation(o["truncation"], at(p, "truncation"));
      const hits: Truncation["hits"] = [];
      const kept = spans(o["spans"], at(p, "spans"), b, hits);
      return { kind, spans: kept, truncation: mergeTruncation(own, hits) };
    }
    case "profile": {
      if (version === 2) {
        const o2 = obj(v, p, ["kind", "names", "stacks", "samples", "unit", "truncation"]);
        const own2 = truncation(o2["truncation"], at(p, "truncation"));
        const cuts2: ProfileCuts = { depth: false, name: false };
        const t = indexedProfile(o2, p, b, cuts2);
        const added2 = b !== undefined ? b.profileTruncation(false, cuts2.name).hits : [];
        return {
          kind,
          ...t,
          unit: oneOf(o2["unit"], at(p, "unit"), PROFILE_UNITS),
          truncation: mergeTruncation(own2, added2),
        };
      }
      const o = obj(v, p, ["kind", "samples", "unit", "truncation"]);
      const own = truncation(o["truncation"], at(p, "truncation"));
      const cuts: ProfileCuts = { depth: false, name: false };
      const kept = samples(o["samples"], at(p, "samples"), b, cuts);
      const added = b !== undefined ? b.profileTruncation(cuts.depth, cuts.name).hits : [];
      return {
        kind,
        samples: kept,
        unit: oneOf(o["unit"], at(p, "unit"), PROFILE_UNITS),
        truncation: mergeTruncation(own, added),
      };
    }
  }
}

function range(v: unknown, p: string): ResolvedRangeJson | null {
  if (v === null) return null;
  const o = obj(v, p, ["from", "to", "fromMs", "toMs", "stepMs"]);
  const fromMs = ts(o["fromMs"], at(p, "fromMs"));
  const toMs = ts(o["toMs"], at(p, "toMs"));
  if (fromMs >= toMs) fail(p, "fromMs must be less than toMs");
  const stepMs = int(o["stepMs"], at(p, "stepMs"));
  if (stepMs < 1) fail(at(p, "stepMs"), "must be at least 1");
  return {
    from: str(o["from"], at(p, "from"), 64, 1),
    to: str(o["to"], at(p, "to"), 64, 1),
    fromMs,
    toMs,
    stepMs,
  };
}

/** Deep copy of parsed JSON with every object rebuilt as a null-prototype record (`__proto__` stays plain data). */
function nullProtoClone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(nullProtoClone);
  if (typeof v === "object" && v !== null) {
    const o = v as Obj;
    return nullProtoRecord(Object.keys(o).map((k): [string, unknown] => [k, nullProtoClone(o[k])]));
  }
  return v;
}

/** D-86: loki and victorialogs hold log data (log queries) or metric data (LogQL/LogsQL metric queries, D-50). */
const KINDS_OF_CONNECTOR: Record<ConnectorType, readonly string[]> = {
  prometheus: ["metric"],
  loki: ["log", "metric"],
  victorialogs: ["log", "metric"],
  elasticsearch: ["log"],
  jaeger: ["trace"],
  tempo: ["trace"],
  zipkin: ["trace"],
  pyroscope: ["profile"],
  "pprof-http": ["profile"],
};
const KIND_OF_FORMAT: Record<string, string> = {
  "prometheus-matrix": "metric",
  "vm-export": "metric",
  csv: "metric",
  "otlp-metrics": "metric",
  "loki-streams": "log",
  "es-search": "log",
  "ndjson-logs": "log",
  "otlp-logs": "log",
  "otlp-traces": "trace",
  jaeger: "trace",
  "zipkin-v2": "trace",
  pprof: "profile",
  collapsed: "profile",
  speedscope: "profile",
  cpuprofile: "profile",
};

function provenance(v: unknown, p: string): SourceProvenance {
  const o = obj(
    v,
    p,
    ["type", "source", "connector", "query", "range", "fetchedAt", "format"],
    ["flavor"],
  );
  if (o["type"] !== "source") fail(at(p, "type"), 'must be "source"');
  const source = str(o["source"], at(p, "source"), 48, 1);
  if (!ID.test(source)) fail(at(p, "source"), "must be a kebab-case source name");
  const connector = oneOf(o["connector"], at(p, "connector"), CONNECTORS);
  const qp = at(p, "query");
  const query = obj(o["query"], qp, [], Object.keys((o["query"] ?? {}) as Obj));
  if (new TextEncoder().encode(canonicalJson(query)).byteLength > QUERY_MAX_BYTES) {
    fail(qp, `is larger than ${QUERY_MAX_BYTES / 1024} KiB`);
  }
  const issue = checkQueryShape(connector, query)[0];
  if (issue !== undefined) fail(`${qp}${issue.pointer}`, issue.message);
  const fetchedAt = str(o["fetchedAt"], at(p, "fetchedAt"), 32);
  if (!ISO_MS.test(fetchedAt))
    fail(at(p, "fetchedAt"), "must be an ISO-8601 UTC time with milliseconds");
  return {
    type: "source",
    source,
    connector,
    ...(o["flavor"] !== undefined ? { flavor: str(o["flavor"], at(p, "flavor"), 64, 1) } : {}),
    query: nullProtoClone(query) as unknown as QueryObject,
    range: range(o["range"], at(p, "range")),
    fetchedAt,
    format: oneOf(
      o["format"],
      at(p, "format"),
      FORMATS.filter((f) => f !== "miraviz-snapshot"),
    ),
  };
}

/** The E_PARSE message for a snapshot version above the newest supported one (D-184); see `snapshotSuggestion`. */
export const NEWER_VERSION_MESSAGE = "unsupported snapshot format version (expected 1 or 2)";

/** Throws `Bad` (internal); callers convert it to E_PARSE. */
function snapshot(v: unknown, b?: SnapshotBounds): SnapshotFile {
  // A newer version may add top-level keys: check the version before rejecting unknown keys (D-189).
  if (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.hasOwn(v, "miravizSnapshot")
  ) {
    const nv = (v as Obj)["miravizSnapshot"];
    if (Number.isInteger(nv) && (nv as number) > 2) fail("/miravizSnapshot", NEWER_VERSION_MESSAGE);
  }
  const o = obj(v, "", ["miravizSnapshot", "miravizVersion", "spec", "provenance", "data"]);
  const version = o["miravizSnapshot"];
  if (version !== 1 && version !== 2) {
    // Only an integer above the newest version means "written by a newer miraviz" (D-189); any other value is a
    // shape error and gets another message.
    if (Number.isInteger(version) && (version as number) > 2)
      fail("/miravizSnapshot", NEWER_VERSION_MESSAGE);
    fail("/miravizSnapshot", "miravizSnapshot must be the integer 1 or 2");
  }
  if (version === 2 && (o["data"] as { kind?: unknown } | null)?.kind !== "profile")
    fail("/miravizSnapshot", "format version 2 is only for profile data");
  const sp = obj(o["spec"], "/spec", ["file", "dataId"]);
  const dataId = str(sp["dataId"], "/spec/dataId", 48, 1);
  if (!ID.test(dataId)) fail("/spec/dataId", "must be a kebab-case id");
  const prov = provenance(o["provenance"], "/provenance");
  const d = data(o["data"], "/data", b, version as SnapshotFormatVersion);
  if (!KINDS_OF_CONNECTOR[prov.connector].includes(d.kind)) {
    fail("/provenance/connector", `${prov.connector} does not produce ${d.kind} data`);
  }
  if (KIND_OF_FORMAT[prov.format] !== d.kind) {
    fail("/provenance/format", `${prov.format} does not produce ${d.kind} data`);
  }
  return {
    miravizSnapshot: version as SnapshotFormatVersion,
    miravizVersion: str(o["miravizVersion"], "/miravizVersion", 64, 1),
    spec: { file: str(sp["file"], "/spec/file", 1024, 1), dataId },
    provenance: prov,
    data: d,
  };
}

/** Parses and checks snapshot bytes. Throws E_PARSE whose message is the bare detail (callers add the file and
 *  format), with `pointer` set. `bounds` (file data entries only, A2-Q01) caps the data as the adapters do. */
export function parseSnapshotBytes(bytes: Uint8Array, bounds?: SnapshotBounds): SnapshotFile {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new MiravizError("E_PARSE", "not valid UTF-8");
  }
  const parsed = parseJsonStrict(text);
  const first = parsed.issues[0];
  if (first !== undefined) {
    throw new MiravizError(
      "E_PARSE",
      first.kind === "duplicate"
        ? `duplicate key ${JSON.stringify(first.detail)} at ${first.line}:${first.col}`
        : `${first.detail} at ${first.line}:${first.col}`,
    );
  }
  try {
    return snapshot(parsed.value, bounds);
  } catch (e) {
    if (e instanceof Bad) {
      throw new MiravizError(
        "E_PARSE",
        `${e.pointer === "" ? "(root)" : e.pointer}: ${e.message}`,
        {
          pointer: e.pointer,
        },
      );
    }
    throw e;
  }
}
