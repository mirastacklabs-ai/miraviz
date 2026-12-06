// Shared record → LogEntry mapping for es-search and ndjson-logs (contracts §5.1.2).
import type { LogEntry, LogFieldMap } from "@miraviz/core";
import {
  buildEntry,
  flatten,
  isObject,
  labelsOf,
  parseLogTime,
  stringify,
  type Scalar,
} from "./log-common.js";

const TIME = ["@timestamp", "_time", "timestamp", "time", "ts"];
const MESSAGE = ["message", "_msg", "msg", "log"];
const LEVEL = ["level", "log.level", "severity", "lvl"];
const MAX_LABELS = 32;

/** VictoriaLogs `_stream`: `{k="v",k2="v2"}` with JSON-escaped values. undefined when malformed. */
export function parseStreamField(s: string): Array<[string, string]> | undefined {
  const out: Array<[string, string]> = [];
  const t = s.trim();
  if (t === "{}") return out;
  if (!t.startsWith("{") || !t.endsWith("}")) return undefined;
  const re = /\s*([^=,{}"\s]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*([,}])/y;
  re.lastIndex = 1;
  for (;;) {
    const m = re.exec(t);
    if (m === null) return undefined;
    try {
      out.push([m[1] as string, JSON.parse(m[2] as string) as string]);
    } catch {
      return undefined;
    }
    if (m[3] === "}") return re.lastIndex === t.length ? out : undefined;
  }
}

type Pick = { key: string; value: Scalar };

/** First candidate that is present and passes `ok`. */
function pick(
  flat: Map<string, Scalar>,
  names: string[],
  ok: (v: Scalar) => boolean = () => true,
): Pick | undefined {
  for (const k of names) {
    const v = flat.get(k);
    if (v !== undefined && ok(v)) return { key: k, value: v };
  }
  return undefined;
}

const nonEmpty = (v: Scalar): boolean => v !== "";

/** Maps one record. `where` names the record in errors. Returns an error string instead of throwing. */
export function mapRecord(rec: unknown, fieldMap: LogFieldMap | undefined): LogEntry | string {
  if (!isObject(rec)) return "record is not a JSON object";
  const singles = new Map<string, Scalar>();
  const flat = flatten(rec, new Map(), "", singles);
  const timeNames = fieldMap ? [fieldMap.time] : TIME;
  const time = pick(flat, timeNames, (v) => parseLogTime(v) !== undefined);
  if (time === undefined) {
    const present = pick(flat, timeNames);
    return present === undefined
      ? `no time field (${timeNames.join("|")})`
      : `unusable time in "${present.key}"`;
  }
  const ts = parseLogTime(time.value) as number;
  // Empty strings are skipped; a one-element array stands for its element.
  const pickText = (names: string[]): Pick | undefined => {
    for (const k of names) {
      const r = pick(flat, [k], nonEmpty) ?? pick(singles, [k], nonEmpty);
      if (r !== undefined) return r;
    }
    return undefined;
  };
  const msg = pickText(fieldMap ? [fieldMap.message] : MESSAGE);
  const lvl = pickText(fieldMap ? (fieldMap.level ? [fieldMap.level] : []) : LEVEL);
  const message = msg === undefined ? "" : stringify(msg.value);
  const level = lvl === undefined ? undefined : stringify(lvl.value);

  let pairs: Array<[string, string]> | undefined;
  if (fieldMap?.labels !== undefined) {
    pairs = [];
    for (const k of fieldMap.labels) {
      const v = flat.get(k);
      if (v !== undefined) pairs.push([k, stringify(v)]);
    }
  } else {
    const stream = flat.get("_stream");
    if (typeof stream === "string") pairs = parseStreamField(stream);
  }
  if (pairs === undefined) {
    const used = new Set([time.key, msg?.key, lvl?.key]);
    const keys = [...flat.keys()].filter((k) => !used.has(k)).sort();
    pairs = keys.slice(0, MAX_LABELS).map((k): [string, string] => [k, stringify(flat.get(k))]);
  }
  return buildEntry(ts, level, labelsOf(pairs), message);
}
