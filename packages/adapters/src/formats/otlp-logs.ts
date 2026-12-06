// contracts §5.1.2 otlp-logs (OTLP/JSON `ExportLogsServiceRequest`).
import { streamJsonArray } from "@miraviz/core";
import type { Adapter, DetectInput, ParseOptions, ParsedDataset } from "@miraviz/core";
import {
  LogCollector,
  buildEntry,
  inRange,
  isObject,
  labelsOf,
  parseFail,
  startsWithObject,
  stringify,
  topLevelKeys,
} from "./log-common.js";

const FORMAT = "otlp-logs";
const SEVERITY = ["trace", "debug", "info", "warn", "error", "fatal"] as const;

function detect(input: DetectInput): boolean {
  try {
    return startsWithObject(input.head) && topLevelKeys(input.head).has("resourceLogs");
  } catch {
    return false;
  }
}

const MAX_DEPTH = 32;

/** OTLP AnyValue → plain JS (scalars as-is; arrays and kvlists as arrays and objects). Nesting deeper than
 *  MAX_DEPTH is E_PARSE. */
function anyValue(v: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw parseFail(FORMAT, `attribute value nested deeper than ${MAX_DEPTH}`);
  if (!isObject(v)) return "";
  if ("stringValue" in v) return v["stringValue"];
  if ("intValue" in v) return v["intValue"];
  if ("doubleValue" in v) return v["doubleValue"];
  if ("boolValue" in v) return v["boolValue"];
  if ("bytesValue" in v) return v["bytesValue"];
  const arr = v["arrayValue"];
  if (isObject(arr) && Array.isArray(arr["values"]))
    return arr["values"].map((x) => anyValue(x, depth + 1));
  const kv = v["kvlistValue"];
  if (isObject(kv) && Array.isArray(kv["values"])) return kvToObject(kv["values"], depth + 1);
  return "";
}
function kvToObject(list: unknown[], depth: number): Record<string, unknown> {
  const o = new Map<string, unknown>();
  for (const a of list)
    if (isObject(a) && typeof a["key"] === "string") o.set(a["key"], anyValue(a["value"], depth));
  return Object.fromEntries(o);
}
function attrs(list: unknown, into: Map<string, string>): void {
  if (!Array.isArray(list)) return;
  for (const a of list) {
    if (isObject(a) && typeof a["key"] === "string")
      into.set(a["key"], stringify(anyValue(a["value"])));
  }
}

function nanosToMs(raw: unknown): number | undefined {
  let ms: number;
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const big = BigInt(raw);
    if (big === 0n) return undefined; // 0 means "unset" in OTLP
    ms = Number(big / 1000000n);
  } else if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    if (raw === 0) return undefined;
    // JSON numbers beyond 2^53 are already rounded by the parser; floor is the best available
    ms = Math.floor(raw / 1e6);
  } else return undefined;
  return inRange(ms);
}

const SEV_NAME = /^SEVERITY_NUMBER_(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)[1-4]?$/;

function severity(rec: Record<string, unknown>): string | undefined {
  const text = rec["severityText"];
  if (typeof text === "string" && text !== "") return text;
  const raw = rec["severityNumber"];
  if (typeof raw === "string") {
    const m = SEV_NAME.exec(raw);
    if (m !== null) return (m[1] as string).toLowerCase();
  }
  const n = typeof raw === "string" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 24) return undefined;
  return SEVERITY[Math.floor((n - 1) / 4)];
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new LogCollector(opts.limits.maxLogLines);
  for await (const ev of streamJsonArray(input, [["resourceLogs"]], { maxBytes: opts.maxBytes })) {
    if (ev.path.length === 0) throw parseFail(FORMAT, "top level is not an object");
    if (!(ev.path.length === 2 && ev.path[0] === "resourceLogs")) continue;
    const rl = ev.value;
    const at = `resourceLogs[${String(ev.path[1])}]`;
    if (!isObject(rl)) throw parseFail(FORMAT, `${at} is not an object`);
    const resource = new Map<string, string>();
    if (isObject(rl["resource"])) attrs(rl["resource"]["attributes"], resource);
    const scopes = rl["scopeLogs"];
    if (scopes === undefined) continue;
    if (!Array.isArray(scopes)) throw parseFail(FORMAT, `${at}.scopeLogs is not an array`);
    for (const sc of scopes) {
      const recs = isObject(sc) ? sc["logRecords"] : undefined;
      if (!Array.isArray(recs)) continue;
      for (const rec of recs) {
        if (!isObject(rec)) throw parseFail(FORMAT, `${at} has a log record that is not an object`);
        const ts = nanosToMs(rec["timeUnixNano"]) ?? nanosToMs(rec["observedTimeUnixNano"]);
        if (ts === undefined)
          throw parseFail(FORMAT, `${at} has a log record without a usable time`);
        const labels = new Map(resource);
        attrs(rec["attributes"], labels);
        out.add(
          buildEntry(
            ts,
            severity(rec),
            labelsOf(labels),
            rec["body"] === undefined ? "" : stringify(anyValue(rec["body"])),
          ),
        );
      }
    }
  }
  return { dataset: out.finish(), format: FORMAT };
}

export const otlpLogs: Adapter = { format: FORMAT, kind: "log", detect, parse };
