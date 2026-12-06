// contracts §5.1.2: Prometheus `query_range` matrix; also Loki and VictoriaLogs stats matrices.
import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter } from "@miraviz/core";
import { MetricCollector } from "../util/collector.js";
import { finishMetric } from "../util/finish.js";
import { sniffJson } from "../util/sniff.js";
import { inRange } from "./log-common.js";
import { isObject, sampleValue, toLabels } from "../util/values.js";

const bad = (detail: string): MiravizError => new MiravizError("E_PARSE", detail);

export const prometheusMatrix: Adapter = {
  format: "prometheus-matrix",
  kind: "metric",
  detect({ head }) {
    try {
      const s = sniffJson(new TextDecoder().decode(head));
      return s.root === "object" && s.keys.get("data.resultType") === "matrix";
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const collector = new MetricCollector(opts.limits);
    let resultType: unknown;
    let status: unknown;
    let errorMessage: unknown;
    for await (const ev of streamJsonArray(input, [["data", "result"]], {
      maxBytes: opts.maxBytes,
    })) {
      const p = ev.path;
      if (p.length === 0) throw bad("expected a JSON object");
      if (p.length === 3 && p[0] === "data" && p[1] === "result") {
        const item = ev.value;
        if (!isObject(item)) throw bad(`result[${p[2]}] must be an object`);
        const values = item["values"];
        if (!Array.isArray(values)) throw bad(`result[${p[2]}] has no "values" array`);
        const labels = toLabels(item["metric"] ?? {}, `result[${p[2]}].metric`);
        const b = collector.series(labels);
        if (b === null) continue;
        for (const pair of values) {
          if (!Array.isArray(pair) || pair.length < 2 || typeof pair[0] !== "number") {
            throw bad(`result[${p[2]}] has a sample that is not [timestamp, "value"]`);
          }
          const ms = inRange(Math.round(pair[0] * 1000));
          if (ms === undefined)
            throw bad(`result[${p[2]}] has a timestamp outside the supported range`);
          b.push(ms, sampleValue(pair[1], "sample value"));
        }
      } else if (p.length === 2 && p[0] === "data" && p[1] === "result") {
        throw bad('"data.result" must be an array');
      } else if (p.length === 1 && p[0] === "status") status = ev.value;
      else if (p.length === 1 && p[0] === "error") errorMessage = ev.value;
      else if (p.length === 2 && p[0] === "data" && p[1] === "resultType") resultType = ev.value;
    }
    if (status === "error") {
      throw bad(
        `response status is "error"${typeof errorMessage === "string" ? `: ${errorMessage}` : ""}`,
      );
    }
    if (resultType !== "matrix") throw bad('expected data.resultType "matrix"');
    return { dataset: finishMetric(collector, opts), format: "prometheus-matrix" };
  },
};
