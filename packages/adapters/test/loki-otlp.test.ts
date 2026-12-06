import { describe, expect, it } from "vitest";
import { MiravizError } from "@miraviz/core";
import { lokiStreams } from "../src/formats/loki-streams.js";
import { otlpLogs } from "../src/formats/otlp-logs.js";
import { chunked, fixture, headBytes as head, logs, opts, view } from "./util.js";

const code = async (p: Promise<unknown>): Promise<string | undefined> =>
  p.then(
    () => undefined,
    (e: unknown) => (e as MiravizError).diagnostics[0]?.code,
  );

describe("loki-streams", () => {
  it("maps ns to floor ms, labels = stream, level from level/detected_level", async () => {
    const d = logs(await lokiStreams.parse(chunked(fixture("loki-streams.json")), opts()));
    expect(view(d)).toEqual([
      [1714557603123, "warn", "retrying"],
      [1714557602999, "error", "boom"],
      [1714557602999, undefined, "no level"],
      [1714557601000, "warn", "slow request"],
    ]);
    expect({ ...d.entries[0]?.labels }).toEqual({
      app: "api",
      detected_level: "warn",
      namespace: "prod",
    });
    expect(d.truncation.truncated).toBe(false);
  });

  it("is deterministic across chunk sizes and truncates to the newest lines", async () => {
    const a = await lokiStreams.parse(chunked(fixture("loki-streams.json"), 1), opts());
    const b = await lokiStreams.parse(chunked(fixture("loki-streams.json"), 100000), opts());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const t = logs(
      await lokiStreams.parse(
        chunked(fixture("loki-streams.json")),
        opts({ limits: { ...opts().limits, maxLogLines: 2 } }),
      ),
    );
    expect(t.entries.map((e) => e.message)).toEqual(["retrying", "boom"]);
    expect(t.truncation.hits).toEqual([{ limit: "maxLogLines", max: 2 }]);
  });

  it("handles __proto__ stream labels", async () => {
    const body =
      '{"data":{"resultType":"streams","result":[{"stream":{"__proto__":"x"},"values":[["1000000","m"]]}]}}';
    const e = logs(await lokiStreams.parse(chunked(body), opts())).entries[0];
    expect(e?.labels["__proto__"]).toBe("x");
    expect(Object.getPrototypeOf(e?.labels)).toBeNull();
  });

  it("E_PARSE / E_FILE_TOO_LARGE", async () => {
    const p = (s: string, o = opts()): Promise<unknown> => lokiStreams.parse(chunked(s), o);
    expect(await code(p('{"data":{"resultType":"streams","result":[{"stream":{}'))).toBe("E_PARSE");
    expect(await code(p('{"data":{"resultType":"matrix","result":[]}}'))).toBe("E_PARSE");
    expect(await code(p('{"data":{"result":[]}}'))).toBe("E_PARSE");
    expect(
      await code(
        p('{"data":{"resultType":"streams","result":[{"stream":{},"values":[["abc","x"]]}]}}'),
      ),
    ).toBe("E_PARSE");
    expect(
      await code(
        p('{"data":{"resultType":"streams","result":[{"stream":{},"values":[["1",5]]}]}}'),
      ),
    ).toBe("E_PARSE");
    expect(await code(p('{"data":{"resultType":"streams","result":[{"values":[]}]}}'))).toBe(
      "E_PARSE",
    );
    expect(await code(p(fixture("loki-streams.json").toString(), opts({ maxBytes: 100 })))).toBe(
      "E_FILE_TOO_LARGE",
    );
  });

  it("detect: data.resultType = streams only", () => {
    expect(lokiStreams.detect({ head: head(fixture("loki-streams.json")) })).toBe(true);
    expect(
      lokiStreams.detect({ head: head('{"status":"success","data":{"resultType":"matrix"}}') }),
    ).toBe(false);
    expect(lokiStreams.detect({ head: head("garbage") })).toBe(false);
  });
});

