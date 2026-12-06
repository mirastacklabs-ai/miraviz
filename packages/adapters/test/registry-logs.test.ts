import { describe, expect, it } from "vitest";
import { detectFormat, parseStream } from "../src/index.js";
import { chunked, fixture, headBytes, logs, opts } from "./util.js";

const detect = (data: Uint8Array | string): string | null =>
  detectFormat({ head: headBytes(data) });

describe("log formats in the registry (§5.1.1 slots 4, 6, 8, 14)", () => {
  it("detects each log format", () => {
    expect(detect(fixture("loki-streams.json"))).toBe("loki-streams");
    expect(detect(fixture("otlp-logs.json"))).toBe("otlp-logs");
    expect(detect(fixture("es8-search.json"))).toBe("es-search");
    expect(detect(fixture("opensearch3-search.json"))).toBe("es-search");
    expect(detect(fixture("victorialogs.ndjson"))).toBe("ndjson-logs");
  });

  it("loki-streams (4) vs prometheus-matrix (3): matrix wins only for matrix", () => {
    expect(detect('{"status":"success","data":{"resultType":"matrix","result":[]}}')).toBe(
      "prometheus-matrix",
    );
    expect(detect('{"status":"success","data":{"resultType":"streams","result":[]}}')).toBe(
      "loki-streams",
    );
  });

  it("otlp-logs (6) vs otlp-metrics (5)", () => {
    expect(detect('{"resourceMetrics":[]}')).toBe("otlp-metrics");
    expect(detect('{"resourceLogs":[]}')).toBe("otlp-logs");
    expect(detect('{"resourceMetrics":[],"resourceLogs":[]}')).toBe("otlp-metrics");
  });

  it("es-search (8) does not capture loki or otlp-logs; ndjson-logs (14) comes after vm-export (13)", () => {
    expect(detect('{"hits":{"hits":[]}}')).toBe("es-search");
    expect(detect('{"data":{"resultType":"streams","hits":{"hits":[]}}}')).toBe("loki-streams");
    const vm = '{"metric":{"__name__":"x"},"values":[1],"timestamps":[1700000000000]}\n';
    expect(detect(vm)).toBe("vm-export");
    expect(detect('{"_time":"2024-05-01T10:00:00Z","_msg":"hi"}\n')).toBe("ndjson-logs");
    expect(detect('{"a":1}\n')).toBe("ndjson-logs");
  });

  it("ndjson-logs (14) comes before csv (15); non-objects fall through", () => {
    expect(detect("timestamp,value\n1,2\n")).toBe("csv");
    expect(detect("[1,2]")).toBeNull();
  });

  it("parseStream round trip per format", async () => {
    const cases: Array<[string, string]> = [
      ["loki-streams", "loki-streams.json"],
      ["otlp-logs", "otlp-logs.json"],
      ["es-search", "es8-search.json"],
      ["ndjson-logs", "victorialogs.ndjson"],
    ];
    for (const [format, file] of cases) {
      const r = await parseStream(format as never, chunked(fixture(file), 13), opts());
      expect(r.format).toBe(format);
      expect(r.dataset.kind).toBe("log");
      expect(logs(r).entries.length).toBeGreaterThan(0);
    }
  });
});
