// contracts §5.1.2 otlp-traces: OTLP/JSON `ExportTraceServiceRequest` (`resourceSpans`) and Tempo trace-by-id (`batches`).
import { canonicalJson, nullProtoRecord, streamJsonArray } from "@miraviz/core";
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
    return keys.has("resourceSpans") || keys.has("batches");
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

/** int64 arrives as a decimal string (or number): a number when exact, else the digits as a string. */
function intOf(raw: unknown): number | string {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : raw;
  }
  return String(raw);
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
  if (typeof raw === "string" && /^\d+$/.test(raw)) return BigInt(raw);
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
  if (scopes === undefined) return;
  if (!Array.isArray(scopes)) throw parseFail(FORMAT, "scopeSpans is not an array");
  for (const scope of scopes) {
    if (!isObject(scope)) throw parseFail(FORMAT, "a scopeSpans entry is not an object");
    const spans = scope["spans"];
    if (spans === undefined) continue;
    if (!Array.isArray(spans)) throw parseFail(FORMAT, "spans is not an array");
    for (const s of spans) {
      if (!isObject(s)) throw parseFail(FORMAT, "a span is not an object");
      const startNs = nanos(s["startTimeUnixNano"], "startTimeUnixNano");
      const endNs =
        s["endTimeUnixNano"] === undefined
          ? startNs
          : nanos(s["endTimeUnixNano"], "endTimeUnixNano");
      const parent = s["parentSpanId"];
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
  const stream = streamJsonArray(input, [["resourceSpans"], ["batches"]], {
    maxBytes: opts.maxBytes,
  });
  for await (const ev of stream) {
    if (ev.path.length === 0) throw parseFail(FORMAT, "top level is not an object");
    if (ev.path.length === 2) readBlock(ev.value, out);
  }
  return { dataset: out.finish(), format: FORMAT };
}

export const otlpTraces: Adapter = { format: FORMAT, kind: "trace", detect, parse };
