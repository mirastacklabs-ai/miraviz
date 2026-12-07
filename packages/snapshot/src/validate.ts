// contracts §7: structural validation of a parsed snapshot, field by field (types, enums, required keys).
// Records keyed by untrusted strings (labels, attrs) are rebuilt with nullProtoRecord.
import {
  MAX_MS,
  MiravizError,
  canonicalJson,
  checkQueryShape,
  nullProtoRecord,
  parseJsonStrict,
} from "@miraviz/core";
import type {
  AttrValue,
  ConnectorType,
  FormatId,
  LimitName,
  LogEntry,
  MetricSeries,
  ProfileSample,
  QueryObject,
  ResolvedRangeJson,
  SerializedDataset,
  SerializedSpan,
  SnapshotFile,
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
];
const METRIC_TYPES = ["counter", "gauge", "histogram", "summary", "unknown"] as const;
const SPAN_STATUS = ["ok", "error", "unset"] as const;
const PROFILE_UNITS = ["cpu-ns", "bytes", "count"] as const;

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
    return {
      limit: oneOf(ho["limit"], at(hp, "limit"), LIMITS),
      max: num(ho["max"], at(hp, "max")),
    };
  });
  if (truncated !== hits.length > 0)
    fail(p, "truncated must be true exactly when hits is not empty");
  return { truncated, hits };
}

function metricSeries(v: unknown, p: string): MetricSeries {
  const o = obj(v, p, ["labels", "points"]);
  const points = arr(o["points"], at(p, "points")).map((pt, i) => {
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
  return {
    traceId: hex("traceId"),
    spanId: hex("spanId"),
    ...(o["parentId"] !== undefined ? { parentId: hex("parentId") } : {}),
    name: str(o["name"], at(p, "name")),
    service: str(o["service"], at(p, "service")),
    startNs: dec("startNs"),
    endNs: dec("endNs"),
    status: oneOf(o["status"], at(p, "status"), SPAN_STATUS),
    attrs: record(o["attrs"], at(p, "attrs"), attrValue),
  };
}

function sample(v: unknown, p: string): ProfileSample {
  const o = obj(v, p, ["stack", "value"]);
  return {
    stack: arr(o["stack"], at(p, "stack")).map((f, i) => str(f, at(at(p, "stack"), i))),
    value: num(o["value"], at(p, "value")),
  };
}

function data(v: unknown, p: string): SerializedDataset {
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
      return {
        kind,
        series: arr(o["series"], at(p, "series")).map((s, i) =>
          metricSeries(s, at(at(p, "series"), i)),
        ),
        meta: {
          type: oneOf(m["type"], at(mp, "type"), METRIC_TYPES),
          ...(m["unit"] !== undefined ? { unit: str(m["unit"], at(mp, "unit"), 32) } : {}),
          ...(m["step"] !== undefined ? { step: num(m["step"], at(mp, "step")) } : {}),
        },
        truncation: truncation(o["truncation"], at(p, "truncation")),
      };
    }
    case "log": {
      const o = obj(v, p, ["kind", "entries", "truncation"]);
      return {
        kind,
        entries: arr(o["entries"], at(p, "entries")).map((e, i) =>
          logEntry(e, at(at(p, "entries"), i)),
        ),
        truncation: truncation(o["truncation"], at(p, "truncation")),
      };
    }
    case "trace": {
      const o = obj(v, p, ["kind", "spans", "truncation"]);
      return {
        kind,
        spans: arr(o["spans"], at(p, "spans")).map((s, i) => span(s, at(at(p, "spans"), i))),
        truncation: truncation(o["truncation"], at(p, "truncation")),
      };
    }
    case "profile": {
      const o = obj(v, p, ["kind", "samples", "unit", "truncation"]);
      return {
        kind,
        samples: arr(o["samples"], at(p, "samples")).map((s, i) =>
          sample(s, at(at(p, "samples"), i)),
        ),
        unit: oneOf(o["unit"], at(p, "unit"), PROFILE_UNITS),
        truncation: truncation(o["truncation"], at(p, "truncation")),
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

/** Throws `Bad` (internal); callers convert it to E_PARSE. */
function snapshot(v: unknown): SnapshotFile {
  const o = obj(v, "", ["miravizSnapshot", "miravizVersion", "spec", "provenance", "data"]);
  if (o["miravizSnapshot"] !== 1)
    fail("/miravizSnapshot", "unsupported snapshot format version (expected 1)");
  const sp = obj(o["spec"], "/spec", ["file", "dataId"]);
  const dataId = str(sp["dataId"], "/spec/dataId", 48, 1);
  if (!ID.test(dataId)) fail("/spec/dataId", "must be a kebab-case id");
  const prov = provenance(o["provenance"], "/provenance");
  const d = data(o["data"], "/data");
  if (!KINDS_OF_CONNECTOR[prov.connector].includes(d.kind)) {
    fail("/provenance/connector", `${prov.connector} does not produce ${d.kind} data`);
  }
  if (KIND_OF_FORMAT[prov.format] !== d.kind) {
    fail("/provenance/format", `${prov.format} does not produce ${d.kind} data`);
  }
  return {
    miravizSnapshot: 1,
    miravizVersion: str(o["miravizVersion"], "/miravizVersion", 64, 1),
    spec: { file: str(sp["file"], "/spec/file", 1024, 1), dataId },
    provenance: prov,
    data: d,
  };
}

/** Parses and checks snapshot bytes. Throws E_PARSE whose message is the bare detail (callers add the file and
 *  format), with `pointer` set. */
export function parseSnapshotBytes(bytes: Uint8Array): SnapshotFile {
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
    return snapshot(parsed.value);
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
