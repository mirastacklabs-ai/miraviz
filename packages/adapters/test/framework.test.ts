import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import { ADAPTERS, detectFormat, parseFile, parseStream } from "../src/index.js";
import { countBytes } from "../src/util/bytes.js";
import { sniffJson } from "../src/util/sniff.js";
import { head, opts, rejects, stream } from "./util.js";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const fileOpts = (cwd: string, over: Record<string, unknown> = {}) => ({
  limits: FILE_LIMITS,
  maxBytes: MAX_FILE_BYTES,
  cwd,
  ...over,
});

describe("registry and detectFormat", () => {
  it("lists the metric adapters in detection order (3, 5, 13, 15)", () => {
    expect(ADAPTERS.map((a) => a.format)).toEqual([
      "prometheus-matrix",
      "otlp-metrics",
      "vm-export",
      "csv",
    ]);
    expect(ADAPTERS.every((a) => a.kind === "metric")).toBe(true);
  });

  it("detects each format; null for unknown", () => {
    expect(
      detectFormat(head(`{"status":"success","data":{"resultType":"matrix","result":[]}}`)),
    ).toBe("prometheus-matrix");
    expect(detectFormat(head(`{"resourceMetrics":[]}`))).toBe("otlp-metrics");
    expect(detectFormat(head(`{"metric":{},"values":[1],"timestamps":[1]}\n`))).toBe("vm-export");
    expect(detectFormat(head(`timestamp,value\n1,2\n`))).toBe("csv");
    expect(detectFormat(head(`hello`))).toBeNull();
    expect(detectFormat(head(``))).toBeNull();
  });

  it("first match wins on collisions", () => {
    // matrix (3) before otlp-metrics (5)
    expect(detectFormat(head(`{"resourceMetrics":[],"data":{"resultType":"matrix"}}`))).toBe(
      "prometheus-matrix",
    );
    // otlp-metrics (5) before vm-export (13)
    expect(
      detectFormat(head(`{"resourceMetrics":[],"metric":{},"values":[],"timestamps":[]}\n`)),
    ).toBe("otlp-metrics");
    // a Loki streams response is not a matrix
    expect(detectFormat(head(`{"data":{"resultType":"streams","result":[]}}`))).toBeNull();
  });

  it("a detect that throws is treated as no match", () => {
    expect(detectFormat({ head: null as unknown as Uint8Array })).toBeNull();
  });
});

describe("parseStream", () => {
  it("E_FORMAT_UNKNOWN for a format with no registered adapter", async () => {
    const e = await rejects(parseStream("pprof", stream("x"), opts()));
    expect(e.code).toBe("E_FORMAT_UNKNOWN");
  });
  it("is deterministic: same input gives identical output regardless of chunking", async () => {
    const text = `timestamp,k,value\n2,b,1\n1,a,1\n1,b,2\n`;
    const a = await parseStream("csv", stream(text), opts());
    const b = await parseStream("csv", stream(text, 3), opts());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe("countBytes", () => {
  it("passes chunks through and throws E_FILE_TOO_LARGE past maxBytes", async () => {
    const out: number[] = [];
    for await (const c of countBytes(stream("abcdef", 2), 6)) out.push(c.length);
    expect(out).toEqual([2, 2, 2]);
    const e = await rejects(
      (async () => {
        for await (const c of countBytes(stream("abcdefg", 2), 6)) void c;
      })(),
    );
    expect(e.code).toBe("E_FILE_TOO_LARGE");
  });
});

describe("sniffJson", () => {
  it("scans keys tolerantly in a cut-off head", () => {
    const s = sniffJson(`{"a":{"b":"x","c":[1,{"z":1}],"d":2},"e":"te`);
    expect(s.root).toBe("object");
    expect(s.complete).toBe(false);
    expect(s.keys.get("a.b")).toBe("x");
    expect(s.keys.has("a.c")).toBe(true);
    expect(s.keys.has("a.c.z")).toBe(false); // not through arrays
    expect(s.keys.get("a.d")).toBeNull();
    expect(s.keys.has("e")).toBe(false);
    expect(sniffJson(`{"a":1}`).complete).toBe(true);
    expect(sniffJson(`[1]`).root).toBe("array");
    expect(sniffJson(`xyz`).root).toBe("other");
  });
});

describe("parseFile", () => {
  const tmp = mkdtempSync(join(tmpdir(), "miraviz-adapters-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("loads a file with FileProvenance (relative POSIX path, detected format)", async () => {
    const r = await parseFile("csv-wide.csv", fileOpts(fixtures));
    expect(r.provenance).toEqual({ type: "file", file: "csv-wide.csv", format: "csv" });
    expect(r.dataset.kind).toBe("metric");
    const abs = await parseFile(join(fixtures, "prom-matrix.json"), fileOpts(fixtures));
    expect(abs.provenance).toEqual({
      type: "file",
      file: "prom-matrix.json",
      format: "prometheus-matrix",
    });
  });

  it("E_PATH for a path outside cwd (lexical and via symlink)", async () => {
    expect((await rejects(parseFile("../outside.csv", fileOpts(fixtures)))).code).toBe("E_PATH");
    expect((await rejects(parseFile("/etc/hosts", fileOpts(fixtures)))).code).toBe("E_PATH");
    const root = join(tmp, "proj");
    mkdirSync(root);
    const secret = join(tmp, "secret.csv");
    writeFileSync(secret, "timestamp,value\n1,2\n");
    symlinkSync(secret, join(root, "link.csv"));
    expect((await rejects(parseFile("link.csv", fileOpts(root)))).code).toBe("E_PATH");
  });

  it("E_FILE_NOT_FOUND for a missing file or a directory", async () => {
    expect((await rejects(parseFile("nope.csv", fileOpts(fixtures)))).code).toBe(
      "E_FILE_NOT_FOUND",
    );
    expect((await rejects(parseFile(".", fileOpts(fixtures)))).code).toBe("E_FILE_NOT_FOUND");
  });

  it("E_FILE_TOO_LARGE by stat, before reading", async () => {
    const e = await rejects(parseFile("csv-long.csv", fileOpts(fixtures, { maxBytes: 10 })));
    expect(e.code).toBe("E_FILE_TOO_LARGE");
    expect(e.message).toContain("csv-long.csv");
  });

  it("the size limit is inclusive", async () => {
    writeFileSync(join(tmp, "edge.csv"), "timestamp,value\n" + "1,2\n".repeat(100));
    const size = 16 + 4 * 100;
    expect((await parseFile("edge.csv", fileOpts(tmp, { maxBytes: size }))).dataset.kind).toBe(
      "metric",
    );
    expect((await rejects(parseFile("edge.csv", fileOpts(tmp, { maxBytes: size - 1 })))).code).toBe(
      "E_FILE_TOO_LARGE",
    );
  });

  it("E_FORMAT_UNKNOWN names the file", async () => {
    const e = await rejects(parseFile("unknown.txt", fileOpts(fixtures)));
    expect(e.code).toBe("E_FORMAT_UNKNOWN");
    expect(e.message).toContain("unknown.txt");
  });

  it("E_PARSE carries the path and format", async () => {
    writeFileSync(join(tmp, "bad.csv"), "timestamp,value\nsoon,1\n");
    const e = await rejects(parseFile("bad.csv", fileOpts(tmp)));
    expect(e.code).toBe("E_PARSE");
    expect(e.message).toContain('"bad.csv" is not valid csv');
  });
});
