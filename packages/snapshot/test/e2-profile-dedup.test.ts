// E2 (D-184): profile snapshots (version 2) store each distinct frame name and each distinct stack once.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_FRAME_NAME, MAX_TOTAL_FRAMES, canonicalJson } from "@miraviz/core";
import type { Dataset, ProfileData, SerializedDataset, SnapshotFile } from "@miraviz/core";
import {
  deserializeDataset,
  parseSnapshotBytes,
  readSnapshot,
  serializeDataset,
  snapshotFormatOf,
  writeSnapshot,
  type SnapshotBounds,
} from "../src/index.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-e2-"));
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
const file = (data: unknown, version: number = 2): SnapshotFile =>
  ({
    miravizSnapshot: version,
    miravizVersion: "0.0.0",
    spec: { file: "a/x.miraviz.json", dataId: "cpu" },
    provenance: prov,
    data,
  }) as SnapshotFile;
const enc = (f: unknown): Uint8Array => new TextEncoder().encode(canonicalJson(f as never));
const prof = (samples: Array<{ stack: string[]; value: number }>): ProfileData => ({
  kind: "profile",
  samples,
  unit: "count",
  truncation: NONE,
});
const v2 = (over: Record<string, unknown> = {}, version = 2): Uint8Array =>
  enc(
    file(
      {
        kind: "profile",
        names: ["a", "b"],
        stacks: [[0, 1]],
        samples: [{ stack: 0, value: 1 }],
        unit: "count",
        truncation: NONE,
        ...over,
      },
      version,
    ),
  );

/** Cut as the adapters do (code points), enough for the bounded-read tests. */
const cut = (n: string): string => {
  const cps = [...n];
  return cps.length <= MAX_FRAME_NAME ? n : `${cps.slice(0, MAX_FRAME_NAME).join("")}…`;
};
const BOUNDS: SnapshotBounds = {
  limits: {
    maxSeries: 500,
    maxPointsPerSeries: 200000,
    maxLogLines: 100000,
    maxSpansPerTrace: 10000,
    maxTracesPerSearch: 100,
  },
  maxStackDepth: 100_000,
  maxTotalFrames: MAX_TOTAL_FRAMES,
  sampleFrameCost: 8,
  cutFrameName: cut,
  profileTruncation: (d, n) => ({
    truncated: d || n,
    hits: [
      ...(d ? [{ limit: "maxStackDepth" as const, max: 100_000 }] : []),
      ...(n ? [{ limit: "maxFrameNameLength" as const, max: MAX_FRAME_NAME }] : []),
    ],
  }),
};

const roundTrip = (d: Dataset): Dataset => {
  const s = serializeDataset(d);
  const back = parseSnapshotBytes(enc(file(s, snapshotFormatOf(s)))).data;
  return deserializeDataset(back);
};

describe("round trip", () => {
  const shared = ["main", "a", "b"];
  const cases: Array<[string, ProfileData]> = [
    ["empty profile", prof([])],
    ["empty stack", prof([{ stack: [], value: 3 }])],
    [
      "separate arrays with the same stack",
      prof([
        { stack: ["a", "b"], value: 1 },
        { stack: ["a", "b"], value: 2 },
        { stack: ["b", "a"], value: 3 },
      ]),
    ],
    [
      "shared arrays",
      prof([
        { stack: shared, value: 1 },
        { stack: shared, value: 2 },
      ]),
    ],
    [
      "hostile and astral names",
      prof([
        { stack: ["__proto__", "constructor", "😀𝒳", "</script><img onerror=x>"], value: 1 },
        { stack: ["__proto__"], value: 2 },
      ]),
    ],
    [
      "truncation hits",
      {
        kind: "profile",
        samples: [{ stack: ["a"], value: 1 }],
        unit: "cpu-ns",
        truncation: { truncated: true, hits: [{ limit: "maxStackDepth", max: 100000 }] },
      },
    ],
  ];
  it.each(cases)("%s", (_n, d) => {
    expect(roundTrip(d)).toEqual(d);
    const s = serializeDataset(d);
    expect(snapshotFormatOf(s)).toBe(2);
  });
  it("loaded samples that share a stack index share one array", () => {
    const back = roundTrip(
      prof([
        { stack: ["a", "b"], value: 1 },
        { stack: ["a", "b"], value: 2 },
      ]),
    ) as ProfileData;
    expect(back.samples[0]!.stack).toBe(back.samples[1]!.stack);
  });
  it("other kinds stay version 1, byte-identical", () => {
    const m: Dataset = {
      kind: "metric",
      series: [],
      meta: { type: "gauge" },
      truncation: NONE,
    };
    expect(serializeDataset(m)).toBe(m);
    expect(snapshotFormatOf(serializeDataset(m))).toBe(1);
  });
});

