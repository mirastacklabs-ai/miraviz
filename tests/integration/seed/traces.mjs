// Sends the same 50 traces (one with 1000 spans) to Jaeger, VictoriaTraces, Tempo (OTLP/HTTP JSON) and Zipkin (v2 JSON).
import { buildTraces, otlpPayload, zipkinPayload, http } from "./common.mjs";

const traces = buildTraces();
const json = { "Content-Type": "application/json" };
const targets = [
  ["jaeger", process.env.JAEGER_URL || "http://jaeger:4318", "/v1/traces", "otlp"],
  [
    "victoriatraces",
    process.env.VTRACES_URL || "http://victoriatraces:10428",
    "/insert/opentelemetry/v1/traces",
    "otlp",
  ],
  ["tempo", process.env.TEMPO_URL || "http://tempo:4318", "/v1/traces", "otlp"],
  ["zipkin", process.env.ZIPKIN_URL || "http://zipkin:9411", "/api/v2/spans", "zipkin"],
];
let seeded = 0;
for (const [name, base, path, kind] of targets) {
  try {
    await fetch(base, { method: "GET" });
  } catch {
    console.log(`traces: ${name} not reachable, skipped`);
    continue;
  }
  for (const t of traces) {
    const body = JSON.stringify(kind === "otlp" ? otlpPayload(t) : zipkinPayload(t));
    await http("POST", base + path, { headers: json, body });
  }
  seeded++;
  console.log(`traces: ${name} seeded with ${traces.length} traces`);
}
if (!seeded) throw new Error("FAIL no trace backend reachable");
