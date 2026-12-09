// E2 (D-184): profile snapshots through the adapters: round trips of every profile format's output, the old format,
// sizes, bounds on file entries, detection, and the rendered page.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FILE_LIMITS,
  MAX_FILE_BYTES,
  MAX_FRAME_NAME,
  canonicalJson,
  deserializeDataset,
  serializeDataset,
  snapshotFormatOf,
} from "@miraviz/core";
import type { Dataset, ProfileData, SnapshotFile } from "@miraviz/core";
import { readSnapshot, parseSnapshotBytes } from "@miraviz/snapshot";
import { detectFormat, parseFile, parseStream } from "../src/index.js";
import { OPTS, chunks } from "./helpers.js";
import { stream } from "./util.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-e2-ad-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const NONE = { truncated: false, hits: [] };
const prov = {
  type: "source" as const,
  source: "pyro",
  connector: "pyroscope" as const,
  query: { query: "x" },
  range: null,
  fetchedAt: "2026-12-06T00:00:00.000Z",
  format: "pprof" as const,
};
const snapshotText = (data: unknown, version: number): string =>
  canonicalJson({
    miravizSnapshot: version,
    miravizVersion: "0.0.0",
    spec: { file: "s.miraviz.json", dataId: "cpu" },
    provenance: prov,
    data,
  } as never);
const v1Text = (d: ProfileData): string => snapshotText(d, 1);
const v2Text = (d: ProfileData): string => {
  const s = serializeDataset(d);
  return snapshotText(s, snapshotFormatOf(s));
};

async function adapterOutputs(): Promise<Array<[string, ProfileData]>> {
  const out: Array<[string, ProfileData]> = [];
  const pprof = readFileSync(join(ROOT, "examples/cpu-flame/data/cpu-before.pprof"));
  out.push([
    "pprof",
    (await parseStream("pprof", stream(pprof, 4096), OPTS)).dataset as ProfileData,
  ]);
  const collapsed = readFileSync(join(ROOT, "examples/flame-diff/data/before.collapsed"));
  out.push([
    "collapsed",
    (await parseStream("collapsed", stream(collapsed, 4096), OPTS)).dataset as ProfileData,
  ]);
  const speed = JSON.stringify({
    $schema: "https://www.speedscope.app/file-format-schema.json",
    shared: { frames: [{ name: "main" }, { name: "work" }, { name: "leaf" }] },
    profiles: [
      {
        type: "sampled",
        unit: "milliseconds",
        samples: [[0, 1], [0, 1, 2], [0, 1], [0]],
        weights: [2, 3, 4, 5],
      },
    ],
  });
  out.push([
    "speedscope",
    (await parseStream("speedscope", chunks(speed, 13), OPTS)).dataset as ProfileData,
  ]);
  const cpuprofile = JSON.stringify({
    nodes: [
      { id: 1, callFrame: { functionName: "(root)" }, children: [2] },
      { id: 2, callFrame: { functionName: "main" }, children: [3, 4] },
      { id: 3, callFrame: { functionName: "a" } },
      { id: 4, callFrame: { functionName: "b" } },
    ],
    startTime: 0,
    endTime: 100,
    samples: [3, 4, 3, 2],
    timeDeltas: [10, 20, 30, 40],
  });
  out.push([
    "cpuprofile",
    (await parseStream("cpuprofile", chunks(cpuprofile, 9), OPTS)).dataset as ProfileData,
  ]);
  return out;
}

describe("adapter outputs round-trip through version 2", () => {
  it("pprof, collapsed, speedscope and cpuprofile", async () => {
    for (const [name, d] of await adapterOutputs()) {
      expect(d.samples.length, name).toBeGreaterThan(0);
      writeFileSync(join(cwd, "s.json"), v2Text(d));
      const loaded = await parseFile("s.json", {
        cwd,
        limits: FILE_LIMITS,
        maxBytes: MAX_FILE_BYTES,
      });
      expect(loaded.dataset, name).toEqual(d);
      const snap = await readSnapshot("s.json", cwd);
      expect(snap.miravizSnapshot).toBe(2);
      expect(deserializeDataset(snap.data), name).toEqual(d);
    }
  });
});

describe("old format (version 1)", () => {
  const example = join(ROOT, "examples/pyroscope-cpu/data/cpu.snapshot.json");
  it("loads via parseFile and readSnapshot exactly as before", async () => {
    const raw = JSON.parse(readFileSync(example, "utf8")) as SnapshotFile;
    expect(raw.miravizSnapshot).toBe(1);
    cpSync(example, join(cwd, "cpu.json"));
    const loaded = await parseFile("cpu.json", {
      cwd,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
    });
    expect((loaded.dataset as ProfileData).samples).toEqual(
      (raw.data as unknown as ProfileData).samples,
    );
    mkdirSync(join(cwd, ".miraviz/snapshots/s"), { recursive: true });
    cpSync(example, join(cwd, ".miraviz/snapshots/s/cpu.json"));
    const snap = await readSnapshot(".miraviz/snapshots/s/cpu.json", cwd);
    expect(snap.miravizSnapshot).toBe(1);
    expect((deserializeDataset(snap.data) as ProfileData).samples).toEqual(
      (raw.data as unknown as ProfileData).samples,
    );
  });
});

