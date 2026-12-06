import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStream } from "../src/index.js";
import { vmExport } from "../src/formats/vm-export.js";
import { head, metric, opts, rejects, stream } from "./util.js";

const fixture = readFileSync(new URL("./fixtures/vm-export.jsonl", import.meta.url), "utf8");

describe("vm-export", () => {
  it("zips timestamps (ms) with values; null -> null; skips blank lines", async () => {
    const r = await parseStream("vm-export", stream(fixture), opts());
    expect(r.format).toBe("vm-export");
    const d = metric(r.dataset);
    expect(d.series.map((s) => s.labels["host"])).toEqual(["a", "b"]);
    expect(d.series[0]?.points).toEqual([
      [1700000000000, 0.5],
      [1700000015000, 0.7],
      [1700000030000, null],
    ]);
    expect(d.meta.step).toBe(15000);
  });

  it("truncates points to the latest N", async () => {
    const r = await parseStream(
      "vm-export",
      stream(fixture),
      opts({ limits: { ...opts().limits, maxPointsPerSeries: 2 } }),
    );
    const d = metric(r.dataset);
    expect(d.series[1]?.points.map((p) => p[1])).toEqual([1.7, 1.9]);
    expect(d.truncation.hits).toEqual([{ limit: "maxPointsPerSeries", max: 2 }]);
  });

  it("E_PARSE: bad JSON, length mismatch, missing arrays, bad timestamp, non-object", async () => {
    const bad = async (s: string): Promise<string> =>
      (await rejects(parseStream("vm-export", stream(s), opts()))).code;
    expect(await bad(`{"metric":{},"values":[1],"timestamps":[`)).toBe("E_PARSE");
    expect(await bad(`{"metric":{},"values":[1,2],"timestamps":[1]}`)).toBe("E_PARSE");
    expect(await bad(`{"metric":{},"values":[1]}`)).toBe("E_PARSE");
    expect(await bad(`{"metric":{},"values":[1],"timestamps":["x"]}`)).toBe("E_PARSE");
    expect(await bad(`[1]`)).toBe("E_PARSE");
    expect(await bad(`{"metric":"x","values":[1],"timestamps":[1]}`)).toBe("E_PARSE");
  });

  it("E_FILE_TOO_LARGE", async () => {
    const e = await rejects(parseStream("vm-export", stream(fixture), opts({ maxBytes: 50 })));
    expect(e.code).toBe("E_FILE_TOO_LARGE");
  });

  it("detects a first line with metric, values and timestamps", () => {
    const d = (s: string): boolean => vmExport.detect(head(s));
    expect(d(fixture)).toBe(true);
    expect(d(`\n\n${fixture}`)).toBe(true);
    expect(d(`{"metric":{},"values":[1]}\n`)).toBe(false); // complete line, no timestamps
    expect(d(`{"metric":{"a":"b"},"values":[1,2,3,4`)).toBe(false); // short head: the line is complete
    expect(d(`{"time":"x","msg":"y"}\n`)).toBe(false);
    expect(d(`not json`)).toBe(false);
    // a first line longer than the 64 KiB head: timestamps lie beyond it
    const long = `{"metric":{"a":"b"},"values":[${"1,".repeat(40000)}1],"timestamps":[1]}`;
    const cut = new TextEncoder().encode(long).subarray(0, 65536);
    expect(vmExport.detect({ head: cut })).toBe(true);
  });
});
