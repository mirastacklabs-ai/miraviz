// C3 review part B (C3a): hostile-input bounds at real sizes. Assertions are structural; the generous test timeouts
// only guard against the quadratic or unbounded paths these fixtures used to hit.
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import { parseFile } from "../src/index.js";
import {
  MAX_CPUPROFILE_ELEMENT_BYTES,
  cpuprofileAdapter,
  cpuprofileSamples,
} from "../src/formats/cpuprofile.js";
import type { CpuprofileStats } from "../src/formats/cpuprofile.js";
import { collapsedAdapter } from "../src/formats/collapsed.js";
import { speedscopeAdapter } from "../src/formats/speedscope.js";
import {
  FNV_SEED,
  MAX_TOTAL_FRAMES,
  ProbeTable,
  SAMPLE_FRAME_COST,
  fnvStep,
  probeSlot,
} from "../src/formats/profile-common.js";
import { nanosToMs, toEpochMs } from "../src/util/time.js";
import { OPTS, chunks } from "./helpers.js";

const enc = new TextEncoder();
const fail = (p: Promise<unknown>) =>
  p.then(
    () => ({ code: "ok", message: "" }),
    (e: { diagnostics: Array<{ code: string; message: string }> }) => ({
      code: e.diagnostics[0]?.code,
      message: e.diagnostics[0]?.message ?? "",
    }),
  );
const failSync = (f: () => unknown): string | undefined => {
  try {
    f();
    return "ok";
  } catch (e) {
    return (e as { diagnostics?: Array<{ code: string }> }).diagnostics?.[0]?.code;
  }
};
type S = { stack: string[]; value: number };
const HIT = { limit: "maxStackDepth", max: 100_000 };
const SCHEMA = "https://www.speedscope.app/file-format-schema.json";

describe("Q01 cpuprofile element cap", () => {
  it("a nodes element over 64 MiB is E_PARSE before JSON.parse sees it", async () => {
    expect(MAX_CPUPROFILE_ELEMENT_BYTES).toBe(64 * 1024 * 1024);
    const piece = enc.encode("x".repeat(1024 * 1024)); // 1 MiB of function name
    async function* src(): AsyncIterable<Uint8Array> {
      yield enc.encode('{"nodes":[{"id":1,"callFrame":{"functionName":"');
      for (let i = 0; i < 65; i++) yield piece;
      yield enc.encode('"}}],"samples":[],"timeDeltas":[]}');
    }
    const e = await fail(cpuprofileAdapter.parse(src(), OPTS));
    expect(e.code).toBe("E_PARSE");
    expect(e.message).toMatch(/value larger than 67108864 bytes/);
  }, 60_000);
});

describe("Q02 speedscope evented profiles", () => {
  it("150k nested opens of one frame: linear work, root-most 100k frames, frame budget spent", async () => {
    const n = 150_000;
    const events = Array.from({ length: n }, (_, i) => ({ type: "O", frame: 0, at: i }));
    const text = JSON.stringify({
      $schema: SCHEMA,
      shared: { frames: [{ name: "f" }] },
      profiles: [{ type: "evented", unit: "none", startValue: 0, endValue: n, events }],
    });
    const r = await speedscopeAdapter.parse(chunks(text, 1 << 16), OPTS);
    const ss = (r.dataset as { samples: S[] }).samples;
    // Each interval belongs to a new, one-deeper stack costing depth + 8: k stacks fit while their sum fits.
    let k = 0;
    for (let spent = 0; spent + k + 1 + SAMPLE_FRAME_COST <= MAX_TOTAL_FRAMES; k++) {
      spent += k + 1 + SAMPLE_FRAME_COST;
    }
    expect(ss).toHaveLength(k);
    expect(ss[k - 1]?.stack).toHaveLength(k);
    expect(r.dataset.truncation.hits).toEqual([HIT]);
  }, 30_000);
  it("intervals past the depth cap go to the root-most 100k-frame stack, flagged", async () => {
    const n = 100_003;
    const events = Array.from({ length: n }, (_, i) => ({
      type: "O",
      frame: i === 0 ? 0 : 1,
      at: 0,
    }));
    const text = JSON.stringify({
      $schema: SCHEMA,
      shared: { frames: [{ name: "root" }, { name: "f" }] },
      profiles: [{ type: "evented", unit: "none", endValue: 7, events }],
    });
    const r = await speedscopeAdapter.parse(chunks(text, 1 << 16), OPTS);
    const ss = (r.dataset as { samples: S[] }).samples;
    expect(ss).toHaveLength(1);
    expect(ss[0]?.stack).toHaveLength(100_000);
    expect(ss[0]?.stack[0]).toBe("root");
    expect(ss[0]?.value).toBe(7);
    expect(r.dataset.truncation.hits).toEqual([HIT]);
  }, 30_000);
});

