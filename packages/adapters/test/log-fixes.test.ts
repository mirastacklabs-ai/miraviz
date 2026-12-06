import { describe, expect, it } from "vitest";
import { MiravizError } from "@miraviz/core";
import { epochToMs, parseLogTime, startsWithObject } from "../src/formats/log-common.js";
import { ndjsonLogs } from "../src/formats/ndjson-logs.js";
import { otlpLogs } from "../src/formats/otlp-logs.js";
import { lokiStreams } from "../src/formats/loki-streams.js";
import { esSearch } from "../src/formats/es-search.js";
import { chunked, fixture, logs, opts } from "./util.js";

const code = async (p: Promise<unknown>): Promise<string | undefined> =>
  p.then(
    () => undefined,
    (e: unknown) => (e as MiravizError).diagnostics[0]?.code,
  );
const nd = async (s: string) => logs(await ndjsonLogs.parse(chunked(s), opts())).entries;

describe("log time parsing", () => {
  it("seconds round to the nearest ms", () => {
    expect(epochToMs(1714557601.123)).toBe(1714557601123);
    expect(parseLogTime(1714557601.123)).toBe(1714557601123);
    expect(parseLogTime("1714557601.123")).toBe(1714557601123);
  });

  it("out-of-range or unsafe results are unusable", async () => {
    expect(parseLogTime(1e30)).toBeUndefined();
    expect(parseLogTime("1e30")).toBeUndefined();
    expect(parseLogTime("9".repeat(40))).toBeUndefined();
    expect(parseLogTime(1e22)).toBeUndefined();
    expect(parseLogTime("+275760-09-13T00:00:00.001Z")).toBeUndefined();
    expect(parseLogTime(8.64e21)).toBe(8.64e15);
    expect(await code(ndjsonLogs.parse(chunked('{"time":1e30,"message":"x"}'), opts()))).toBe(
      "E_PARSE",
    );
  });

  it("ISO with a space before the zone only replaces the date/time separator", () => {
    expect(parseLogTime("2024-05-01 10:00:00")).toBe(Date.parse("2024-05-01T10:00:00Z"));
    const r = parseLogTime("2024-05-01T10:00:00 +0100");
    expect(r === undefined || r === Date.parse("2024-05-01T09:00:00Z")).toBe(true);
    expect(parseLogTime("2024-05-01 10:00:00 +0100")).toBe(r);
  });

  it("long digit strings use exact BigInt division", () => {
    // 1714557601999999999 ns is 1714557601999 ms; a double would round up to ...602000
    expect(parseLogTime("1714557601999999999")).toBe(1714557601999);
    expect(parseLogTime("1714557602000000000")).toBe(1714557602000);
    expect(parseLogTime("17145576019999999")).toBe(17145576019999); // 17 digits = µs
    expect(parseLogTime("-1714557601999999999")).toBe(-1714557602000);
  });

  it("startsWithObject skips only one exact leading BOM", () => {
    const enc = new TextEncoder();
    expect(startsWithObject(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(' {"a":1}')]))).toBe(
      true,
    );
    expect(startsWithObject(new Uint8Array([0xef, 0x7b]))).toBe(false);
    expect(startsWithObject(new Uint8Array([0xbb, 0x7b]))).toBe(false);
    expect(startsWithObject(new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x7b]))).toBe(
      false,
    );
  });
});

describe("record-logs pick", () => {
  it("time: first candidate that parses; message/level skip empty strings", async () => {
    const [a] = await nd(
      '{"@timestamp":"","time":1714557601,"message":"","msg":"x","level":"","lvl":"warn"}',
    );
    expect(a?.ts).toBe(1714557601000);
    expect(a?.message).toBe("x");
    expect(a?.level).toBe("warn");
    const [b] = await nd('{"@timestamp":"nope","ts":1714557601,"message":"m"}');
    expect(b?.ts).toBe(1714557601000);
  });

  it("single-element arrays stand in for message/level but never become labels", async () => {
    const [e] = await nd('{"time":1000,"message":["hello"],"level":["info"],"tags":["a"],"k":"v"}');
    expect(e?.message).toBe("hello");
    expect(e?.level).toBe("info");
    expect({ ...e?.labels }).toEqual({ k: "v" });
    const [f] = await nd('{"time":1000,"message":["a","b"],"msg":"m"}');
    expect(f?.message).toBe("m");
  });

  it("unusable time still fails with E_PARSE", async () => {
    expect(await code(ndjsonLogs.parse(chunked('{"@timestamp":"","message":"x"}'), opts()))).toBe(
      "E_PARSE",
    );
  });
});

