// contracts §5.1.2: OTLP JSON metrics. Gauge → gauge; Sum monotonic → counter, else gauge; Histogram → cumulative
// `<name>_bucket` series with an `le` label; Summary → one series per quantile (`quantile` label).
import { MiravizError, canonicalJson, nullProtoRecord, streamJsonArray } from "@miraviz/core";
import type { Adapter, Labels, MetricType } from "@miraviz/core";
import { MetricCollector } from "../util/collector.js";
import { finishMetric } from "../util/finish.js";
import { sniffJson } from "../util/sniff.js";
import { nanosToMs } from "../util/time.js";
import { isObject } from "../util/values.js";

const bad = (detail: string): MiravizError => new MiravizError("E_PARSE", detail);

/** OTLP AnyValue → plain JSON. */
function anyToJson(v: unknown): unknown {
  if (!isObject(v)) return null;
  if (typeof v["stringValue"] === "string") return v["stringValue"];
  if (v["intValue"] !== undefined) return String(v["intValue"]);
  if (v["doubleValue"] !== undefined) return Number(v["doubleValue"]);
  if (v["boolValue"] !== undefined) return v["boolValue"] === true;
  if (typeof v["bytesValue"] === "string") return v["bytesValue"];
  const arr = v["arrayValue"];
  if (isObject(arr) && Array.isArray(arr["values"])) return arr["values"].map(anyToJson);
  const kv = v["kvlistValue"];
  if (isObject(kv) && Array.isArray(kv["values"])) {
    const out: Record<string, unknown> = {};
    for (const e of kv["values"]) {
      if (isObject(e) && typeof e["key"] === "string") out[e["key"]] = anyToJson(e["value"]);
    }
    return out;
  }
  return null;
}

/** Scalars as text; arrays and maps as canonical JSON (contracts §2). */
function stringify(v: unknown): string {
  const j = anyToJson(v);
  if (typeof j === "string") return j;
  if (j === null) return "";
  if (typeof j === "number" || typeof j === "boolean") return String(j);
  return canonicalJson(j);
}

/** OTLP KeyValue[] → map of stringified values. */
function attrs(list: unknown, into: Map<string, string>): void {
  if (!Array.isArray(list)) return;
  for (const kv of list) {
    if (isObject(kv) && typeof kv["key"] === "string") into.set(kv["key"], stringify(kv["value"]));
  }
}

function numberOf(v: unknown, what: string): number | null {
  if (v === undefined || v === null) return null;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (Number.isNaN(n)) throw bad(`${what} is not a number`);
  return Number.isFinite(n) ? n : null;
}