describe("exact encoding", () => {
  it("is canonical and in first-seen (not sorted) order", () => {
    const s = serializeDataset(
      prof([
        { stack: ["z", "y"], value: 5 },
        { stack: ["a", "z"], value: 1 },
        { stack: ["z", "y"], value: 2 },
      ]),
    );
    expect(canonicalJson(s as never)).toBe(
      '{"kind":"profile","names":["z","y","a"],"samples":[{"stack":0,"value":5},{"stack":1,"value":1},{"stack":0,"value":2}],"stacks":[[0,1],[2,0]],"truncation":{"hits":[],"truncated":false},"unit":"count"}',
    );
  });
  it("writeSnapshot writes it and readSnapshot reads it back", async () => {
    const d = prof([{ stack: ["x", "y"], value: 1 }]);
    const s = serializeDataset(d);
    await writeSnapshot("snap.json", file(s, snapshotFormatOf(s)), cwd);
    const back = await readSnapshot("snap.json", cwd);
    expect(back.miravizSnapshot).toBe(2);
    expect(deserializeDataset(back.data)).toEqual(d);
  });
});

describe("detection by the first 64 KiB", () => {
  it("keys sort kind first, so the data kind comes before the long tables", () => {
    const s = serializeDataset(
      prof(Array.from({ length: 3000 }, (_, i) => ({ stack: [`f${i}`], value: 1 }))),
    );
    const text = canonicalJson(file(s) as never);
    expect(text.length).toBeGreaterThan(65536);
    expect(text.indexOf('"kind":"profile"')).toBeLessThan(65536);
    expect(text.startsWith('{"data":{"kind":"profile"')).toBe(true);
  });
});