describe("Q04 collapsed and speedscope sampled bounds", () => {
  it("collapsed: root-most 100k frames; distinct deep lines are charged until the budget is spent", async () => {
    const deep = (tag: string) => `${tag};${"a;".repeat(149_999)}a 1`;
    const lines = Array.from({ length: 25 }, (_, i) => deep(`t${i}`));
    lines.push(deep("t0")); // merges into the first kept stack
    const r = await collapsedAdapter.parse(chunks(lines.join("\n"), 1 << 16), OPTS);
    const ss = (r.dataset as { samples: S[] }).samples;
    const kept = Math.floor(MAX_TOTAL_FRAMES / (100_000 + SAMPLE_FRAME_COST));
    expect(ss).toHaveLength(kept);
    expect(ss[0]?.stack).toHaveLength(100_000);
    expect(ss[0]?.stack[0]).toBe("t0");
    expect(ss[0]?.value).toBe(2);
    expect(r.dataset.truncation.hits).toEqual([HIT]);
  }, 30_000);
  it("speedscope sampled: identical stacks merge; deep stacks keep the root-most 100k frames", async () => {
    const deep = [1, ...new Array<number>(120_000).fill(0)];
    const text = JSON.stringify({
      $schema: SCHEMA,
      shared: { frames: [{ name: "a" }, { name: "root" }, { name: "a" }] },
      profiles: [
        {
          type: "sampled",
          unit: "none",
          samples: [deep, [1, 0], [1, 2], deep],
          weights: [1, 2, 3, 4],
        },
      ],
    });
    const r = await speedscopeAdapter.parse(chunks(text, 1 << 16), OPTS);
    const ss = (r.dataset as { samples: S[] }).samples;
    expect(ss.map((s) => s.value)).toEqual([5, 5]); // frames 0 and 2 share the name "a"
    expect(ss[0]?.stack).toHaveLength(100_000);
    expect(ss[1]?.stack).toEqual(["root", "a"]);
    expect(r.dataset.truncation.hits).toEqual([HIT]);
  }, 30_000);
});

describe("Q05 cpuprofile ids are renumbered without hashing", () => {
  it("100k scattered ids: comparisons stay O(n log n) and the parent chains resolve", () => {
    const n = 100_000;
    const ids: number[] = [];
    const names: string[] = [];
    const parents: number[] = [];
    // Scattered (non-dense) ids in a scrambled order; node k's parent is node k - 1.
    const idOf = (k: number) => ((k * 7919) % n) * 2 ** 20 + 3;
    for (let j = 0; j < n; j++) {
      const k = (j * 7) % n; // 7 is coprime with n: a permutation
      ids.push(idOf(k));
      names.push(`f${k}`);
      parents.push(k === 0 ? NaN : idOf(k - 1));
    }
    const leaf = idOf(n - 1);
    const st: CpuprofileStats = { stacksBuilt: 0, framesBuilt: 0, compares: 0 };
    const r = cpuprofileSamples(
      {
        ids,
        names,
        parents,
        childIds: [],
        childOwners: [],
        samples: [leaf, idOf(5)],
        deltas: [1, 1],
      },
      st,
    );
    expect(r.samples[0]?.stack).toHaveLength(n);
    expect(r.samples[0]?.stack[0]).toBe("f0");
    expect(r.samples[1]?.stack).toEqual(["f0", "f1", "f2", "f3", "f4", "f5"]);
    const log2n = Math.ceil(Math.log2(n));
    expect(st.compares).toBeLessThan(4 * n * log2n);
  }, 30_000);
  it("duplicate ids: the last entry names the node; children lists still work with sparse ids", async () => {
    const text = JSON.stringify({
      nodes: [
        { id: 900, callFrame: { functionName: "old" }, children: [70] },
        { id: 70, callFrame: { functionName: "leaf" } },
        { id: 900, callFrame: { functionName: "root" } },
      ],
      samples: [70],
      timeDeltas: [1],
    });
    const r = await cpuprofileAdapter.parse(chunks(text, 3), OPTS);
    expect((r.dataset as { samples: S[] }).samples[0]?.stack).toEqual(["root", "leaf"]);
  });
});

