// contracts §5.1.2 jaeger: legacy query API (`GET /api/traces`) and Jaeger UI export, both `{ "data": [trace…] }`.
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

const FORMAT = "jaeger";

function detect(input: DetectInput): boolean {
  try {
    const { t, at } = headText(input.head);
    const dataAt = scanObject(t, at).get("data");
    if (dataAt === undefined || t.charAt(dataAt) !== "[") return false;
    const first = skipWs(t, dataAt + 1);
    return t.charAt(first) === "{" && scanObject(t, first).has("spans");
  } catch {
    return false;
  }
}

function tagValue(tag: Record<string, unknown>): AttrValue | undefined {
  const v = tag["value"];
  switch (tag["type"]) {
    case "bool":
      return v === true || v === "true";
    case "int64":
    case "float64": {
      const n = typeof v === "string" ? Number(v) : v;
      return typeof n === "number" && Number.isFinite(n) ? n : String(v);
    }
    default:
      return typeof v === "string" || typeof v === "number" || typeof v === "boolean"
        ? v
        : undefined;
  }
}

function isErrorValue(v: AttrValue | undefined): boolean {
  return v === true || v === "true";
}

function parentOf(refs: unknown): string | undefined {
  if (!Array.isArray(refs)) return undefined;
  const r = refs.filter(isObject);
  const pick = r.find((x) => x["refType"] === "CHILD_OF" || x["refType"] === undefined) ?? r[0];
  return pick === undefined
    ? undefined
    : normalizeId(pick["spanID"], 16, "reference spanID", FORMAT, true);
}

function readTrace(trace: unknown, out: TraceCollector): void {
  if (!isObject(trace)) throw parseFail(FORMAT, "a trace in data is not an object");
  const spans = trace["spans"];
  if (!Array.isArray(spans)) throw parseFail(FORMAT, "a trace has no spans array");
  const processes = isObject(trace["processes"]) ? trace["processes"] : {};
  for (const s of spans) {
    if (!isObject(s)) throw parseFail(FORMAT, "a span is not an object");
    const proc = isObject(s["process"])
      ? s["process"]
      : typeof s["processID"] === "string" && Object.hasOwn(processes, s["processID"])
        ? processes[s["processID"]]
        : undefined;
    const service =
      isObject(proc) && typeof proc["serviceName"] === "string" ? proc["serviceName"] : "";
    const startNs = microsToNs(s["startTime"], "startTime", FORMAT);
    const duration =
      s["duration"] === undefined ? 0n : microsToNs(s["duration"], "duration", FORMAT);
    let error = false;
    const attrs: Array<[string, AttrValue]> = [];
    if (Array.isArray(s["tags"])) {
      for (const tag of s["tags"]) {
        if (!isObject(tag) || typeof tag["key"] !== "string") continue;
        const v = tagValue(tag);
        if (tag["key"] === "error") {
          if (isErrorValue(v)) error = true;
          continue; // consumed as the span status
        }
        if (v !== undefined) attrs.push([tag["key"], v]);
      }
    }
    const parentId = parentOf(s["references"]);
    const span: Span = {
      traceId: normalizeId(s["traceID"], 32, "traceID", FORMAT, true),
      spanId: normalizeId(s["spanID"], 16, "spanID", FORMAT, true),
      name: typeof s["operationName"] === "string" ? s["operationName"] : "",
      service,
      startNs,
      endNs: startNs + duration,
      status: error ? "error" : "unset",
      attrs: attrRecord(attrs),
    };
    if (parentId !== undefined) span.parentId = parentId;
    out.add(span);
  }
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new TraceCollector(opts.limits);
  for await (const ev of streamJsonArray(input, [["data"]], { maxBytes: opts.maxBytes })) {
    if (ev.path.length === 0) throw parseFail(FORMAT, "top level is not an object");
    if (ev.path.length === 2) readTrace(ev.value, out);
  }
  return { dataset: out.finish(), format: FORMAT };
}

export const jaeger: Adapter = { format: FORMAT, kind: "trace", detect, parse };