describe("otlp-logs", () => {
  it("maps time, severity, body and resource + log attributes", async () => {
    const d = logs(await otlpLogs.parse(chunked(fixture("otlp-logs.json")), opts()));
    expect(view(d)).toEqual([
      [1714557604000, "fatal", "fatal one"],
      [1714557603000, "error", "bad"],
      [1714557602000, "WARNING", '{"a":"1"}'],
      [1714557601000, "info", "hello"],
    ]);
    expect({ ...d.entries[3]?.labels }).toEqual({
      "http.status": "200",
      "k8s.pod": "p1",
      "service.name": "cart",
      tags: '["a"]',
    });
  });

  it("maps severityNumber 1-24 to the six levels; 0 and out-of-range give no level", async () => {
    const recs = [0, 1, 4, 5, 8, 9, 12, 13, 16, 17, 20, 21, 24, 25].map((n, i) => ({
      timeUnixNano: String(1714557601000000000n + BigInt(i)),
      severityNumber: n,
      body: { stringValue: String(n) },
    }));
    const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: recs }] }] });
    const d = logs(await otlpLogs.parse(chunked(body, 50), opts()));
    const byMsg = Object.fromEntries(d.entries.map((e) => [e.message, e.level]));
    expect(byMsg).toEqual({
      "0": undefined,
      "1": "trace",
      "4": "trace",
      "5": "debug",
      "8": "debug",
      "9": "info",
      "12": "info",
      "13": "warn",
      "16": "warn",
      "17": "error",
      "20": "error",
      "21": "fatal",
      "24": "fatal",
      "25": undefined,
    });
  });

  it("log attributes override resource attributes; __proto__ keys are safe", async () => {
    const body = JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: "a", value: { stringValue: "r" } },
              { key: "__proto__", value: { stringValue: "p" } },
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: "1000000",
                  attributes: [{ key: "a", value: { stringValue: "l" } }],
                },
              ],
            },
          ],
        },
      ],
    });
    const e = logs(await otlpLogs.parse(chunked(body), opts())).entries[0];
    expect(Object.keys(e?.labels ?? {})).toEqual(["__proto__", "a"]);
    expect(e?.labels["__proto__"]).toBe("p");
    expect(e?.labels["a"]).toBe("l");
    expect(Object.getPrototypeOf(e?.labels)).toBeNull();
    expect(e?.message).toBe("");
  });

  it("truncates to the newest lines", async () => {
    const recs = Array.from({ length: 20 }, (_, i) => ({
      timeUnixNano: String((i + 1) * 1000000),
      body: { stringValue: `m${i}` },
    }));
    const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: recs }] }] });
    const d = logs(
      await otlpLogs.parse(chunked(body), opts({ limits: { ...opts().limits, maxLogLines: 3 } })),
    );
    expect(d.entries.map((e) => e.message)).toEqual(["m19", "m18", "m17"]);
    expect(d.truncation.hits).toEqual([{ limit: "maxLogLines", max: 3 }]);
  });

  it("E_PARSE / E_FILE_TOO_LARGE", async () => {
    const p = (s: string, o = opts()): Promise<unknown> => otlpLogs.parse(chunked(s), o);
    expect(await code(p('{"resourceLogs":[{"scopeLogs":['))).toBe("E_PARSE");
    expect(await code(p('{"resourceLogs":[1]}'))).toBe("E_PARSE");
    expect(
      await code(
        p('{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"stringValue":"x"}}]}]}]}'),
      ),
    ).toBe("E_PARSE");
    expect(await code(p('{"resourceLogs":[{"scopeLogs":[{"logRecords":[5]}]}]}'))).toBe("E_PARSE");
    expect(await code(p("[]"))).toBe("E_PARSE");
    expect(await code(p(fixture("otlp-logs.json").toString(), opts({ maxBytes: 100 })))).toBe(
      "E_FILE_TOO_LARGE",
    );
  });

  it("detect: top-level resourceLogs only", () => {
    expect(otlpLogs.detect({ head: head(fixture("otlp-logs.json")) })).toBe(true);
    expect(otlpLogs.detect({ head: head('{"resourceMetrics":[]}') })).toBe(false);
    expect(otlpLogs.detect({ head: head('{"x":{"resourceLogs":[]}}') })).toBe(false);
    expect(otlpLogs.detect({ head: head('{"a":1,"resourceLogs":[{"scopeLo') })).toBe(true);
  });
});
