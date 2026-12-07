// Table and sample caps of the profile adapters (D-115), scaled down: the caps are mocked to 3 so the fixtures stay
// tiny. Everything else in profile-common is the real module.
import { describe, expect, it, vi } from "vitest";
import { cpuprofileAdapter } from "../src/formats/cpuprofile.js";
import { pprofAdapter } from "../src/formats/pprof.js";
import { OPTS, buildPprof, chunks } from "./helpers.js";

vi.mock("../src/formats/profile-common.js", async (orig) => ({
  ...(await orig<typeof import("../src/formats/profile-common.js")>()),
  MAX_PROFILE_ENTRIES: 3,
  MAX_CPUPROFILE_SAMPLES: 3,
}));

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );
const pprof = (b: Uint8Array) => code(pprofAdapter.parse(chunks(b, 1 << 20), OPTS));
const cpu = (o: object) => code(cpuprofileAdapter.parse(chunks(JSON.stringify(o), 64), OPTS));

describe("pprof table caps (mocked to 3)", () => {
  const base = {
    strings: ["", "cpu", "ns"],
    sampleTypes: [[1, 2]] as Array<[number, number]>,
    functions: [] as Array<[bigint, number]>,
    locations: [] as Array<[bigint, bigint, bigint[]]>,
    samples: [],
  };
  it("functions", async () => {
    const fns = (n: number) =>
      Array.from({ length: n }, (_, i): [bigint, number] => [BigInt(i + 1), 1]);
    expect(await pprof(buildPprof({ ...base, functions: fns(3) }))).toBe("ok");
    expect(await pprof(buildPprof({ ...base, functions: fns(4) }))).toBe("E_PARSE");
  });
  it("sample types", async () => {
    const st = (n: number) => Array.from({ length: n }, (): [number, number] => [1, 2]);
    expect(await pprof(buildPprof({ ...base, sampleTypes: st(3) }))).toBe("ok");
    expect(await pprof(buildPprof({ ...base, sampleTypes: st(4) }))).toBe("E_PARSE");
  });
  it("locations and strings", async () => {
    const locs = (n: number) =>
      Array.from({ length: n }, (_, i): [bigint, bigint, bigint[]] => [BigInt(i + 1), 1n, []]);
    expect(await pprof(buildPprof({ ...base, locations: locs(3) }))).toBe("ok");
    expect(await pprof(buildPprof({ ...base, locations: locs(4) }))).toBe("E_PARSE");
    expect(await pprof(buildPprof({ ...base, strings: ["", "cpu", "ns", "x"] }))).toBe("E_PARSE");
  });
});

describe("cpuprofile caps (mocked to 3)", () => {
  const node = (id: number, extra: object = {}) => ({
    id,
    callFrame: { functionName: `f${id}` },
    ...extra,
  });
  it("nodes", async () => {
    expect(await cpu({ nodes: [1, 2, 3].map((i) => node(i)), samples: [], timeDeltas: [] })).toBe(
      "ok",
    );
    expect(
      await cpu({ nodes: [1, 2, 3, 4].map((i) => node(i)), samples: [], timeDeltas: [] }),
    ).toBe("E_PARSE");
  });
  it("child listings (duplicates count too, D-132)", async () => {
    const ok = { nodes: [node(1, { children: [2, 3, 2] })], samples: [], timeDeltas: [] };
    expect(await cpu(ok)).toBe("ok");
    const dup = { nodes: [node(1, { children: [2, 3, 2, 3] })], samples: [], timeDeltas: [] };
    expect(await cpu(dup)).toBe("E_PARSE");
    const split = {
      nodes: [node(1, { children: [2, 3] }), node(2, { children: [3, 4] })],
      samples: [],
      timeDeltas: [],
    };
    expect(await cpu(split)).toBe("E_PARSE");
  });
  it("samples and timeDeltas", async () => {
    const nodes = [node(1)];
    expect(await cpu({ nodes, samples: [1, 1, 1], timeDeltas: [1, 1, 1] })).toBe("ok");
    expect(await cpu({ nodes, samples: [1, 1, 1, 1], timeDeltas: [1, 1, 1] })).toBe("E_PARSE");
    expect(await cpu({ nodes, samples: [1, 1, 1], timeDeltas: [1, 1, 1, 1] })).toBe("E_PARSE");
  });
});