const hostile: Array<[string, () => Uint8Array, string]> = [
  ["index out of range", () => v2({ stacks: [[0, 2]] }), "/data/stacks/0/1"],
  ["negative index", () => v2({ stacks: [[0, -1]] }), "/data/stacks/0/1"],
  ["fractional index", () => v2({ stacks: [[0, 1.5]] }), "/data/stacks/0/1"],
  ["string index", () => v2({ stacks: [[0, "1"]] }), "/data/stacks/0/1"],
  ["nested array", () => v2({ stacks: [[0, [1]]] }), "/data/stacks/0/1"],
  [
    "sample index out of range",
    () => v2({ samples: [{ stack: 1, value: 1 }] }),
    "/data/samples/0/stack",
  ],
  [
    "sample index string",
    () => v2({ samples: [{ stack: "0", value: 1 }] }),
    "/data/samples/0/stack",
  ],
  ["repeated name", () => v2({ names: ["a", "a"] }), "/data/names/1"],
  [
    "repeated stack",
    () =>
      v2({
        stacks: [
          [0, 1],
          [0, 1],
        ],
        samples: [
          { stack: 0, value: 1 },
          { stack: 1, value: 1 },
        ],
      }),
    "/data/stacks/1",
  ],
  [
    "negative zero index",
    () =>
      new TextEncoder().encode(
        new TextDecoder().decode(v2({ stacks: [[0, 1]] })).replace("[0,1]", "[-0,1]"),
      ),
    "/data/stacks/0/0",
  ],
  ["unused name", () => v2({ names: ["a", "b", "c"] }), "/data/names"],
  ["unused stack", () => v2({ stacks: [[0, 1], [1]] }), "/data/stacks"],
  ["name index out of first-seen order", () => v2({ stacks: [[1, 0]] }), "/data/stacks/0/0"],
  [
    "stack index out of first-seen order",
    () =>
      v2({
        stacks: [[0], [1]],
        samples: [
          { stack: 1, value: 1 },
          { stack: 0, value: 1 },
        ],
      }),
    "/data/samples/0/stack",
  ],
  ["name over 2 049 units", () => v2({ names: ["a", "b".repeat(2050)] }), "/data/names/1"],
  [
    "stack of 100 001 indexes",
    () => v2({ stacks: [new Array(100_001).fill(0)], names: ["a"] }),
    "/data/stacks/0",
  ],
  [
    "stacks over the frame budget",
    () =>
      v2({
        names: ["a"],
        // 21 distinct stacks (lengths 100 000 down to 99 980): the 21st crosses 2 000 000.
        stacks: Array.from({ length: 21 }, (_, i) => new Array(100_000 - i).fill(0)),
      }),
    "/data/stacks/20",
  ],
  [
    "samples over 250 000",
    () =>
      v2({ names: ["a"], stacks: [[0]], samples: new Array(250_001).fill({ stack: 0, value: 1 }) }),
    "/data/samples",
  ],
  [
    "names over 2M",
    () => v2({ names: new Array(MAX_TOTAL_FRAMES + 1).fill("a"), stacks: [], samples: [] }),
    "/data/names",
  ],
  [
    "20 samples on one 100 000-frame stack",
    () =>
      v2({
        names: ["a"],
        stacks: [new Array(100_000).fill(0)],
        samples: new Array(20).fill({ stack: 0, value: 1 }),
      }),
    "/data/samples/19",
  ],
  [
    "version 2 with metric data",
    () => enc(file({ kind: "metric", series: [], meta: { type: "gauge" }, truncation: NONE }, 2)),
    "/miravizSnapshot",
  ],
  [
    "version 2 with the old shape",
    () =>
      enc(
        file(
          {
            kind: "profile",
            samples: [{ stack: ["a"], value: 1 }],
            unit: "count",
            truncation: NONE,
          },
          2,
        ),
      ),
    "/data",
  ],
  ["version 3", () => v2({}, 3), "/miravizSnapshot"],
  ["version 1 with names", () => v2({}, 1), "/data"],
];
describe("hostile version 2 files", () => {
  for (const withBounds of [false, true]) {
    it.each(hostile)(`${withBounds ? "bounded" : "unbounded"}: %s`, (_n, make, pointer) => {
      let err:
        { diagnostics: Array<{ code: string; pointer: string; message: string }> } | undefined;
      try {
        parseSnapshotBytes(make(), withBounds ? BOUNDS : undefined);
      } catch (e) {
        err = e as typeof err;
      }
      expect(err?.diagnostics[0]?.code).toBe("E_PARSE");
      expect(err?.diagnostics[0]?.pointer).toBe(pointer);
    });
  }
  it("version 3 message", () => {
    expect(() => parseSnapshotBytes(v2({}, 3))).toThrow(
      "unsupported snapshot format version (expected 1 or 2)",
    );
  });
  it("19 samples on one 100 000-frame stack pass; a profile at exactly 2 000 000 passes", () => {
    const stack = new Array(100_000).fill(0);
    const ok = (n: number) =>
      parseSnapshotBytes(
        v2({ names: ["a"], stacks: [stack], samples: new Array(n).fill({ stack: 0, value: 1 }) }),
      );
    expect(ok(19).data.kind).toBe("profile");
    // 19 samples of the 100 000-frame stack (1 900 152) + 12 481 of the empty stack (8 each) = 2 000 000 exactly.
    const big = parseSnapshotBytes(
      v2({
        names: ["a"],
        stacks: [stack, []],
        samples: [
          ...new Array(19).fill({ stack: 0, value: 1 }),
          ...new Array(12_481).fill({ stack: 1, value: 1 }),
        ],
      }),
    );
    expect(big.data.kind).toBe("profile");
  });
  it("readSnapshot reports the same E_PARSE with the file", async () => {
    mkdirSync(join(cwd, ".miraviz"));
    writeFileSync(join(cwd, ".miraviz/bad.json"), v2({ stacks: [[0, 5]] }));
    const e = await readSnapshot(".miraviz/bad.json", cwd).catch((x: unknown) => x);
    const d = (e as { diagnostics: Array<{ code: string; pointer?: string; message: string }> })
      .diagnostics[0]!;
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain("is not valid miraviz-snapshot:");
    expect(d.pointer).toBe("/data/stacks/0/1");
  });
});

