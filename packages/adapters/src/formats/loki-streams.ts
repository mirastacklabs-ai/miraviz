// contracts §5.1.2 loki-streams. Loki stats matrices are parsed by prometheus-matrix, not here.
import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, DetectInput, ParseOptions, ParsedDataset } from "@miraviz/core";
import {
  LogCollector,
  keyWatcher,
  buildEntry,
  isObject,
  labelsOf,
  parseFail,
  startsWithObject,
  stringify,
} from "./log-common.js";

const FORMAT = "loki-streams";

function detect(input: DetectInput): boolean {
  try {
    if (!startsWithObject(input.head)) return false;
    return /"resultType"\s*:\s*"streams"/.test(new TextDecoder().decode(input.head));
  } catch {
    return false;
  }
}

function nsToMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) {
    return Math.floor(raw / 1e6);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(BigInt(raw) / 1000000n);
  return undefined;
}

async function parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset> {
  const out = new LogCollector(opts.limits.maxLogLines);
  let sawType = false;
  const watch = keyWatcher("result");
  for await (const ev of streamJsonArray(watch.wrap(input), [["data", "result"]], {
    maxBytes: opts.maxBytes,
  })) {
    const p = ev.path;
    if (p.length === 2 && p[0] === "data" && p[1] === "resultType") {
      sawType = true;
      if (ev.value !== "streams") throw parseFail(FORMAT, `resultType is ${stringify(ev.value)}`);
      continue;
    }
    if (p.length === 2 && p[0] === "data" && p[1] === "result") {
      // streamJsonArray emits the member whole only when it is not an array
      throw parseFail(FORMAT, "data.result is not an array");
    }
    if (!(p.length === 3 && p[0] === "data" && p[1] === "result")) continue;
    const s = ev.value;
    if (!isObject(s) || !isObject(s["stream"]) || !Array.isArray(s["values"])) {
      throw parseFail(FORMAT, `result[${String(p[2])}] is not a stream with values`);
    }
    const stream = s["stream"];
    // Shared by every entry of this stream; never mutated (§11).
    const labels = labelsOf(
      Object.keys(stream).map((k): [string, string] => [k, stringify(stream[k])]),
    );
    const lv = labels["level"] ? labels["level"] : labels["detected_level"];
    for (const v of s["values"] as unknown[]) {
      if (!Array.isArray(v) || v.length < 2 || typeof v[1] !== "string") {
        throw parseFail(FORMAT, `result[${String(p[2])}] has a malformed value`);
      }
      const ts = nsToMs(v[0]);
      if (ts === undefined) throw parseFail(FORMAT, `result[${String(p[2])}] has a bad timestamp`);
      out.add(buildEntry(ts, lv, labels, v[1]));
    }
  }
  if (!sawType) throw new MiravizError("E_PARSE", `not valid ${FORMAT}: missing data.resultType`);
  if (!watch.seen()) throw parseFail(FORMAT, "missing data.result array");
  return { dataset: out.finish(), format: FORMAT };
}

export const lokiStreams: Adapter = { format: FORMAT, kind: "log", detect, parse };