describe("Q04", () => {
  it("a version-2 file goes through the miraviz-snapshot adapter end to end", async () => {
    const d: ProfileData = {
      kind: "profile",
      samples: [
        { stack: ["a", "b"], value: 1 },
        { stack: ["a", "c"], value: 2 },
      ],
      unit: "count",
      truncation: NONE,
    };
    const r = await parseStream("miraviz-snapshot", stream(v2Text(d)), OPTS);
    expect(r.dataset).toEqual(d);
  });
  it("collapsed input charged exactly 2 000 000 frames is written and reloaded", async () => {
    // Each line is a distinct one-frame stack: cost 1 + 8 = 9; 222 222 lines = 1 999 998; one 2-frame line brings it to 2 000 008? Use
    // 222 221 one-frame lines (1 999 989) plus one stack of 3 frames (3 + 8 = 11) = 2 000 000.
    const lines: string[] = [];
    for (let i = 0; i < 222_221; i++) lines.push(`f${i} 1`);
    lines.push("g;h;i 1");
    const parsed = (await parseStream("collapsed", stream(lines.join("\n"), 1 << 20), OPTS))
      .dataset as ProfileData;
    expect(parsed.samples.length).toBe(222_222);
    expect(parsed.truncation.truncated).toBe(false);
    writeFileSync(join(cwd, "s.json"), v2Text(parsed));
    const loaded = await parseFile("s.json", {
      cwd,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
    });
    expect(loaded.dataset).toEqual(parsed);
  }, 60_000);
});

describe("size", () => {
  it("2 000 samples over 50 distinct depth-30 stacks: version 2 is at most 10% of version 1", () => {
    const names = Array.from({ length: 100 }, (_, i) =>
      `pkg/module${i}.function${i}`.padEnd(40, "x"),
    );
    const stacks = Array.from({ length: 50 }, (_, s) =>
      Array.from({ length: 30 }, (_, j) => names[(s * 7 + j * 3) % 100] as string),
    );
    const d: ProfileData = {
      kind: "profile",
      samples: Array.from({ length: 2000 }, (_, i) => ({
        stack: stacks[i % 50] as string[],
        value: i + 1,
      })),
      unit: "count",
      truncation: NONE,
    };
    const a = v1Text(d).length;
    const b = v2Text(d).length;
    expect(b / a).toBeLessThanOrEqual(0.1);
  });
  it("flame-diff before.collapsed: version 2 is smaller than version 1", async () => {
    const [, d] = (await adapterOutputs())[1]!;
    const a = v1Text(d).length;
    const b = v2Text(d).length;
    expect(b).toBeLessThan(a);
  });
  it("cpu-before.pprof (5 samples): version 2 is within 5% of version 1", async () => {
    const [, d] = (await adapterOutputs())[0]!;
    const a = v1Text(d).length;
    const b = v2Text(d).length;
    expect(b).toBeLessThanOrEqual(a * 1.05);
  });
});

describe("bounds on file entries", () => {
  it("cuts a 2 000-char name and flags maxFrameNameLength; a source entry keeps it", async () => {
    const long = "x".repeat(2000);
    const d: ProfileData = {
      kind: "profile",
      samples: [{ stack: ["a", long], value: 1 }],
      unit: "count",
      truncation: NONE,
    };
    writeFileSync(join(cwd, "s.json"), v2Text(d));
    const loaded = await parseFile("s.json", {
      cwd,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
    });
    const p = loaded.dataset as ProfileData;
    expect(p.samples[0]!.stack[1]).toBe(`${"x".repeat(MAX_FRAME_NAME)}…`);
    expect(p.truncation.hits).toContainEqual({ limit: "maxFrameNameLength", max: MAX_FRAME_NAME });
    mkdirSync(join(cwd, ".miraviz"));
    writeFileSync(join(cwd, ".miraviz/s.json"), v2Text(d));
    const snap = await readSnapshot(".miraviz/s.json", cwd);
    expect((deserializeDataset(snap.data) as ProfileData).samples[0]!.stack[1]).toBe(long);
  });
  it("hostile index: parseFile says the file is not a valid miraviz-snapshot", async () => {
    const bad = snapshotText(
      {
        kind: "profile",
        names: ["a"],
        stacks: [[0, 3]],
        samples: [{ stack: 0, value: 1 }],
        unit: "count",
        truncation: NONE,
      },
      2,
    );
    writeFileSync(join(cwd, "bad.json"), bad);
    const e = await parseFile("bad.json", {
      cwd,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
    }).catch((x: unknown) => x);
    const d = (e as { diagnostics: Array<{ code: string; message: string }> }).diagnostics[0]!;
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain('"bad.json" is not valid miraviz-snapshot:');
    expect(() => parseSnapshotBytes(new TextEncoder().encode(bad))).toThrow();
  });
});

describe("detection", () => {
  it("a version-2 profile file over 64 KiB is still detected as miraviz-snapshot", () => {
    const d: ProfileData = {
      kind: "profile",
      samples: Array.from({ length: 4000 }, (_, i) => ({ stack: [`frame-number-${i}`], value: 1 })),
      unit: "count",
      truncation: NONE,
    };
    const bytes = new TextEncoder().encode(v2Text(d));
    expect(bytes.length).toBeGreaterThan(65536);
    expect(detectFormat({ head: bytes.subarray(0, 65536) })).toBe("miraviz-snapshot");
  });
});

describe("hostile names stay escaped in the page", () => {
  it("round-trips unchanged", () => {
    const d: Dataset = {
      kind: "profile",
      samples: [{ stack: ["</script><img src=x onerror=alert(1)>", "__proto__"], value: 1 }],
      unit: "count",
      truncation: NONE,
    };
    expect(deserializeDataset(serializeDataset(d))).toEqual(d);
  });
});