describe("Q07 metric timestamps are range-checked", () => {
  it.each([
    () => toEpochMs("1e300"),
    () => toEpochMs(1e300),
    () => toEpochMs("1" + "0".repeat(400)),
    () => toEpochMs("-1e300"),
    () => nanosToMs("9".repeat(400), "time"),
    () => nanosToMs(1e300, "time"),
  ])("E_PARSE for %s", (f) => {
    expect(failSync(f)).toBe("E_PARSE");
  });
  it("keeps in-range values", () => {
    expect(toEpochMs("1700000000123456789")).toBe(1700000000123);
    expect(nanosToMs("1700000000123456789", "t")).toBe(1700000000123);
    expect(toEpochMs(1700000000)).toBe(1700000000000);
  });
});

describe("Q09 speedscope type message", () => {
  const doc = (type: unknown) =>
    JSON.stringify({ $schema: SCHEMA, shared: { frames: [{ name: "a" }] }, profiles: [{ type }] });
  it("reports typeof for a non-string type and clips a long string", async () => {
    const big = await fail(
      speedscopeAdapter.parse(chunks(doc({ x: "y".repeat(100_000) }), 1 << 16), OPTS),
    );
    expect(big.code).toBe("E_PARSE");
    expect(big.message).toMatch(/unsupported profile type object/);
    const long = await fail(
      speedscopeAdapter.parse(chunks(doc("t".repeat(100_000)), 1 << 16), OPTS),
    );
    expect(long.message.length).toBeLessThan(300);
    const none = await fail(speedscopeAdapter.parse(chunks(doc(null), 64), OPTS));
    expect(none.message).toMatch(/unsupported profile type null/);
  });
});

describe("D-Q04 special files", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "miraviz-c3a-fifo-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  it("a FIFO given as a data file is rejected at once, not read (no writer needed)", async () => {
    execFileSync("mkfifo", [join(cwd, "pipe.csv")]);
    const e = await fail(
      parseFile("pipe.csv", { cwd, limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES }),
    );
    expect(e.code).toBe("E_FILE_NOT_FOUND");
  }, 10_000);
});

