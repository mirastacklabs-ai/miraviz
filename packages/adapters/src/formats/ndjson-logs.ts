// contracts §5.1.2 ndjson-logs: generic NDJSON and VictoriaLogs query output (`_time`, `_msg`, `_stream`).
import { readJsonLines } from "@miraviz/core";
import type { Adapter, DetectInput, ParseOptions, ParsedDataset } from "@miraviz/core";
import { LogCollector, parseFail, startsWithObject } from "./log-common.js";
import { mapRecord } from "./record-logs.js";

const FORMAT = "ndjson-logs";
const MAX_LINE_BYTES = 4 * 1024 * 1024;

/** First non-empty line is a JSON object. A line cut off by the end of a full-size `head` counts when it
 *  opens with `{`. */
function detect(input: DetectInput): boolean {
  try {
    if (!startsWithObject(input.head)) return false;
    const lines = new TextDecoder()
      .decode(input.head)
      .replace(/^\uFEFF/, "")
      .split("\n");
    const i = lines.findIndex((l) => l.trim() !== "");
    if (i < 0) return false;
    const cut = i === lines.length - 1 && input.head.byteLength >= 65536;
    if (cut) return true;
    const v: unknown = JSON.parse(lines[i] as string);
    return typeof v === "object" && v !== null && !Array.isArray(v);
  } catch {
    return false;
  }
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new LogCollector(opts.limits.maxLogLines);
  let n = 0;
  for await (const rec of readJsonLines(input, {
    maxBytes: opts.maxBytes,
    maxLineBytes: MAX_LINE_BYTES,
  })) {
    n++;
    const e = mapRecord(rec, opts.fieldMap);
    if (typeof e === "string") throw parseFail(FORMAT, `record ${n}: ${e}`);
    out.add(e);
  }
  return { dataset: out.finish(), format: FORMAT };
}

export const ndjsonLogs: Adapter = { format: FORMAT, kind: "log", detect, parse };
