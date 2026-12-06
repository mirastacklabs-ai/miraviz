import { describe, expect, it } from "vitest";
import { MiravizError } from "@miraviz/core";
import { ndjsonLogs } from "../src/formats/ndjson-logs.js";
import { chunked, fixture, headBytes as head, logs, ms, opts, view } from "./util.js";

const line = (o: unknown): string => JSON.stringify(o);

describe("ndjson-logs", () => {
  it("parses VictoriaLogs output with _stream labels, newest first", async () => {
    const d = logs(await ndjsonLogs.parse(chunked(fixture("victorialogs.ndjson")), opts()));
    expect(view(d)).toEqual([
      [ms("2024-05-01T10:00:03Z"), "error", "crashed"],
      [ms("2024-05-01T10:00:02Z"), "debug", "ok"],
      [ms("2024-05-01T10:00:01.500Z"), "info", "started"],
    ]);
    expect({ ...d.entries[0]?.labels }).toEqual({ app: "api", host: 'h"1' });
    expect({ ...d.entries[1]?.labels }).toEqual({ app: "web" });
  });

  it("uses default field names and flattens the rest when there is no _stream", async () => {
    const src = [
      line({ ts: "2024-05-01 10:00:00", msg: "a", lvl: "dbg", user: { id: 7 }, ok: true, n: null }),
      line({ time: "2024-05-01T10:00:01+02:00", log: "b", severity: "crit" }),
    ].join("\n");
    const d = logs(await ndjsonLogs.parse(chunked(src), opts()));
    expect(d.entries[0]).toEqual({
      ts: ms("2024-05-01T10:00:00Z"),
      level: "dbg",
      labels: { ok: "true", "user.id": "7" },
      message: "a",
    });
    expect(d.entries[1]?.ts).toBe(ms("2024-05-01T08:00:01Z"));
    expect(d.entries[1]?.level).toBe("crit");
  });

  it("applies the epoch-magnitude rule", async () => {
    const t = 1714557601;
    const src = [t, t * 1000, t * 1e6, t * 1e9, String(t * 1000)]
      .map((x, i) => line({ "@timestamp": x, message: String(i) }))
      .join("\n");
    const d = logs(await ndjsonLogs.parse(chunked(src), opts()));
    expect(d.entries.map((e) => e.ts)).toEqual(Array(5).fill(t * 1000));
    expect(d.entries.map((e) => e.message)).toEqual(["0", "1", "2", "3", "4"]); // ties keep input order
  });

  it("keeps ms precision for ISO with fractions and treats a missing zone as UTC", async () => {
    const src = [
      line({ time: "2024-05-01T10:00:00.123456789Z", message: "a" }),
      line({ time: "2024-05-01T10:00:00.123", message: "b" }),
    ].join("\n");
    const d = logs(await ndjsonLogs.parse(chunked(src), opts()));
    expect(d.entries.map((e) => e.ts)).toEqual(Array(2).fill(ms("2024-05-01T10:00:00.123Z")));
    expect(d.entries.map((e) => e.message)).toEqual(["a", "b"]);
  });

  it("honours fieldMap and prefers its labels over _stream", async () => {
    const src = line({
      t: 1714557601000,
      m: "x",
      l: "warn",
      _stream: '{a="b"}',
      host: "h",
      other: 1,
    });
    const d = logs(
      await ndjsonLogs.parse(
        chunked(src),
        opts({ fieldMap: { time: "t", message: "m", level: "l", labels: ["host"] } }),
      ),
    );
    expect(d.entries).toEqual([
      { ts: 1714557601000, level: "warn", labels: { host: "h" }, message: "x" },
    ]);
  });

  it("falls back to flattened fields when _stream is malformed", async () => {
    const src = line({ _time: 1714557601000, _msg: "x", _stream: "{broken", a: "1" });
    const e = logs(await ndjsonLogs.parse(chunked(src), opts())).entries[0];
    expect({ ...e?.labels }).toEqual({ _stream: "{broken", a: "1" });
  });

  it("is safe against __proto__ keys in records and in _stream", async () => {
    const src =
      '{"@timestamp":1,"message":"m","__proto__":"x","n":{"__proto__":"y"}}\n' +
      '{"@timestamp":2,"message":"s","_stream":"{__proto__=\\"z\\"}"}';
    const d = logs(await ndjsonLogs.parse(chunked(src), opts()));
    expect(d.entries[1]?.labels["__proto__"]).toBe("x");
    expect(d.entries[1]?.labels["n.__proto__"]).toBe("y");
    expect(d.entries[0]?.labels["__proto__"]).toBe("z");
    expect(Object.getPrototypeOf(d.entries[0]?.labels)).toBeNull();
    expect(({} as Record<string, unknown>)["n.__proto__"]).toBeUndefined();
  });

  it("truncates to the newest maxLogLines in input order for ties", async () => {
    const src = Array.from({ length: 3000 }, (_, i) =>
      line({ ts: 1714557601000 + (i % 3), msg: `m${i}` }),
    ).join("\n");
    const d = logs(
      await ndjsonLogs.parse(
        chunked(src, 1000),
        opts({ limits: { ...opts().limits, maxLogLines: 4 } }),
      ),
    );
    expect(d.entries.map((e) => e.message)).toEqual(["m2", "m5", "m8", "m11"]);
    expect(d.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 4 }] });
  });

  it("streams: aborts at the byte cap without reading everything", async () => {
    let yielded = 0;
    async function* gen(): AsyncIterable<Uint8Array> {
      const enc = new TextEncoder();
      for (let i = 0; i < 1_000_000; i++) {
        yielded++;
        yield enc.encode(`{"ts":${1700000000000 + i},"msg":"x"}\n`);
      }
    }
    await expect(ndjsonLogs.parse(gen(), opts({ maxBytes: 2048 }))).rejects.toMatchObject({
      diagnostics: [{ code: "E_FILE_TOO_LARGE" }],
    });
    expect(yielded).toBeLessThan(200);
  });

  it("E_PARSE: invalid JSON line, non-object line, missing time, bad time", async () => {
    for (const s of [
      '{"ts":1,"msg":"a"}\n{oops',
      "[1]",
      '{"msg":"a"}',
      '{"ts":"soon","msg":"a"}',
      '{"ts":1}\n"str"',
    ]) {
      const e = await ndjsonLogs.parse(chunked(s), opts()).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(MiravizError);
      expect((e as MiravizError).diagnostics[0]?.code).toBe("E_PARSE");
    }
  });

  it("detect: first non-empty line is a JSON object", () => {
    expect(ndjsonLogs.detect({ head: head(fixture("victorialogs.ndjson")) })).toBe(true);
    expect(ndjsonLogs.detect({ head: head('\n\n{"a":1}\n') })).toBe(true);
    expect(ndjsonLogs.detect({ head: head('{"a":"b' + "x".repeat(70000)) })).toBe(true);
    expect(ndjsonLogs.detect({ head: head('{\n  "a": 1\n}') })).toBe(false);
    expect(ndjsonLogs.detect({ head: head("[1,2]") })).toBe(false);
    expect(ndjsonLogs.detect({ head: head("a,b\n1,2") })).toBe(false);
    expect(ndjsonLogs.detect({ head: head("") })).toBe(false);
  });
});
