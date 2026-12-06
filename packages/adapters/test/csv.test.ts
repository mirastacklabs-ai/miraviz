import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStream } from "../src/index.js";
import { csv } from "../src/formats/csv.js";
import { epochToMs, isoToMs, toEpochMs } from "../src/util/time.js";
import { readCsvRows } from "../src/util/csv.js";
import { head, metric, opts, rejects, stream } from "./util.js";

const fx = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const parse = async (text: string, o = opts()) =>
  metric((await parseStream("csv", stream(text, 5), o)).dataset);

describe("epoch magnitude and ISO", () => {
  it("applies < 1e11 s, < 1e14 ms, < 1e17 us, else ns", () => {
    expect(epochToMs(1700000000)).toBe(1700000000000);
    expect(epochToMs(1700000000.5)).toBe(1700000000500);
    expect(epochToMs(99999999999)).toBe(99999999999000);
    expect(epochToMs(1e11)).toBe(1e11);
    expect(epochToMs(1700000000123)).toBe(1700000000123);
    expect(epochToMs(99999999999999)).toBe(99999999999999);
    expect(epochToMs(1e14)).toBe(1e11);
    expect(epochToMs(1700000000123456)).toBe(1700000000123);
    expect(epochToMs(1e17)).toBe(1e11);
    expect(epochToMs(Number("1700000000123456789"))).toBe(1700000000123);
  });
  it("keeps integer ns precision from text", () => {
    expect(toEpochMs("1700000000123456789")).toBe(1700000000123);
  });
  it("parses ISO with zone, offset and missing zone as UTC", () => {
    expect(isoToMs("2024-01-01T00:00:00Z")).toBe(1704067200000);
    expect(isoToMs("2024-01-01T00:00:00")).toBe(1704067200000);
    expect(isoToMs("2024-01-01 00:00:00.5")).toBe(1704067200500);
    expect(isoToMs("2024-01-01T02:00:00+02:00")).toBe(1704067200000);
    expect(isoToMs("2024-01-01")).toBe(1704067200000);
    expect(isoToMs("2024-02-30T00:00:00Z")).toBeNull();
    expect(isoToMs("nope")).toBeNull();
    expect(() => toEpochMs("nope")).toThrow();
  });
});

