// contracts §5.1.1: adapters in detection order, first match wins. Slot numbers are the table rows; other lanes
// insert their entries at their slot (1 miraviz-snapshot, 2 pprof, 4 loki-streams, 6 otlp-logs, 7 otlp-traces,
// 8 es-search, 9 jaeger, 10 speedscope, 11 cpuprofile, 12 zipkin-v2, 14 ndjson-logs, 16 collapsed).
import type { Adapter } from "@miraviz/core";
import { jaeger } from "./formats/jaeger.js";
import { otlpTraces } from "./formats/otlp-traces.js";
import { zipkinV2 } from "./formats/zipkin-v2.js";
import { collapsedAdapter } from "./formats/collapsed.js";
import { cpuprofileAdapter } from "./formats/cpuprofile.js";
import { pprofAdapter } from "./formats/pprof.js";
import { speedscopeAdapter } from "./formats/speedscope.js";
import { esSearch } from "./formats/es-search.js";
import { lokiStreams } from "./formats/loki-streams.js";
import { ndjsonLogs } from "./formats/ndjson-logs.js";
import { otlpLogs } from "./formats/otlp-logs.js";
import { csv } from "./formats/csv.js";
import { miravizSnapshot } from "./formats/miraviz-snapshot.js";
import { otlpMetrics } from "./formats/otlp-metrics.js";
import { prometheusMatrix } from "./formats/prometheus-matrix.js";
import { vmExport } from "./formats/vm-export.js";

export const ADAPTERS: readonly Adapter[] = [
  miravizSnapshot, // 1
  pprofAdapter, // 2
  prometheusMatrix, // 3
  lokiStreams, // 4
  otlpMetrics, // 5
  otlpLogs, // 6
  otlpTraces, // 7
  esSearch, // 8
  jaeger, // 9
  speedscopeAdapter, // 10
  cpuprofileAdapter, // 11
  zipkinV2, // 12
  vmExport, // 13
  ndjsonLogs, // 14
  csv, // 15
  collapsedAdapter, // 16
];
