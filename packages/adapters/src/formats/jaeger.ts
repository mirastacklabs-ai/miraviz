// contracts §5.1.2 jaeger: legacy query API (`GET /api/traces`) and Jaeger UI export, both `{ "data": [trace…] }`.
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
  forEachDocument,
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
  if (v === undefined || v === null) return undefined;
  switch (tag["type"]) {
    case "bool":
      return v === true || v === "true";
    case "int64": {
      // a number only when exact; otherwise the digits, so no precision is lost silently
      if (typeof v === "string" && /^-?\d+$/.test(v)) {
        const n = Number(v);
        return Number.isSafeInteger(n) ? (n === 0 ? 0 : n) : v;
      }
      if (typeof v === "number" && Number.isFinite(v)) {
        return Number.isSafeInteger(v) ? (v === 0 ? 0 : v) : String(v);
      }
      return typeof v === "string" ? v : String(v);
    }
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
    const byId =
      typeof s["processID"] === "string" && Object.hasOwn(processes, s["processID"])
        ? processes[s["processID"]]
        : undefined;
    const proc = isObject(byId) ? byId : s["process"]; // the trace's processes map first, then the inline process
    const service =
      isObject(proc) && typeof proc["serviceName"] === "string" ? proc["serviceName"] : "";
    const startNs = microsToNs(s["startTime"], "startTime", FORMAT);
    const duration =
      s["duration"] === undefined ? 0n : microsToNs(s["duration"], "duration", FORMAT);
    let error = false;
    let ok = false;
    const attrs: Array<[string, AttrValue]> = [];
    if (Array.isArray(s["tags"])) {
      for (const tag of s["tags"]) {
        if (!isObject(tag) || typeof tag["key"] !== "string") continue;
        const v = tagValue(tag);
        if (tag["key"] === "error") {
          if (isErrorValue(v)) error = true;
          continue; // consumed as the span status
        }
        // Jaeger's OTLP translation also writes the OTLP status as tags: consumed as the span status, not attributes.
        if (tag["key"] === "otel.status_code") {
          const code = typeof v === "string" ? v.toUpperCase() : "";
          if (code === "ERROR") error = true;
          else if (code === "OK") ok = true;
          continue;
        }
        if (tag["key"] === "otel.status_description") continue;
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
      status: error ? "error" : ok ? "ok" : "unset",
      attrs: attrRecord(attrs),
    };
    if (parentId !== undefined) span.parentId = parentId;
    out.add(span);
  }
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new TraceCollector(opts.limits);
  await forEachDocument(
    input,
    { format: FORMAT, maxBytes: opts.maxBytes, multi: false, arrayPaths: [["data"]] },
    (ev) => {
      if (ev.path.length === 0) throw parseFail(FORMAT, "top level is not an object");
      if (typeof ev.path[ev.path.length - 1] === "number") readTrace(ev.value, out);
    },
  );
  return { dataset: out.finish(), format: FORMAT };
}

export const jaeger: Adapter = { format: FORMAT, kind: "trace", detect, parse };
