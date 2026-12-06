import { describe, expect, it } from "vitest";
import { MiravizError, canonicalJson, type ProfileData, type SummarySource } from "@miraviz/core";
import { summarize } from "../src/index.js";

const NONE = { truncated: false, hits: [] };
const SRC: SummarySource = { file: "cpu.pprof", format: "pprof" };
const prof = (
  samples: Array<[string[], number]>,
  unit: ProfileData["unit"] = "cpu-ns",
  truncation: ProfileData["truncation"] = NONE,
): ProfileData => ({
  kind: "profile",
  unit,
  truncation,
  samples: samples.map(([stack, value]) => ({ stack, value })),
});
const sum = (d: ProfileData, src = SRC) => {
  const s = summarize(d, src);
  if (s.kind !== "profile") throw new Error("kind");
  return s;
};
const size = (s: unknown): number => new TextEncoder().encode(canonicalJson(s)).length;

describe("profile summary", () => {
  it("has the contract shape, hand-computed", () => {
    const s = sum(
      prof([
        [["main", "work"], 300],
        [["main", "work", "helper"], 100],
        [["main", "idle"], 100],
        [["main", "work"], 100], // same leaf again: self sums per frame
      ]),
    );
    expect(s).toEqual({
      kind: "profile",
      source: { file: "cpu.pprof", format: "pprof" },
      truncated: false,
      hints: [],
      profile: {
        sampleCount: 4,
        unit: "cpu-ns",
        total: 600,
        maxDepth: 3,
        topSelf: [
          { frame: "work", self: 400, selfPct: 66.7 },
          { frame: "helper", self: 100, selfPct: 16.7 },
          { frame: "idle", self: 100, selfPct: 16.7 },
        ],
      },
    });
  });

  it("empty profile: zeros, no frames", () => {
    expect(sum(prof([])).profile).toEqual({
      sampleCount: 0,
      unit: "cpu-ns",
      total: 0,
      maxDepth: 0,
      topSelf: [],
    });
  });

  it("keeps at most 10 frames; ties break by frame name", () => {
    const s = sum(prof(Array.from({ length: 30 }, (_, i) => [["r", `f${29 - i}`], 5])));
    const frames = s.profile.topSelf.map((t) => t.frame);
    expect(frames).toEqual(["f0", "f1", "f10", "f11", "f12", "f13", "f14", "f15", "f16", "f17"]);
  });

  it("truncation adds a hint and sets truncated", () => {
    const s = sum(
      prof([[["a"], 1]], "count", {
        truncated: true,
        hits: [{ limit: "maxSpansPerTrace", max: 5 }],
      }),
    );
    expect(s.truncated).toBe(true);
    expect(s.hints).toEqual(["truncated at maxSpansPerTrace=5"]);
  });

  it("a huge profile (100k frames, long names) fits 4 KB and is byte-stable", () => {
    const long = "x".repeat(400);
    const samples: Array<[string[], number]> = [];
    for (let i = 0; i < 100_000; i++) samples.push([["main", `${long}${i}`], 1 + (i % 7)]);
    const d = prof(samples);
    const a = canonicalJson(summarize(d, SRC));
    expect(size(JSON.parse(a))).toBeLessThanOrEqual(4096);
    expect(canonicalJson(summarize(prof([...samples].reverse()), SRC))).toBe(a);
    const s = JSON.parse(a) as ReturnType<typeof sum>;
    expect(s.profile.sampleCount).toBe(100_000);
    for (const t of s.profile.topSelf) expect(t.frame.length).toBeLessThanOrEqual(120);
  });

  it("multi-byte and escaped names still fit 4 KB", () => {
    const names = Array.from({ length: 50 }, (_, i) => `${'"\\中'.repeat(60)}${i}`);
    const s = summarize(prof(names.map((n) => [["m", n], 10])), {
      file: '"'.repeat(300),
      format: "pprof",
    });
    expect(size(s)).toBeLessThanOrEqual(4096);
  });

  it("sanitizes hostile frame and file names", () => {
    const evil = "a\u0000b\u001b[31m\r\n<script>alert(1)</script>‮ end";
    const s = sum(prof([[["m", evil], 1]]), { file: evil, format: "pprof" });
    const json = canonicalJson(s);
    const bad = [...json].filter((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127 || n === 0x202e || n === 0x2028;
    });
    expect(bad).toEqual([]);
    expect(json).not.toContain("\\u0000");
    expect(s.profile.topSelf[0]?.frame.length).toBeLessThanOrEqual(120);
  });

  it("is deterministic across sample order permutations", () => {
    const base: Array<[string[], number]> = [
      [["m", "a"], 3],
      [["m", "b"], 3],
      [["m", "c", "d"], 7],
      [["m", "a"], 1],
      [["m", "e"], 3],
    ];
    const ref = canonicalJson(summarize(prof(base), SRC));
    const perms = [[...base].reverse(), [base[2], base[0], base[4], base[1], base[3]]];
    for (const p of perms) expect(canonicalJson(summarize(prof(p as typeof base), SRC))).toBe(ref);
  });

  it("snapshot sources carry provenance with sanitized text", () => {
    const s = sum(prof([[["a"], 1]]), {
      file: "s.json",
      format: "miraviz-snapshot",
      source: "pyro",
      connector: "pyroscope",
      query: "q",
      time: null,
    } as SummarySource);
    expect(s.source).toMatchObject({ format: "miraviz-snapshot", source: "pyro", time: null });
  });

  it("non-finite sums fail with a fixed E_INTERNAL", () => {
    const over = prof([
      [["a"], 1e308],
      [["a"], 1e308],
    ]);
    expect(() => summarize(over, SRC)).toThrowError(MiravizError);
    expect(() => summarize(over, SRC)).toThrowError("profile values are not finite");
    expect(() => summarize(prof([[["a"], Number.NaN]]), SRC)).toThrowError(
      "profile values are not finite",
    );
  });

  it("empty-stack samples count in sampleCount and total; selfPct 0 when total <= 0", () => {
    const s = sum(
      prof([
        [[], 50],
        [["a"], 50],
      ]),
    );
    expect(s.profile).toMatchObject({ sampleCount: 2, total: 100, maxDepth: 1 });
    expect(s.profile.topSelf).toEqual([{ frame: "a", self: 50, selfPct: 50 }]);
    const z = sum(prof([[["a"], 0]]));
    expect(z.profile.topSelf[0]?.selfPct).toBe(0);
  });

  it("never lists duplicate frame strings after the frame cut", () => {
    const prefix = "p".repeat(200);
    const d = prof(Array.from({ length: 40 }, (_, i) => [["m", `${prefix}${i}`], 100 - i]));
    const src: SummarySource = { file: "f".repeat(200), format: "pprof" };
    // Force the ladder to the smallest caps with a huge source/hints load.
    const s = summarize(d, src);
    if (s.kind !== "profile") throw new Error("kind");
    const names = s.profile.topSelf.map((t) => t.frame);
    expect(new Set(names).size).toBe(names.length);
    const tiny = summarize(
      prof(Array.from({ length: 40 }, (_, i) => [["m", `${prefix}${i}`], 100 - i])),
      { file: '\u4e2d"\\'.repeat(100), format: "pprof" },
    );
    if (tiny.kind !== "profile") throw new Error("kind");
    const n2 = tiny.profile.topSelf.map((t) => t.frame);
    expect(new Set(n2).size).toBe(n2.length);
  });

  it("hints are sorted", () => {
    const s = sum(
      prof([[["a"], 1]], "count", {
        truncated: true,
        hits: [
          { limit: "maxSeries", max: 2 },
          { limit: "maxLogLines", max: 9 },
        ],
      }),
    );
    expect(s.hints).toEqual(["truncated at maxLogLines=9", "truncated at maxSeries=2"]);
  });
});
