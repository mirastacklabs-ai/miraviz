import { describe, expect, it } from "vitest";
import { cpuprofileAdapter } from "../src/formats/cpuprofile.js";
import { OPTS, chunks } from "./helpers.js";

const nodes = [
  { id: 1, callFrame: { functionName: "(root)" }, children: [2] },
  { id: 2, callFrame: { functionName: "main" }, children: [3, 4] },
  { id: 3, callFrame: { functionName: "" } },
  { id: 4, callFrame: { functionName: "work" } },
];
const prof = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    nodes,
    startTime: 0,
    endTime: 100,
    samples: [3, 4, 3, 2],
    timeDeltas: [10, 20, 30, 40],
    ...o,
  });
const parse = (t: string, opts = OPTS) => cpuprofileAdapter.parse(chunks(t, 9), opts);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );

describe("cpuprofile adapter", () => {
  it("builds stacks from the parent chain, sums per node, µs to ns", async () => {
    const r = await parse(prof());
    expect(r).toEqual({
      format: "cpuprofile",
      dataset: {
        kind: "profile",
        unit: "cpu-ns",
        truncation: { truncated: false, hits: [] },
        samples: [
          { stack: ["(root)", "main", "(anonymous)"], value: 40000 },
          { stack: ["(root)", "main", "work"], value: 20000 },
          { stack: ["(root)", "main"], value: 40000 },
        ],
      },
    });
  });
  it("uses an explicit parent field and tolerates sample arrays before nodes", async () => {
    const t = JSON.stringify({
      samples: [2],
      timeDeltas: [5],
      nodes: [
        { id: 1, callFrame: { functionName: "a" } },
        { id: 2, parent: 1, callFrame: { functionName: "b" } },
      ],
    });
    expect((await parse(t)).dataset).toMatchObject({
      samples: [{ stack: ["a", "b"], value: 5000 }],
    });
  });
  it("skips non-positive deltas", async () => {
    const r = await parse(prof({ samples: [3, 4], timeDeltas: [0, -5] }));
    expect((r.dataset as { samples: unknown[] }).samples).toEqual([]);
  });
  it("cuts a 200k-node linear chain to its root-most 100k frames and flags it; a cycle is E_PARSE", async () => {
    const n = 200_000;
    const chain = Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      callFrame: { functionName: `f${i}` },
      ...(i > 0 ? { parent: i } : {}),
    }));
    const r = await parse(prof({ nodes: chain, samples: [n], timeDeltas: [5] }));
    const st = (r.dataset as { samples: Array<{ stack: string[] }> }).samples[0]?.stack ?? [];
    expect(st).toHaveLength(100_000);
    expect(st[0]).toBe("f0");
    expect(st[99_999]).toBe("f99999");
    expect(r.dataset.truncation).toEqual({
      truncated: true,
      hits: [{ limit: "maxStackDepth", max: 100_000 }],
    });
    const cyc = [
      { id: 1, callFrame: { functionName: "a" }, parent: 2 },
      { id: 2, callFrame: { functionName: "b" }, parent: 1 },
    ];
    expect(await code(parse(prof({ nodes: cyc, samples: [1], timeDeltas: [5] })))).toBe("E_PARSE");
  });

  it("nodes below the depth cap share one capped stack; unsampled deep nodes do not flag (Q03, Q07)", async () => {
    const n = 100_050;
    const chain = Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      callFrame: { functionName: `f${i}` },
      ...(i > 0 ? { parent: i } : {}),
    }));
    // Only a shallow node carries samples: the deep nodes are walked for validation but nothing is cut.
    const shallow = await parse(prof({ nodes: chain, samples: [5, n], timeDeltas: [5, 0] }));
    expect(shallow.dataset.truncation.truncated).toBe(false);
    const deep = await parse(prof({ nodes: chain, samples: [n - 1, n], timeDeltas: [5, 7] }));
    const ss = (deep.dataset as { samples: Array<{ stack: string[] }> }).samples;
    expect(ss).toHaveLength(2);
    expect(ss[0]?.stack).toBe(ss[1]?.stack); // same capped array, built once
    expect(ss[0]?.stack).toHaveLength(100_000);
    expect(deep.dataset.truncation.truncated).toBe(true);
  });

  it("accepts a chain at the depth cap and rounds ns to integers", async () => {
    const n = 100_000;
    const chain = Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      callFrame: { functionName: "f" },
      ...(i > 0 ? { parent: i } : {}),
    }));
    expect(await code(parse(prof({ nodes: chain, samples: [n], timeDeltas: [5] })))).toBe("ok");
    const r = await parse(prof({ samples: [3], timeDeltas: [1.0004] }));
    expect((r.dataset as { samples: Array<{ value: number }> }).samples[0]?.value).toBe(1000);
  });

  it("E_PARSE when summed values pass 2^53", async () => {
    const big = Number.MAX_SAFE_INTEGER / 1000;
    expect(await code(parse(prof({ samples: [3, 3], timeDeltas: [big * 0.6, big * 0.6] })))).toBe(
      "E_PARSE",
    );
  });

  it("is deterministic across chunking", async () => {
    const t = prof();
    expect(JSON.stringify(await parse(t))).toBe(
      JSON.stringify(await cpuprofileAdapter.parse(chunks(t, 1), OPTS)),
    );
  });
  it.each([
    ["not json"],
    [JSON.stringify({ samples: [], timeDeltas: [] })],
    [prof({ samples: [3], timeDeltas: [1, 2] })],
    [prof({ samples: [99], timeDeltas: [1] })],
    [
      prof({
        nodes: [
          { id: 1, callFrame: {}, children: [2] },
          { id: 2, callFrame: {}, children: [1] },
        ],
        samples: [1],
        timeDeltas: [1],
      }),
    ],
    [prof({ nodes: [{ callFrame: {} }] })],
    [prof({ samples: ["x"], timeDeltas: [1] })],
  ])("E_PARSE on malformed input %#", async (t) => {
    expect(await code(parse(t))).toBe("E_PARSE");
  });
  it("E_FILE_TOO_LARGE over the byte cap", async () => {
    expect(await code(parse(prof(), { ...OPTS, maxBytes: 50 }))).toBe("E_FILE_TOO_LARGE");
  });
  it("detects per §5.1.1 row 11", () => {
    const h = (t: string) => ({ head: new TextEncoder().encode(t) });
    expect(cpuprofileAdapter.detect(h(prof()))).toBe(true);
    expect(cpuprofileAdapter.detect(h('{"nodes":[]}'))).toBe(false);
    expect(cpuprofileAdapter.detect(h("a;b 1"))).toBe(false);
    const big = JSON.stringify({
      nodes: [{ id: 1, callFrame: { functionName: "x".repeat(70000) } }],
    });
    expect(
      cpuprofileAdapter.detect({ head: new TextEncoder().encode(big).subarray(0, 65536) }),
    ).toBe(true);
  });
});