describe("csv reader", () => {
  const rows = async (s: string, size = 3) => {
    const out: string[][] = [];
    for await (const r of readCsvRows(stream(s, size), { maxBytes: 1e9 })) out.push(r.cells);
    return out;
  };
  it("handles quotes, escaped quotes, embedded newlines, CRLF, BOM and blank lines, across chunk cuts", async () => {
    const text = '﻿a,b\r\n"x,y","he said ""hi"""\r\n\r\n"l1\nl2",z\n';
    for (const size of [1, 2, 3, 5, 100]) {
      expect(await rows(text, size)).toEqual([
        ["a", "b"],
        ["x,y", 'he said "hi"'],
        ["l1\nl2", "z"],
      ]);
    }
  });
  it("keeps a trailing row without newline and an empty quoted last field", async () => {
    expect(await rows('a,b\n1,""')).toEqual([
      ["a", "b"],
      ["1", ""],
    ]);
    expect(await rows("a,b\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
  it("E_PARSE on an unterminated quote and invalid UTF-8", async () => {
    await expect(rows('a\n"abc')).rejects.toMatchObject({ diagnostics: [{ code: "E_PARSE" }] });
    const gen = readCsvRows(stream(new Uint8Array([97, 44, 0xff, 10])), { maxBytes: 100 });
    await expect(gen[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      diagnostics: [{ code: "E_PARSE" }],
    });
  });
});

describe("csv adapter", () => {
  it("long format: one series per distinct label tuple", async () => {
    const d = await parse(fx("csv-long.csv"));
    expect(d.series.map((s) => s.labels)).toEqual([
      { region: "eu", service: "api" },
      { region: "us", service: "api" },
    ]);
    expect(d.series[0]?.points).toEqual([
      [1704067200000, 1.5],
      [1704067260000, 1.75],
    ]);
    expect(d.series[1]?.points[1]).toEqual([1704067260000, null]);
    expect(d.meta.step).toBe(60000);
  });

  it("wide format: each non-time column is a series {series: header}; empty cell -> null", async () => {
    const d = await parse(fx("csv-wide.csv"));
    expect(d.series.map((s) => s.labels)).toEqual([{ series: "cpu" }, { series: "mem" }]);
    expect(d.series[0]?.points[0]).toEqual([1700000000000, 0.1]);
    expect(d.series[1]?.points[1]).toEqual([1700000060000, null]);
  });

  it("matches headers case-insensitively and omits empty label values", async () => {
    const d = await parse("Time,Host,VALUE\n1700000000,,3\n1700000001,a,4\n");
    expect(d.series.map((s) => s.labels)).toEqual([{ Host: "a" }, {}]);
  });

  it("sorts unsorted rows and keeps the latest point on duplicate timestamps", async () => {
    const d = await parse("timestamp,value\n3,3\n1,1\n1,9\n");
    expect(d.series[0]?.points).toEqual([
      [1000, 9],
      [3000, 3],
    ]);
  });

  it("truncates series and points", async () => {
    const text = "timestamp,k,value\n1,a,1\n2,a,2\n3,a,3\n1,b,1\n1,c,1\n";
    const d = await parse(
      text,
      opts({ limits: { ...opts().limits, maxSeries: 2, maxPointsPerSeries: 2 } }),
    );
    expect(d.series.map((s) => s.labels["k"])).toEqual(["a", "b"]);
    expect(d.series[0]?.points.map((p) => p[1])).toEqual([2, 3]);
    expect(d.truncation.hits).toEqual([
      { limit: "maxPointsPerSeries", max: 2 },
      { limit: "maxSeries", max: 2 },
    ]);
  });

  it("header only gives an empty dataset", async () => {
    expect((await parse("timestamp,value\n")).series).toEqual([]);
  });

  it("E_PARSE: no time column, ragged row, bad time, bad number, empty file", async () => {
    const code = async (t: string): Promise<string> =>
      (await rejects(parseStream("csv", stream(t), opts()))).code;
    expect(await code("a,b\n1,2\n")).toBe("E_PARSE");
    expect(await code("timestamp,value\n1,2,3\n")).toBe("E_PARSE");
    expect(await code("timestamp,value\nsoon,2\n")).toBe("E_PARSE");
    expect(await code("timestamp,value\n1,abc\n")).toBe("E_PARSE");
    expect(await code("")).toBe("E_PARSE");
  });

  it("E_FILE_TOO_LARGE", async () => {
    const e = await rejects(parseStream("csv", stream(fx("csv-long.csv")), opts({ maxBytes: 20 })));
    expect(e.code).toBe("E_FILE_TOO_LARGE");
  });

  it("detects a comma-separated first line with a timestamp or time column", () => {
    const d = (s: string): boolean => csv.detect(head(s));
    expect(d("timestamp,value\n1,2")).toBe(true);
    expect(d("﻿a,TIME,b\n")).toBe(true);
    expect(d('"time",x\n')).toBe(true);
    expect(d("time\n1\n")).toBe(false); // not comma-separated
    expect(d("a,b\n1,2")).toBe(false);
    expect(d("")).toBe(false);
  });
});

describe("csv chunk-split invariance", () => {
  it("every single split point (and 1-byte chunks) gives identical output", async () => {
    const text =
      "\uFEFFtimestamp,host,msg,value\r\n" +
      '1700000000,"a,b","say ""hi""\nnext",1\r\n' +
      '1700000015,c,"x\r\ny",2\n' +
      "1700000030,d,é€😀,3\r";
    const bytes = new TextEncoder().encode(text);
    const whole = JSON.stringify(await parseStream("csv", stream(bytes, bytes.length), opts()));
    for (let i = 1; i < bytes.length; i++) {
      const parts = (async function* () {
        yield bytes.subarray(0, i);
        yield bytes.subarray(i);
      })();
      expect(JSON.stringify(await parseStream("csv", parts, opts()))).toBe(whole);
    }
    expect(JSON.stringify(await parseStream("csv", stream(bytes, 1), opts()))).toBe(whole);
  });
});