describe("re-review Q01 ProbeTable lookups are exact", () => {
  /** Hashes h for keys 0.. that land in the same bucket of a 1024-bucket table as key 0. */
  const sameSlot = (hashOf: (k: number) => number, want: number): number[] => {
    const slot = probeSlot(hashOf(0), 1023);
    const out: number[] = [];
    for (let k = 0; out.length < want; k++) if (probeSlot(hashOf(k), 1023) === slot) out.push(k);
    return out;
  };
  it("ids sharing a bucket but not a hash are all found; the table grows past a full bucket", () => {
    const hs = sameSlot((k) => k, 200);
    const t = new ProbeTable();
    hs.forEach((h, i) => expect(t.add(h, i)).toBe(true));
    expect(t.buckets).toBeGreaterThan(1024);
    hs.forEach((h, i) => expect(t.find(h, (id) => id === i)).toBe(i));
  });
  it("refuses only the 9th id with the same full hash", () => {
    const t = new ProbeTable();
    for (let i = 0; i < 8; i++) expect(t.add(77, i)).toBe(true);
    expect(t.add(77, 8)).toBe(false);
    expect(t.find(77, (id) => id === 8)).toBe(-1);
    expect(t.find(77, (id) => id === 7)).toBe(7);
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` }));
  const doc = (nFrames: number, profile: object) =>
    JSON.stringify({ $schema: SCHEMA, shared: { frames: many(nFrames) }, profiles: [profile] });
  it("speedscope sampled: 70 one-frame stacks in one bucket all merge on repeat", async () => {
    const fs = sameSlot((f) => fnvStep(fnvStep(FNV_SEED, f), 1), 70);
    const nFrames = (fs[fs.length - 1] as number) + 1;
    const samples = [...fs.map((f) => [f]), ...fs.map((f) => [f])];
    const r = await speedscopeAdapter.parse(
      chunks(doc(nFrames, { type: "sampled", unit: "none", samples }), 1 << 16),
      OPTS,
    );
    const ss = (r.dataset as { samples: S[] }).samples;
    expect(ss).toHaveLength(70);
    expect(ss.every((s) => s.value === 2)).toBe(true);
    expect(r.dataset.truncation.truncated).toBe(false);
  }, 30_000);
  it("speedscope evented: 70 root children in one bucket, and revisits, stay one node each", async () => {
    const fs = sameSlot((f) => fnvStep(fnvStep(FNV_SEED, -1), f), 70);
    const nFrames = (fs[fs.length - 1] as number) + 1;
    const events: object[] = [];
    let at = 0;
    for (const f of [...fs, ...fs]) {
      events.push({ type: "O", frame: f, at: at++ }, { type: "C", frame: f, at: at++ });
    }
    const r = await speedscopeAdapter.parse(
      chunks(doc(nFrames, { type: "evented", unit: "none", events }), 1 << 16),
      OPTS,
    );
    const ss = (r.dataset as { samples: S[] }).samples;
    expect(ss).toHaveLength(70);
    expect(ss.every((s) => s.value === 2)).toBe(true);
    const aa = [0, 1, 2, 3].map((i) => ({ type: i % 2 ? "C" : "O", frame: 0, at: i }));
    const one = await speedscopeAdapter.parse(
      chunks(doc(1, { type: "evented", unit: "none", events: aa }), 64),
      OPTS,
    );
    expect((one.dataset as { samples: S[] }).samples).toEqual([{ stack: ["f0"], value: 2 }]);
  }, 30_000);
});

describe("re-review Q10 cpuprofile edge cases", () => {
  const prof = (nodes: object[], samples: unknown[]) =>
    cpuprofileAdapter.parse(
      chunks(JSON.stringify({ nodes, samples, timeDeltas: samples.map(() => 1) }), 7),
      OPTS,
    );
  const n = (id: number, extra: object = {}) => ({
    id,
    callFrame: { functionName: `f${id}` },
    ...extra,
  });
  it("a self-parent with sparse ids is E_PARSE", async () => {
    expect((await fail(prof([n(50, { parent: 50 })], [50]))).code).toBe("E_PARSE");
    expect((await fail(prof([n(1, { parent: 1 })], [1]))).code).toBe("E_PARSE");
  });
  it("an unknown parent is an error only when walked", async () => {
    const nodes = [n(10), n(20, { parent: 999 })];
    expect((await fail(prof(nodes, [10]))).code).toBe("ok");
    const walked = await fail(prof(nodes, [20]));
    expect(walked.code).toBe("E_PARSE");
    expect(walked.message).toMatch(/unknown node id 999/);
  });
  it("non-integer sample ids are unknown nodes (dense and sparse ids)", async () => {
    expect((await fail(prof([n(1), n(2)], [1.5]))).code).toBe("E_PARSE");
    expect((await fail(prof([n(10), n(20)], [10.5]))).code).toBe("E_PARSE");
  });
});

describe("re-review Q07 FIFO message", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "miraviz-c3a-fifo2-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  it("says the path is not a regular file", async () => {
    execFileSync("mkfifo", [join(cwd, "p.csv")]);
    const e = await fail(
      parseFile("p.csv", { cwd, limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES }),
    );
    expect(e.code).toBe("E_FILE_NOT_FOUND");
    expect(e.message).toBe('file "p.csv" not found (not a regular file)');
  }, 10_000);
});

describe("E3 (D-185) a speedscope file past the whole-profile value cap", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "miraviz-e3-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  it("~8.5M one-frame samples (over 2^24 value units) are read through parseFile by streaming", async () => {
    const n = 8_500_000;
    const fd = openSync(join(cwd, "big.json"), "w");
    try {
      writeSync(
        fd,
        `{"$schema":"${SCHEMA}","shared":{"frames":[{"name":"main"}]},"profiles":[{"type":"sampled","unit":"none","samples":[`,
      );
      const block = "[0],".repeat(100_000);
      for (let i = 0; i < n / 100_000 - 1; i++) writeSync(fd, block);
      writeSync(fd, "[0]".concat(",[0]".repeat(99_999), "]}]}"));
    } finally {
      closeSync(fd);
    }
    const r = await parseFile("big.json", { cwd, limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES });
    expect(r.dataset).toMatchObject({
      kind: "profile",
      unit: "count",
      samples: [{ stack: ["main"], value: n }],
    });
  }, 120_000);
});
