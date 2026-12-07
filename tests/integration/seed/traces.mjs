// Sends the same 50 traces (one with 1000 spans) to Jaeger 2.15.1 and 2.23, VictoriaTraces, Tempo (OTLP/HTTP JSON) and Zipkin (v2 JSON).
import { buildTraces, otlpPayload, zipkinPayload, http } from "./common.mjs";

const traces = buildTraces();
const json = { "Content-Type": "application/json" };
const targets = [
  ["jaeger", process.env.JAEGER_URL || "http://jaeger:4318", "/v1/traces", "otlp"],
  [
    "jaeger-current",
    process.env.JAEGER_CURRENT_URL || "http://jaeger-current:4318",
    "/v1/traces",
    "otlp",
  ],
  [
    "victoriatraces",
    process.env.VTRACES_URL || "http://victoriatraces:10428",
    "/insert/opentelemetry/v1/traces",
    "otlp",
  ],
  ["tempo", process.env.TEMPO_URL || "http://tempo:4318", "/v1/traces", "otlp"],
  ["zipkin", process.env.ZIPKIN_URL || "http://zipkin:9411", "/api/v2/spans", "zipkin"],
];
const missing = [];
for (const [name, base, path, kind] of targets) {
  try {
    await fetch(base, { method: "GET" });
  } catch {
    missing.push(name);
    continue;
  }
  for (const t of traces) {
    const body = JSON.stringify(kind === "otlp" ? otlpPayload(t) : zipkinPayload(t));
    await http("POST", base + path, { headers: json, body });
  }
  console.log(`traces: ${name} seeded with ${traces.length} traces`);
}
if (missing.length) throw new Error(`FAIL trace backends unreachable: ${missing.join(", ")}`);
