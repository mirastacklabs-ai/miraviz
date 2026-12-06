// contracts §5.1.2 es-search: Elasticsearch 8-9 and OpenSearch 2-3 `_search` responses (D-08).
import { streamJsonArray } from "@miraviz/core";
import type { Adapter, DetectInput, ParseOptions, ParsedDataset } from "@miraviz/core";
import { LogCollector, isObject, keyWatcher, parseFail, startsWithObject } from "./log-common.js";
import { mapRecord } from "./record-logs.js";

const FORMAT = "es-search";

function detect(input: DetectInput): boolean {
  try {
    if (!startsWithObject(input.head)) return false;
    return /"hits"\s*:\s*\{[\s\S]*?"hits"\s*:\s*\[/.test(new TextDecoder().decode(input.head));
  } catch {
    return false;
  }
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new LogCollector(opts.limits.maxLogLines);
  const watch = keyWatcher("hits", 2);
  for await (const ev of streamJsonArray(watch.wrap(input), [["hits", "hits"]], {
    maxBytes: opts.maxBytes,
  })) {
    const p = ev.path;
    if (p.length === 0) throw parseFail(FORMAT, "top level is not an object");
    // streamJsonArray emits hits.hits whole only when it is not an array
    if (p.length === 2 && p[0] === "hits" && p[1] === "hits")
      throw parseFail(FORMAT, "hits.hits is not an array");
    if (!(p.length === 3 && p[0] === "hits" && p[1] === "hits")) continue;
    const hit = ev.value;
    if (!isObject(hit) || !isObject(hit["_source"])) {
      throw parseFail(FORMAT, `hit ${String(p[2])} has no _source object`);
    }
    const e = mapRecord(hit["_source"], opts.fieldMap);
    if (typeof e === "string") throw parseFail(FORMAT, `hit ${String(p[2])}: ${e}`);
    out.add(e);
  }
  if (!watch.seen()) throw parseFail(FORMAT, "missing hits.hits array");
  return { dataset: out.finish(), format: FORMAT };
}

export const esSearch: Adapter = { format: FORMAT, kind: "log", detect, parse };
