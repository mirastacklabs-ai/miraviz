// contracts §5.1.2 zipkin-v2: JSON `Span[]` (one trace or a flat list) or `Span[][]` (`GET /api/v2/traces`).
import { streamJsonArray } from "@miraviz/core";
import type {
  Adapter,
  AttrValue,
  DetectInput,
  ParseOptions,
  ParsedDataset,
  Span,
} from "@miraviz/core";
import {
  TraceCollector,
  attrRecord,
  headText,
  isObject,
  microsToNs,
  normalizeId,
  parseFail,
  scanObject,
  skipWs,
} from "./trace-common.js";

const FORMAT = "zipkin-v2";

function detect(input: DetectInput): boolean {
  try {
    const { t, at } = headText(input.head);
    if (t.charAt(at) !== "[") return false;
    let first = skipWs(t, at + 1);
    if (t.charAt(first) === "[") first = skipWs(t, first + 1);
    if (t.charAt(first) !== "{") return false;
    const keys = scanObject(t, first);
    return keys.has("traceId") && keys.has("localEndpoint");
  } catch {
    return false;
  }
}

/** Reads and validates one span; returns false (after counting it) when it has no timestamp (D-189). */
function readSpan(s: unknown, out: TraceCollector): boolean {
  if (!isObject(s)) throw parseFail(FORMAT, "a span is not an object");
  const noTimestamp = s["timestamp"] === undefined || s["timestamp"] === null;
  const startNs = noTimestamp ? 0n : microsToNs(s["timestamp"], "timestamp", FORMAT);
  const duration = s["duration"] === undefined ? 0n : microsToNs(s["duration"], "duration", FORMAT);
  const endpoint = s["localEndpoint"];
  const service =
    isObject(endpoint) && typeof endpoint["serviceName"] === "string"
      ? endpoint["serviceName"]
      : "";
  let error = false;
  const attrs: Array<[string, AttrValue]> = [];
  if (isObject(s["tags"])) {
    for (const [k, v] of Object.entries(s["tags"])) {
      if (k === "error") {
        error = true; // any `error` tag marks the span; consumed as the status
        continue;
      }
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean")
        attrs.push([k, v]);
    }
  }
  const span: Span = {
    traceId: normalizeId(s["traceId"], 32, "traceId", FORMAT, true),
    spanId: normalizeId(s["id"], 16, "id", FORMAT, true),
    name: typeof s["name"] === "string" ? s["name"] : "",
    service,
    startNs,
    endNs: startNs + duration,
    status: error ? "error" : "unset",
    attrs: attrRecord(attrs),
  };
  const parent = s["parentId"];
  if (parent !== undefined && parent !== null && typeof parent !== "string") {
    throw parseFail(FORMAT, "parentId is not a string");
  }
  if (typeof parent === "string" && parent !== "") {
    span.parentId = normalizeId(parent, 16, "parentId", FORMAT, true);
  }
  if (noTimestamp) {
    out.skip(); // fully validated above; not kept
    return false;
  }
  out.add(span);
  return true;
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new TraceCollector(opts.limits);
  let seen = 0;
  let kept = 0;
  for await (const ev of streamJsonArray(input, [[]], { maxBytes: opts.maxBytes })) {
    if (ev.path.length !== 1) throw parseFail(FORMAT, "top level is not an array");
    for (const s of Array.isArray(ev.value) ? ev.value : [ev.value]) {
      seen++;
      if (readSpan(s, out)) kept++;
    }
  }
  if (seen > 0 && kept === 0) throw parseFail(FORMAT, "no span has a timestamp");
  return { dataset: out.finish(), format: FORMAT };
}

export const zipkinV2: Adapter = { format: FORMAT, kind: "trace", detect, parse };
