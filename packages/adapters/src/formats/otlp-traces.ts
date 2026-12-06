// contracts §5.1.2 otlp-traces: OTLP/JSON `ExportTraceServiceRequest` (`resourceSpans`), Tempo trace-by-id (`batches`),
// and the D-21 wrappers: Jaeger /api/v3 `{"result":{…}}` (one document or one per line), Tempo v2 `{"trace":{…}}`.
import { canonicalJson, nullProtoRecord } from "@miraviz/core";
import type {
  Adapter,
  AttrValue,
  DetectInput,
  ParseOptions,
  ParsedDataset,
  SpanStatus,
} from "@miraviz/core";
import {
  TraceCollector,
  attrRecord,
  forEachDocument,
  headText,
  isObject,
  normalizeId,
  parseFail,
  scanObject,
} from "./trace-common.js";

const FORMAT = "otlp-traces";

function detect(input: DetectInput): boolean {
  try {
    const { t, at } = headText(input.head);
    const keys = scanObject(t, at);
    const has = (k: Map<string, number>): boolean => k.has("resourceSpans") || k.has("batches");
    if (has(keys)) return true;
    for (const wrapper of ["result", "trace"]) {
      const idx = keys.get(wrapper);
      if (idx !== undefined && has(scanObject(t, idx))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** AnyValue → plain JSON value (arrays and kvlists nest). undefined for an empty AnyValue. */
function plain(v: unknown): unknown {
  if (!isObject(v)) return undefined;
  if (typeof v["stringValue"] === "string") return v["stringValue"];
  if ("boolValue" in v) return v["boolValue"] === true || v["boolValue"] === "true";
  if ("intValue" in v) return intOf(v["intValue"]);
  if (typeof v["doubleValue"] === "number" && Number.isFinite(v["doubleValue"]))
    return v["doubleValue"];
  if (typeof v["bytesValue"] === "string") return v["bytesValue"];
  const arr = v["arrayValue"];
  if (isObject(arr) && Array.isArray(arr["values"])) {
    return arr["values"].map((x) => plain(x) ?? null);
  }
  const kv = v["kvlistValue"];
  if (isObject(kv) && Array.isArray(kv["values"])) {
    const entries: Array<[string, unknown]> = [];
    for (const a of kv["values"]) {
      if (isObject(a) && typeof a["key"] === "string")
        entries.push([a["key"], plain(a["value"]) ?? null]);
    }
    return nullProtoRecord(entries);
  }
  return undefined;
}

/** int64 arrives as a decimal string (or number): a number when exact, else the digits as a string. Anything else
 *  is undefined (the attribute is dropped). */
function intOf(raw: unknown): number | string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw === 0 ? 0 : raw; // -0 → 0
  if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? (n === 0 ? 0 : n) : raw;
  }
  return undefined;
}

function attrValue(v: unknown): AttrValue | undefined {
  const p = plain(v);
  if (p === undefined) return undefined;
  if (typeof p === "string" || typeof p === "number" || typeof p === "boolean") return p;
  return canonicalJson(p); // arrays and maps are stored as canonical JSON strings (§2)
}

function attrsOf(list: unknown): Array<[string, AttrValue]> {
  const out: Array<[string, AttrValue]> = [];
  if (!Array.isArray(list)) return out;
  for (const a of list) {
    if (!isObject(a) || typeof a["key"] !== "string") continue;
    const v = attrValue(a["value"]);
    if (v !== undefined) out.push([a["key"], v]);
  }
  return out;
}

function nanos(raw: unknown, what: string): bigint {
  if (typeof raw === "string" && /^\d{1,20}$/.test(raw)) return BigInt(raw);
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  throw parseFail(FORMAT, `${what} is not a non-negative integer`);
}

function statusOf(status: unknown): SpanStatus {
  if (!isObject(status)) return "unset";
  const c = status["code"];
  if (c === 2 || c === "2" || c === "STATUS_CODE_ERROR") return "error";
  if (c === 1 || c === "1" || c === "STATUS_CODE_OK") return "ok";
  return "unset";
}

function serviceOf(resource: unknown): string {
  if (!isObject(resource)) return "";
  for (const [k, v] of attrsOf(resource["attributes"])) {
    if (k === "service.name") return typeof v === "string" ? v : String(v);
  }
  return "";
}

function readBlock(block: unknown, out: TraceCollector): void {
  if (!isObject(block)) throw parseFail(FORMAT, "a resource spans entry is not an object");
  const service = serviceOf(block["resource"]);
  const scopes = block["scopeSpans"];
  if (!Array.isArray(scopes)) throw parseFail(FORMAT, "scopeSpans is missing or not an array");
  for (const scope of scopes) {
    if (!isObject(scope)) throw parseFail(FORMAT, "a scopeSpans entry is not an object");
    const spans = scope["spans"];
    if (spans === undefined) continue;
    if (!Array.isArray(spans)) throw parseFail(FORMAT, "spans is not an array");
    for (const s of spans) {
      if (!isObject(s)) throw parseFail(FORMAT, "a span is not an object");
      const startNs = nanos(s["startTimeUnixNano"], "startTimeUnixNano");
      const rawEnd =
        s["endTimeUnixNano"] === undefined
          ? startNs
          : nanos(s["endTimeUnixNano"], "endTimeUnixNano");
      const endNs = rawEnd < startNs ? startNs : rawEnd; // an end before the start is a zero-length span
      const parent = s["parentSpanId"];
      if (parent !== undefined && parent !== null && typeof parent !== "string") {
        throw parseFail(FORMAT, "parentSpanId is not a string");
      }
      out.add({
        traceId: normalizeId(s["traceId"], 32, "traceId", FORMAT),
        spanId: normalizeId(s["spanId"], 16, "spanId", FORMAT),
        ...(typeof parent === "string" && parent !== ""
          ? { parentId: normalizeId(parent, 16, "parentSpanId", FORMAT) }
          : {}),
        name: typeof s["name"] === "string" ? s["name"] : "",
        service,
        startNs,
        endNs,
        status: statusOf(s["status"]),
        attrs: attrRecord(attrsOf(s["attributes"])),
      });
    }
  }
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new TraceCollector(opts.limits);
  await forEachDocument(
    input,
    {
      format: FORMAT,
      maxBytes: opts.maxBytes,
      multi: true,
      arrayPaths: [
        ["resourceSpans"],
        ["batches"],
        ["result", "resourceSpans"],
        ["result", "batches"],
        ["trace", "resourceSpans"],
        ["trace", "batches"],
      ],
    },
    (ev) => {
      if (ev.path.length === 0) throw parseFail(FORMAT, "top level is not an object");
      if (typeof ev.path[ev.path.length - 1] === "number") readBlock(ev.value, out);
    },
  );
  return { dataset: out.finish(), format: FORMAT };
}

export const otlpTraces: Adapter = { format: FORMAT, kind: "trace", detect, parse };
