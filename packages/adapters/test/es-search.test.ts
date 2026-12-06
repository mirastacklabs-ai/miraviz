import { describe, expect, it } from "vitest";
import { MiravizError } from "@miraviz/core";
import { esSearch } from "../src/formats/es-search.js";
import { chunked, fixture, headBytes as head, logs, ms, opts, view } from "./util.js";

const expected = [
  [ms("2024-05-01T10:00:02.250Z"), "error", "payment failed"],
  [ms("2024-05-01T10:00:01.000Z"), "INFO", "order created"],
  [ms("2024-05-01T10:00:01.000Z"), "warn", "same ts second"],
];

describe("es-search", () => {
  for (const name of ["es8", "es9", "opensearch2", "opensearch3"]) {
    it(`parses the ${name} _search shape`, async () => {
      const r = await esSearch.parse(chunked(fixture(`${name}-search.json`)), opts());
      expect(r.format).toBe("es-search");
      const d = logs(r);
      expect(view(d)).toEqual(expected);
      expect(d.truncation).toEqual({ truncated: false, hits: [] });
    });
    it(`detects ${name}`, () => {
      expect(esSearch.detect({ head: head(fixture(`${name}-search.json`)) })).toBe(true);
    });
  }

  it("flattens remaining scalars with dots, stringified, dropping arrays and used fields", async () => {
    const d = logs(await esSearch.parse(chunked(fixture("es8-search.json")), opts()));
    expect({ ...d.entries[0]?.labels }).toEqual({
      "http.status": "502",
      "log.logger": "pay",
      "service.name": "checkout",
    });
    expect(Object.keys(d.entries[0]?.labels ?? {})).toEqual([
      "http.status",
      "log.logger",
      "service.name",
    ]);
    expect(Object.getPrototypeOf(d.entries[0]?.labels)).toBeNull();
  });

  it("honours fieldMap (time, message, level, labels)", async () => {
    const body = JSON.stringify({
      hits: {
        hits: [
          { _source: { when: 1714557601, text: "t", sev: "ERR", a: "1", b: { c: 2 }, z: "no" } },
        ],
      },
    });
    const d = logs(
      await esSearch.parse(
        chunked(body),
        opts({
          fieldMap: {
            time: "when",
            message: "text",
            level: "sev",
            labels: ["a", "b.c", "missing"],
          },
        }),
      ),
    );
    expect(d.entries).toEqual([
      { ts: 1714557601000, level: "ERR", labels: { a: "1", "b.c": "2" }, message: "t" },
    ]);
  });

  it("caps remaining labels at 32 keys (first 32 sorted) and survives __proto__", async () => {
    const src: Record<string, unknown> = { "@timestamp": 1714557601000, message: "m" };
    for (let i = 0; i < 40; i++) src[`k${String(i).padStart(2, "0")}`] = i;
    const body = `{"hits":{"hits":[{"_source":${JSON.stringify(src).replace(
      "{",
      '{"__proto__":"x",',
    )}}]}}`;
    const e = logs(await esSearch.parse(chunked(body), opts())).entries[0];
    const keys = Object.keys(e?.labels ?? {});
    expect(keys).toHaveLength(32);
    expect(keys[0]).toBe("__proto__");
    expect(keys).toEqual([...keys].sort());
    expect(e?.labels["__proto__"]).toBe("x");
    expect(({} as Record<string, unknown>)["k00"]).toBeUndefined();
  });

  it("truncates to the newest maxLogLines and records the hit", async () => {
    const hits = Array.from({ length: 50 }, (_, i) => ({
      _source: { "@timestamp": 1714557600000 + i * 1000, message: `m${i}` },
    }));
    const body = JSON.stringify({ hits: { hits } });
    const d = logs(
      await esSearch.parse(
        chunked(body, 64),
        opts({ limits: { ...opts().limits, maxLogLines: 5 } }),
      ),
    );
    expect(d.entries.map((e) => e.message)).toEqual(["m49", "m48", "m47", "m46", "m45"]);
    expect(d.truncation).toEqual({ truncated: true, hits: [{ limit: "maxLogLines", max: 5 }] });
  });

  it("is deterministic across chunkings", async () => {
    const a = await esSearch.parse(chunked(fixture("es9-search.json"), 1), opts());
    const b = await esSearch.parse(chunked(fixture("es9-search.json"), 4096), opts());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("streams: stops reading once the byte cap is crossed", async () => {
    let yielded = 0;
    async function* gen(): AsyncIterable<Uint8Array> {
      const enc = new TextEncoder();
      yield enc.encode('{"hits":{"hits":[');
      for (let i = 0; i < 1_000_000; i++) {
        yielded++;
        yield enc.encode(`{"_source":{"@timestamp":${1700000000000 + i},"message":"x"}},`);
      }
    }
    await expect(esSearch.parse(gen(), opts({ maxBytes: 4096 }))).rejects.toMatchObject({
      diagnostics: [{ code: "E_FILE_TOO_LARGE" }],
    });
    expect(yielded).toBeLessThan(200);
  });

  it("E_PARSE: malformed JSON, hit without _source, no time, bad time, non-object", async () => {
    const bad = async (s: string): Promise<unknown> =>
      esSearch.parse(chunked(s), opts()).catch((e: unknown) => e);
    for (const s of [
      '{"hits":{"hits":[{"_source":',
      '{"hits":{"hits":[{"_id":"1"}]}}',
      '{"hits":{"hits":[{"_source":{"message":"m"}}]}}',
      '{"hits":{"hits":[{"_source":{"@timestamp":"yesterday","message":"m"}}]}}',
      "[1,2]",
    ]) {
      const e = await bad(s);
      expect(e).toBeInstanceOf(MiravizError);
      expect((e as MiravizError).diagnostics[0]?.code).toBe("E_PARSE");
    }
  });

  it("does not detect other JSON", () => {
    expect(esSearch.detect({ head: head('{"data":{"resultType":"streams"}}') })).toBe(false);
    expect(esSearch.detect({ head: head("not json") })).toBe(false);
  });
});