describe("otlp-logs fixes", () => {
  const BIG_NS = Number("1714557601123456789"); // beyond 2^53
  const wrap = (rec: unknown, extra: object = {}): string =>
    JSON.stringify({ resourceLogs: [{ ...extra, scopeLogs: [{ logRecords: [rec] }] }] });
  const run = async (s: string) => logs(await otlpLogs.parse(chunked(s), opts())).entries;

  it("accepts unsafe-integer JSON numbers for the time fields", async () => {
    const [a] = await run(wrap({ timeUnixNano: BIG_NS, body: { stringValue: "a" } }));
    expect(a?.ts).toBe(Math.floor(BIG_NS / 1e6));
    const [b] = await run(wrap({ observedTimeUnixNano: BIG_NS, body: { stringValue: "b" } }));
    expect(b?.ts).toBe(a?.ts);
  });

  it("rejects a nanosecond time beyond Date's range", async () => {
    expect(await code(otlpLogs.parse(chunked(wrap({ timeUnixNano: 1e30 })), opts()))).toBe(
      "E_PARSE",
    );
    expect(
      await code(otlpLogs.parse(chunked(wrap({ timeUnixNano: "9".repeat(40) })), opts())),
    ).toBe("E_PARSE");
  });

  it("maps SEVERITY_NUMBER_* enum names", async () => {
    const names = ["TRACE", "TRACE2", "DEBUG3", "INFO", "INFO4", "WARN2", "ERROR", "FATAL4"];
    const recs = names.map((n, i) => ({
      timeUnixNano: String(1714557601000000000n + BigInt(i)),
      severityNumber: `SEVERITY_NUMBER_${n}`,
      body: { stringValue: n },
    }));
    const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: recs }] }] });
    const d = logs(await otlpLogs.parse(chunked(body), opts()));
    expect(Object.fromEntries(d.entries.map((e) => [e.message, e.level]))).toEqual({
      TRACE: "trace",
      TRACE2: "trace",
      DEBUG3: "debug",
      INFO: "info",
      INFO4: "info",
      WARN2: "warn",
      ERROR: "error",
      FATAL4: "fatal",
    });
    const [x] = await run(
      wrap({ timeUnixNano: "1000000", severityNumber: "SEVERITY_NUMBER_BOGUS" }),
    );
    expect(x?.level).toBeUndefined();
  });

  it("scopeLogs present but not an array is E_PARSE; absent is fine", async () => {
    expect(await code(otlpLogs.parse(chunked('{"resourceLogs":[{"scopeLogs":{}}]}'), opts()))).toBe(
      "E_PARSE",
    );
    expect(await run('{"resourceLogs":[{}]}')).toEqual([]);
  });

  it("bounds anyValue recursion at depth 32", async () => {
    const nest = (n: number): unknown => {
      let v: unknown = { stringValue: "leaf" };
      for (let i = 0; i < n; i++) v = { arrayValue: { values: [v] } };
      return v;
    };
    const rec = (n: number): string =>
      wrap({ timeUnixNano: "1000000", attributes: [{ key: "k", value: nest(n) }] });
    expect(await run(rec(32))).toHaveLength(1);
    expect(await code(otlpLogs.parse(chunked(rec(33)), opts()))).toBe("E_PARSE");
    expect(await code(otlpLogs.parse(chunked(rec(200)), opts()))).toBe("E_PARSE");
  });

  it("is deterministic across chunk sizes", async () => {
    const a = await otlpLogs.parse(chunked(fixture("otlp-logs.json"), 1), opts());
    const b = await otlpLogs.parse(chunked(fixture("otlp-logs.json"), 4096), opts());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe("loki-streams fixes", () => {
  const body = (stream: object): string =>
    JSON.stringify({
      status: "success",
      data: { resultType: "streams", result: [{ stream, values: [["1000000", "m"]] }] },
    });

  it("empty level falls through to detected_level", async () => {
    const [e] = logs(
      await lokiStreams.parse(chunked(body({ level: "", detected_level: "warn" })), opts()),
    ).entries;
    expect(e?.level).toBe("warn");
  });

  it("data.result missing or not an array is E_PARSE; empty array is fine", async () => {
    const p = (s: string): Promise<unknown> => lokiStreams.parse(chunked(s), opts());
    expect(await code(p('{"status":"success","data":{"resultType":"streams"}}'))).toBe("E_PARSE");
    expect(await code(p('{"data":{"resultType":"streams","result":{}}}'))).toBe("E_PARSE");
    expect(await code(p('{"data":{"resultType":"streams","result":"x"}}'))).toBe("E_PARSE");
    expect(await code(p('{"status":"error","error":"boom"}'))).toBe("E_PARSE");
    expect(await code(p('{"status":"error","data":{"resultType":"streams"}}'))).toBe("E_PARSE");
    const d = logs(
      await lokiStreams.parse(chunked('{"data":{"resultType":"streams","result":[]}}', 3), opts()),
    );
    expect(d.entries).toEqual([]);
  });
});

describe("es-search fixes", () => {
  it("hits.hits missing or not an array is E_PARSE; empty array is fine", async () => {
    const p = (s: string): Promise<unknown> => esSearch.parse(chunked(s, 3), opts());
    expect(await code(p('{"hits":{"total":{"value":0}}}'))).toBe("E_PARSE");
    expect(await code(p('{"took":1}'))).toBe("E_PARSE");
    expect(await code(p('{"hits":{"hits":{}}}'))).toBe("E_PARSE");
    expect(await code(p('{"error":{"type":"x"},"status":500}'))).toBe("E_PARSE");
    const d = logs(await esSearch.parse(chunked('{"hits":{"total":0,"hits":[]}}', 2), opts()));
    expect(d.entries).toEqual([]);
  });
});