export const otlpMetrics: Adapter = {
  format: "otlp-metrics",
  kind: "metric",
  detect({ head }) {
    try {
      const s = sniffJson(new TextDecoder().decode(head));
      return s.root === "object" && s.keys.has("resourceMetrics");
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const collector = new MetricCollector(opts.limits);
    const types = new Set<MetricType>();
    const units = new Set<string>();

    const emitMetric = (
      m: Record<string, unknown>,
      name: string,
      base: Map<string, string>,
    ): void => {
      let kind: "gauge" | "sum" | "histogram" | "summary" | null = null;
      for (const k of ["gauge", "sum", "histogram", "summary"] as const) {
        if (isObject(m[k])) {
          kind = k;
          break;
        }
      }
      if (kind === null) return; // exponentialHistogram and unknown types are not part of v1
      const body = m[kind] as Record<string, unknown>;
      const points = body["dataPoints"];
      if (points === undefined) return;
      if (!Array.isArray(points)) throw bad(`${name}: dataPoints must be an array`);
      let type: MetricType;
      if (kind === "gauge") type = "gauge";
      else if (kind === "sum") type = body["isMonotonic"] === true ? "counter" : "gauge";
      else type = kind;
      types.add(type);
      units.add(typeof m["unit"] === "string" ? m["unit"] : "");

      for (const dp of points) {
        if (!isObject(dp)) throw bad(`${name}: data point must be an object`);
        const ts = nanosToMs(dp["timeUnixNano"], `${name}: timeUnixNano`);
        const labels = new Map(base);
        attrs(dp["attributes"], labels);
        const put = (
          metricName: string,
          extra: Array<[string, string]>,
          value: number | null,
        ): void => {
          const all = new Map(labels);
          all.set("__name__", metricName);
          for (const [k, v] of extra) all.set(k, v);
          const lab: Labels = nullProtoRecord(all);
          collector.series(lab)?.push(ts, value);
        };
        if (kind === "gauge" || kind === "sum") {
          put(name, [], numberOf(dp["asDouble"] ?? dp["asInt"], `${name}: value`));
        } else if (kind === "histogram") {
          const counts = dp["bucketCounts"] ?? [];
          const bounds = dp["explicitBounds"] ?? [];
          if (!Array.isArray(counts) || !Array.isArray(bounds)) {
            throw bad(`${name}: bucketCounts and explicitBounds must be arrays`);
          }
          if (counts.length !== 0 && counts.length !== bounds.length + 1) {
            throw bad(`${name}: bucketCounts must have one more entry than explicitBounds`);
          }
          let cum = 0;
          for (let i = 0; i < counts.length; i++) {
            cum += numberOf(counts[i], `${name}: bucket count`) ?? 0;
            const bound = i < bounds.length ? numberOf(bounds[i], `${name}: bound`) : null;
            put(`${name}_bucket`, [["le", i < bounds.length ? String(bound) : "+Inf"]], cum);
          }
        } else {
          const qs = dp["quantileValues"] ?? [];
          if (!Array.isArray(qs)) throw bad(`${name}: quantileValues must be an array`);
          for (const q of qs) {
            if (!isObject(q)) throw bad(`${name}: quantile entry must be an object`);
            const qn = numberOf(q["quantile"], `${name}: quantile`);
            put(name, [["quantile", String(qn)]], numberOf(q["value"], `${name}: quantile value`));
          }
        }
      }
    };

    for await (const ev of streamJsonArray(input, [["resourceMetrics"]], {
      maxBytes: opts.maxBytes,
    })) {
      const p = ev.path;
      if (p.length === 0) throw bad("expected a JSON object");
      if (p.length === 1 && p[0] === "resourceMetrics") {
        throw bad('"resourceMetrics" must be an array');
      }
      if (p.length !== 2 || p[0] !== "resourceMetrics") continue;
      const rm = ev.value;
      if (!isObject(rm)) throw bad(`resourceMetrics[${p[1]}] must be an object`);
      const resource = new Map<string, string>();
      if (isObject(rm["resource"])) attrs(rm["resource"]["attributes"], resource);
      const scopeMetrics = rm["scopeMetrics"];
      if (scopeMetrics === undefined) continue;
      if (!Array.isArray(scopeMetrics)) throw bad("scopeMetrics must be an array");
      for (const sm of scopeMetrics) {
        if (!isObject(sm)) throw bad("scopeMetrics entry must be an object");
        const base = new Map(resource);
        const sc = sm["scope"];
        if (isObject(sc)) {
          if (typeof sc["name"] === "string" && sc["name"] !== "") {
            base.set("otel_scope_name", sc["name"]);
          }
          if (typeof sc["version"] === "string" && sc["version"] !== "") {
            base.set("otel_scope_version", sc["version"]);
          }
          attrs(sc["attributes"], base);
        }
        const metrics = sm["metrics"];
        if (metrics === undefined) continue;
        if (!Array.isArray(metrics)) throw bad("metrics must be an array");
        for (const m of metrics) {
          if (!isObject(m) || typeof m["name"] !== "string")
            throw bad("metric needs a string name");
          emitMetric(m, m["name"], base);
        }
      }
    }

    const hints: { otlpType?: MetricType; otlpUnit?: string } = {};
    if (types.size === 1) hints.otlpType = [...types][0] as MetricType;
    if (units.size === 1) hints.otlpUnit = [...units][0] as string;
    return { dataset: finishMetric(collector, opts, hints), format: "otlp-metrics" };
  },
};
