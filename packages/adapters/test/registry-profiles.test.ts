import { describe, expect, it } from "vitest";
import { detectFormat, parseStream } from "../src/index.js";
import { OPTS, chunks, cpuPprof, gz } from "./helpers.js";

const enc = new TextEncoder();
const detect = (data: Uint8Array | string): string | null =>
  detectFormat({ head: typeof data === "string" ? enc.encode(data) : data });

const SCHEMA = "https://www.speedscope.app/file-format-schema.json";
const speedscope = JSON.stringify({
  $schema: SCHEMA,
  shared: { frames: [{ name: "main" }, { name: "work" }] },
  profiles: [{ type: "sampled", unit: "none", samples: [[0, 1]], weights: [2] }],
});
const cpuprofile = JSON.stringify({
  nodes: [
    { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2] },
    { id: 2, callFrame: { functionName: "work", url: "", lineNumber: 1 } },
  ],
  startTime: 0,
  endTime: 10,
  samples: [2, 2],
  timeDeltas: [1, 1],
});
const collapsed = "main;work 3\nmain;other 2\n";

describe("profile formats in the registry (§5.1.1 slots 2, 10, 11, 16)", () => {
  it("detects each profile format", () => {
    expect(detect(gz(cpuPprof()))).toBe("pprof");
    expect(detect(speedscope)).toBe("speedscope");
    expect(detect(cpuprofile)).toBe("cpuprofile");
    expect(detect(collapsed)).toBe("collapsed");
  });

  it("pprof (2) needs gzip: raw protobuf and gzipped JSON are not pprof", () => {
    expect(detect(cpuPprof())).toBeNull();
    expect(detect(gz(speedscope))).toBeNull();
  });

  it("speedscope (10) before cpuprofile (11): a speedscope file with a `nodes` key is speedscope", () => {
    const both = JSON.stringify({ $schema: SCHEMA, nodes: [], samples: [], timeDeltas: [] });
    expect(detect(both)).toBe("speedscope");
    expect(detect(cpuprofile)).toBe("cpuprofile");
  });

  it("profile JSON does not collide with metric/vm-export formats", () => {
    expect(detect('{"metric":{},"values":[1],"timestamps":[1]}\n')).toBe("vm-export");
    expect(detect('{"resourceMetrics":[]}')).toBe("otlp-metrics");
  });

  it("collapsed (16) after csv (15)", () => {
    expect(detect("timestamp,value\n1,2\n")).toBe("csv");
    expect(detect("a;b;c 10\n")).toBe("collapsed");
    expect(detect("just some text\n")).toBeNull();
  });

  it("parseStream round trip per format", async () => {
    const cases: Array<[string, Uint8Array | string]> = [
      ["pprof", gz(cpuPprof())],
      ["speedscope", speedscope],
      ["cpuprofile", cpuprofile],
      ["collapsed", collapsed],
    ];
    for (const [format, data] of cases) {
      const r = await parseStream(format as never, chunks(data, 13), OPTS);
      expect(r.format).toBe(format);
      expect(r.dataset.kind).toBe("profile");
    }
  });
});
