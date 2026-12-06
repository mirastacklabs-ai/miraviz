import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADAPTERS, parseStream } from "../src/index.js";
import { prometheusMatrix } from "../src/formats/prometheus-matrix.js";
import { head, metric, opts, rejects, stream } from "./util.js";

const fixture = readFileSync(new URL("./fixtures/prom-matrix.json", import.meta.url), "utf8");

describe("prometheus-matrix", () => {
  it("is registered", () => {
    expect(ADAPTERS.map((a) => a.format)).toContain("prometheus-matrix");
  });

  it("maps samples, NaN and +-Inf to null, labels from metric", async () => {
    const r = await parseStream("prometheus-matrix", stream(fixture), opts());
    expect(r.format).toBe("prometheus-matrix");
    const d = metric(r.dataset);
    expect(d.series).toHaveLength(2);
    expect(d.series[0]?.labels).toEqual({
      __name__: "http_requests_total",
      code: "200",
      job: "api",
    });
    expect(Object.getPrototypeOf(d.series[0]?.labels)).toBeNull();
    expect(d.series[0]?.points).toEqual([
      [1700000000000, 10],
      [1700000015000, 12],
      [1700000030000, 15],
      [1700000045000, null],
    ]);
    expect(d.series[1]?.points.map((p) => p[1])).toEqual([0, 1, null, null]);
    expect(d.truncation).toEqual({ truncated: false, hits: [] });
    expect(d.meta.type).toBe("counter"); // name rule: _total
    expect(d.meta.step).toBe(15000);
    expect(d.meta.unit).toBeUndefined();
  });

  it("rounds fractional second timestamps to ms", async () => {
    const doc = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":[[1700000000.1236,"1"]]}]}}`;
    const d = metric((await parseStream("prometheus-matrix", stream(doc), opts())).dataset);
    expect(d.series[0]?.points[0]?.[0]).toBe(1700000000124);
  });

  it("parses Loki / VictoriaLogs stats matrices and an empty result", async () => {
    const loki = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"level":"error"},"values":[[1,"3"]]}],"stats":{"summary":{"x":1}}}}`;
    const d = metric((await parseStream("prometheus-matrix", stream(loki), opts())).dataset);
    expect(d.series[0]?.labels).toEqual({ level: "error" });
    const empty = `{"status":"success","data":{"resultType":"matrix","result":[]}}`;
    expect(
      metric((await parseStream("prometheus-matrix", stream(empty), opts())).dataset).series,
    ).toEqual([]);
  });

  it("sorts series canonically regardless of input order", async () => {
    const mk = (n: string): string => `{"metric":{"a":"${n}"},"values":[[1,"1"]]}`;
    const doc = `{"data":{"resultType":"matrix","result":[${mk("c")},${mk("a")},${mk("b")}]}}`;
    const d = metric((await parseStream("prometheus-matrix", stream(doc), opts())).dataset);
    expect(d.series.map((s) => s.labels["a"])).toEqual(["a", "b", "c"]);
  });

  it("merges duplicate label sets; later sample wins on equal timestamps; sorts points", async () => {
    const doc = `{"data":{"resultType":"matrix","result":[{"metric":{"a":"1"},"values":[[3,"3"],[1,"1"]]},{"metric":{"a":"1"},"values":[[1,"9"],[2,"2"]]}]}}`;
    const d = metric((await parseStream("prometheus-matrix", stream(doc), opts())).dataset);
    expect(d.series).toHaveLength(1);
    expect(d.series[0]?.points).toEqual([
      [1000, 9],
      [2000, 2],
      [3000, 3],
    ]);
  });

  it("truncates series (first N in input order) and points (latest N), recording hits", async () => {
    const pts = (n: number): string =>
      JSON.stringify(Array.from({ length: n }, (_, i) => [i + 1, String(i)]));
    const doc = `{"data":{"resultType":"matrix","result":[{"metric":{"s":"z"},"values":${pts(10)}},{"metric":{"s":"y"},"values":${pts(2)}},{"metric":{"s":"x"},"values":${pts(2)}}]}}`;
    const r = await parseStream(
      "prometheus-matrix",
      stream(doc),
      opts({ limits: { ...opts().limits, maxSeries: 2, maxPointsPerSeries: 4 } }),
    );
    const d = metric(r.dataset);
    expect(d.series.map((s) => s.labels["s"])).toEqual(["y", "z"]); // z,y kept, sorted canonically
    expect(d.series[1]?.points.map((p) => p[1])).toEqual([6, 7, 8, 9]); // latest 4
    expect(d.truncation).toEqual({
      truncated: true,
      hits: [
        { limit: "maxPointsPerSeries", max: 4 },
        { limit: "maxSeries", max: 2 },
      ],
    });
  });

  it("applies the metricTypeOverride", async () => {
    const d = metric(
      (
        await parseStream(
          "prometheus-matrix",
          stream(fixture),
          opts({ metricTypeOverride: "gauge" }),
        )
      ).dataset,
    );
    expect(d.meta.type).toBe("gauge");
  });

  it("E_PARSE: malformed JSON, wrong resultType, error status, bad sample, non-object root", async () => {
    const bad = async (doc: string): Promise<string> =>
      (await rejects(parseStream("prometheus-matrix", stream(doc), opts()))).code;
    expect(await bad(`{"data":{"resultType":"matrix","result":[`)).toBe("E_PARSE");
    expect(await bad(`{"data":{"resultType":"vector","result":[]}}`)).toBe("E_PARSE");
    expect(
      await bad(`{"status":"error","error":"boom","data":{"resultType":"matrix","result":[]}}`),
    ).toBe("E_PARSE");
    expect(
      await bad(`{"data":{"resultType":"matrix","result":[{"metric":{},"values":[[1,"abc"]]}]}}`),
    ).toBe("E_PARSE");
    expect(
      await bad(`{"data":{"resultType":"matrix","result":[{"metric":{},"values":[["x","1"]]}]}}`),
    ).toBe("E_PARSE");
    expect(await bad(`{"data":{"resultType":"matrix","result":[{"metric":{}}]}}`)).toBe("E_PARSE");
    expect(await bad(`{"data":{"resultType":"matrix","result":{}}}`)).toBe("E_PARSE");
    expect(await bad(`[1,2]`)).toBe("E_PARSE");
  });

  it("E_FILE_TOO_LARGE once cumulative bytes exceed maxBytes, before the stream is exhausted", async () => {
    let pulled = 0;
    async function* big(): AsyncIterable<Uint8Array> {
      yield new TextEncoder().encode(`{"data":{"resultType":"matrix","result":[`);
      for (let i = 0; i < 1000; i++) {
        pulled++;
        yield new TextEncoder().encode(`{"metric":{"i":"${i}"},"values":[[1,"1"]]},`);
      }
    }
    const err = await rejects(parseStream("prometheus-matrix", big(), opts({ maxBytes: 500 })));
    expect(err.code).toBe("E_FILE_TOO_LARGE");
    expect(pulled).toBeLessThan(50);
  });

  it("detects data.resultType matrix only", () => {
    const d = (s: string): boolean => prometheusMatrix.detect(head(s));
    expect(d(fixture)).toBe(true);
    expect(d(`{"status":"success","data":{"resultType":"matrix"`)).toBe(true); // cut off head
    expect(d(`{"data":{"resultType":"streams","result":[]}}`)).toBe(false);
    expect(d(`{"data":{"result":[{"resultType":"matrix"}]}}`)).toBe(false);
    expect(d(`[1]`)).toBe(false);
    expect(d(``)).toBe(false);
  });

  it("streams a large document without buffering it whole", async () => {
    const series = 200;
    const per = 2000;
    async function* gen(): AsyncIterable<Uint8Array> {
      const enc = new TextEncoder();
      yield enc.encode(`{"status":"success","data":{"resultType":"matrix","result":[`);
      for (let s = 0; s < series; s++) {
        const vals = Array.from({ length: per }, (_, i) => `[${1700000000 + i * 15},"${i}"]`).join(
          ",",
        );
        yield enc.encode(`${s ? "," : ""}{"metric":{"s":"${s}"},"values":[${vals}]}`);
      }
      yield enc.encode(`]}}`);
    }
    const d = metric((await parseStream("prometheus-matrix", gen(), opts())).dataset);
    expect(d.series).toHaveLength(series);
    expect(d.series[0]?.points).toHaveLength(per);
  });
});
