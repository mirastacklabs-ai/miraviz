import { describe, expect, it } from "vitest";
import type { Labels, MetricSeries } from "@miraviz/core";
import { inferMetricType, inferUnit } from "../src/index.js";

const s = (labels: Labels, values: Array<number | null>): MetricSeries => ({
  labels,
  points: values.map((v, i): [number, number | null] => [i * 1000, v]),
});
const n = (
  name: string,
  values: Array<number | null> = [1, 2, 3],
  extra: Labels = {},
): MetricSeries => s({ __name__: name, ...extra }, values);

describe("inferMetricType (contracts 5.1.3)", () => {
  it("rule 1: override beats everything", () => {
    expect(inferMetricType([n("x_total")], { override: "gauge", otlpType: "summary" })).toBe(
      "gauge",
    );
  });
  it("rule 2: OTLP type beats name and monotonic rules", () => {
    expect(inferMetricType([n("x_total")], { otlpType: "gauge" })).toBe("gauge");
  });
  it("rule 3: _bucket with le -> histogram; without le it does not", () => {
    expect(
      inferMetricType([n("d_bucket", [1], { le: "1" }), n("d_bucket", [1], { le: "+Inf" })], {}),
    ).toBe("histogram");
    expect(inferMetricType([n("d_bucket", [1])], {})).toBe("unknown");
  });
  it("rule 3: quantile label -> summary", () => {
    expect(inferMetricType([n("lat", [1], { quantile: "0.5" })], {})).toBe("summary");
  });
  it.each(["a_total", "a_count", "a_sum"])("rule 3: suffix %s -> counter", (name) => {
    expect(inferMetricType([n(name, [5])], {})).toBe("counter");
  });
  it("rule 3 needs a uniform __name__", () => {
    expect(inferMetricType([n("a_total", [5]), n("b", [5])], {})).toBe("unknown");
    expect(inferMetricType([s({ job: "x" }, [5])], {})).toBe("unknown");
  });
  it("rule 4: monotonic with one reset -> counter", () => {
    expect(inferMetricType([n("x", [1, 2, 3, 0, 1])], {})).toBe("counter");
    expect(inferMetricType([n("x", [1, null, 2, 3])], {})).toBe("counter");
  });
  it("rule 4: needs >= 3 non-null points and at least one increase in every series", () => {
    expect(inferMetricType([n("x", [1, 2])], {})).toBe("unknown");
    expect(inferMetricType([n("x", [1, null, 2])], {})).toBe("unknown");
    expect(inferMetricType([n("x", [1, 1, 1])], {})).toBe("unknown");
    expect(inferMetricType([n("x", [1, 2, 3]), n("y", [1, 1, 1])], {})).toBe("unknown");
  });
  it("rule 4: more than one decrease in any series -> gauge", () => {
    expect(inferMetricType([n("x", [3, 2, 3, 1])], {})).toBe("gauge");
    expect(inferMetricType([n("x", [1, 2, 3]), n("y", [3, 2, 1, 5, 0])], {})).toBe("gauge");
  });
  it("rule 5: otherwise unknown (also for no series)", () => {
    expect(inferMetricType([], {})).toBe("unknown");
    expect(inferMetricType([n("x", [null, null, null])], {})).toBe("unknown");
  });
});

describe("inferUnit (contracts 5.1.4)", () => {
  const u = (name: string, otlp?: string): string | undefined => inferUnit([n(name)], otlp);
  it("from name suffix after stripping _total/_bucket/_sum/_count", () => {
    expect(u("process_cpu_seconds_total")).toBe("seconds");
    expect(u("rpc_duration_milliseconds")).toBe("milliseconds");
    expect(u("http_request_duration_seconds_bucket")).toBe("seconds");
    expect(u("http_request_duration_seconds_sum")).toBe("seconds");
    expect(u("mem_bytes")).toBe("bytes");
    expect(u("cache_hit_ratio")).toBe("ratio");
    expect(u("cpu_percent")).toBe("percent");
  });
  it("a name ending in _count -> count", () => {
    expect(u("http_request_duration_seconds_count")).toBe("count");
  });
  it("no unit otherwise or when __name__ is not uniform", () => {
    expect(u("requests_total")).toBeUndefined();
    expect(inferUnit([n("a_bytes"), n("b_bytes")])).toBeUndefined();
  });
  it("OTLP unit wins; 1 -> none", () => {
    expect(u("x_bytes", "s")).toBe("seconds");
    expect(u("x_bytes", "1")).toBeUndefined();
    expect(u("x_bytes", "{request}")).toBe("bytes");
  });
});