describe("name cut", () => {
  const long = "x".repeat(2000);
  const doc = (): Uint8Array =>
    v2({ names: [long], stacks: [[0]], samples: [{ stack: 0, value: 1 }] });
  it("a file entry cuts the name and flags maxFrameNameLength; a source entry keeps it", () => {
    const f = parseSnapshotBytes(doc(), BOUNDS);
    const names = (f.data as { names: string[] }).names;
    expect(names[0]!.length).toBe(MAX_FRAME_NAME + 1);
    expect(f.data.truncation.hits).toContainEqual({
      limit: "maxFrameNameLength",
      max: MAX_FRAME_NAME,
    });
    const s = parseSnapshotBytes(doc());
    expect((s.data as { names: string[] }).names[0]).toBe(long);
    expect(s.data.truncation.truncated).toBe(false);
  });
});

describe("types", () => {
  it("SerializedDataset accepts indexed profile data", () => {
    const d: SerializedDataset = serializeDataset(prof([]));
    expect(d.kind).toBe("profile");
  });
});

describe("Q02-Q04", () => {
  it("deserializeDataset rejects a non-integer or out-of-range index with E_PARSE", () => {
    const bad = (d: unknown) => () => deserializeDataset(d as SerializedDataset);
    const base = { kind: "profile", names: ["a"], unit: "count", truncation: NONE };
    expect(bad({ ...base, stacks: [[0.5]], samples: [{ stack: 0, value: 1 }] })).toThrow(
      /E_PARSE|not a valid/,
    );
    expect(bad({ ...base, stacks: [[0]], samples: [{ stack: 1.5, value: 1 }] })).toThrow();
    expect(bad({ ...base, stacks: [[-1]], samples: [] })).toThrow();
  });
  it("a version error suggests upgrading or re-fetching; other errors keep the old suggestion", async () => {
    mkdirSync(join(cwd, ".miraviz"));
    writeFileSync(join(cwd, ".miraviz/v3.json"), v2({}, 3));
    const e = (await readSnapshot(".miraviz/v3.json", cwd).catch((x: unknown) => x)) as {
      diagnostics: Array<{ suggestion?: string; message: string }>;
    };
    expect(e.diagnostics[0]!.suggestion).toMatch(/upgrade miraviz|re-fetch/);
    expect(e.diagnostics[0]!.message).toContain("expected 1 or 2");
    writeFileSync(join(cwd, ".miraviz/bad.json"), v2({ stacks: [[0, 5]] }));
    const o = (await readSnapshot(".miraviz/bad.json", cwd).catch((x: unknown) => x)) as {
      diagnostics: Array<{ suggestion?: string }>;
    };
    expect(o.diagnostics[0]!.suggestion).toBe("check the export; re-export from the source");
  });
  it("a name of exactly 2 049 units passes, 2 050 fails", () => {
    const ok = v2({ names: ["a", "b".repeat(2049)] });
    expect(parseSnapshotBytes(ok).data.kind).toBe("profile");
    expect(() => parseSnapshotBytes(v2({ names: ["a", "b".repeat(2050)] }))).toThrow();
  });
});
