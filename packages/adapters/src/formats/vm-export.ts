// contracts §5.1.2: VictoriaMetrics `/api/v1/export` JSON lines.
import { MiravizError, readJsonLines } from "@miraviz/core";
import type { Adapter } from "@miraviz/core";
import { MetricCollector } from "../util/collector.js";
import { finishMetric } from "../util/finish.js";
import { sniffJson } from "../util/sniff.js";
import { isObject, sampleValue, toLabels } from "../util/values.js";

const MAX_LINE_BYTES = 256 * 1024 * 1024;
const bad = (detail: string): MiravizError => new MiravizError("E_PARSE", detail);

export const vmExport: Adapter = {
  format: "vm-export",
  kind: "metric",
  detect({ head }) {
    try {
      const text = new TextDecoder().decode(head);
      const lines = text.split("\n");
      const idx = lines.findIndex((l) => l.trim() !== "");
      if (idx < 0) return false;
      const line = lines[idx] as string;
      const s = sniffJson(line);
      if (s.root !== "object") return false;
      if (!s.keys.has("metric") || !s.keys.has("values")) return false;
      // The line may run past the head: `timestamps` can lie beyond it.
      const lineCut = idx === lines.length - 1 && head.byteLength >= 65536;
      return s.keys.has("timestamps") || (lineCut && !s.complete);
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const collector = new MetricCollector(opts.limits);
    let lineNo = 0;
    for await (const rec of readJsonLines(input, {
      maxBytes: opts.maxBytes,
      maxLineBytes: Math.min(opts.maxBytes, MAX_LINE_BYTES),
    })) {
      lineNo++;
      if (!isObject(rec)) throw bad(`record ${lineNo} is not a JSON object`);
      const values = rec["values"];
      const timestamps = rec["timestamps"];
      if (!Array.isArray(values) || !Array.isArray(timestamps)) {
        throw bad(`record ${lineNo} needs "values" and "timestamps" arrays`);
      }
      if (values.length !== timestamps.length) {
        throw bad(`record ${lineNo}: "values" and "timestamps" differ in length`);
      }
      const labels = toLabels(rec["metric"], `record ${lineNo} metric`);
      const b = collector.series(labels);
      if (b === null) continue;
      for (let i = 0; i < values.length; i++) {
        const ts = timestamps[i];
        if (typeof ts !== "number" || !Number.isFinite(ts)) {
          throw bad(`record ${lineNo}: timestamp ${i} is not a number`);
        }
        b.push(Math.round(ts), sampleValue(values[i], `record ${lineNo} value ${i}`));
      }
    }
    return { dataset: finishMetric(collector, opts), format: "vm-export" };
  },
};
