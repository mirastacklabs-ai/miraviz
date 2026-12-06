// Registry insert pending (MT1 owns src/registry.ts): log adapters exported for it, at §5.1.1 slots 4, 6, 8, 14.
export { lokiStreams } from "./formats/loki-streams.js";
export { otlpLogs } from "./formats/otlp-logs.js";
export { esSearch } from "./formats/es-search.js";
export { ndjsonLogs } from "./formats/ndjson-logs.js";
