import { describe, expect, it } from "vitest";
import { detectFormat, parseStream } from "../src/index.js";
import { chunked, fixture, head, opts, traces } from "./trace-util.js";

const detect = (data: Uint8Array | string): string | null => detectFormat({ head: head(data) });

describe("trace formats in the registry (§5.1.1 slots 7, 9, 12)", () => {
  it("detects each trace format", () => {
    expect(detect(fixture("otlp-traces.json"))).toBe("otlp-traces");
    expect(detect(fixture("tempo-batches.json"))).toBe("otlp-traces");
    expect(detect(fixture("jaeger-query.json"))).toBe("jaeger");
    expect(detect(fixture("zipkin-flat.json"))).toBe("zipkin-v2");
    expect(detect(fixture("zipkin-nested.json"))).toBe("zipkin-v2");
  });

  it("otlp-traces (7) D-21 wrappers: Jaeger /api/v3 result, Tempo v2 trace, NDJSON", () => {
    expect(detect('{"result":{"resourceSpans":[]}}')).toBe("otlp-traces");
    expect(detect('{"trace":{"batches":[]}}')).toBe("otlp-traces");
    expect(detect('{"result":{"resourceSpans":[]}}\n{"result":{"resourceSpans":[]}}\n')).toBe(
      "otlp-traces",
    );
    // a wrapper without trace content is not a trace: it falls through to the generic ndjson-logs (14)
    expect(detect('{"result":{"x":1}}')).toBe("ndjson-logs");
    expect(detect('{"trace":{"x":1}}')).toBe("ndjson-logs");
  });

  it("otlp-traces (7) vs otlp-metrics (5), prometheus-matrix (3), vm-export (13)", () => {
    expect(detect('{"resourceMetrics":[]}')).toBe("otlp-metrics");
    expect(detect('{"resourceMetrics":[],"resourceSpans":[]}')).toBe("otlp-metrics");
    expect(detect('{"data":{"resultType":"matrix","result":[]}}')).toBe("prometheus-matrix");
    expect(detect('{"metric":{},"values":[1],"timestamps":[1]}\n')).toBe("vm-export");
  });

  it("zipkin-v2 (12) vs jaeger (9): arrays of spans vs a {data:[{spans}]} document", () => {
    expect(detect('[{"traceId":"a","id":"b","localEndpoint":{"serviceName":"x"}}]')).toBe(
      "zipkin-v2",
    );
    expect(detect('{"data":[{"traceID":"a","spans":[]}]}')).toBe("jaeger");
    expect(detect('[{"data":[{"spans":[]}]}]')).toBeNull();
    expect(detect('[{"traceId":"a","id":"b"}]')).toBeNull(); // no localEndpoint
    expect(detect('{"data":[{"x":1}]}')).toBe("ndjson-logs"); // not jaeger: no spans
  });

  it("parseStream round trip per format", async () => {
    const cases: Array<[string, string]> = [
      ["otlp-traces", "otlp-traces.json"],
      ["otlp-traces", "tempo-batches.json"],
      ["jaeger", "jaeger-query.json"],
      ["zipkin-v2", "zipkin-flat.json"],
    ];
    for (const [format, file] of cases) {
      const r = await parseStream(format as never, chunked(fixture(file), 13), opts());
      expect(r.format).toBe(format);
      expect(r.dataset.kind).toBe("trace");
      expect(traces(r).spans.length).toBeGreaterThan(0);
    }
  });
});
