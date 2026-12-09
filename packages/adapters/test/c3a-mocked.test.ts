// C3 Q02/Q04 (D-130): the D-115 bounds in speedscope and collapsed, scaled down. The depth cap is mocked to 4,
// the frame budget to 40 (each new stack costs its length + 8) and the frame table to 6 entries.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { collapsedAdapter } from "../src/formats/collapsed.js";
import { createSpeedscopeAdapter, speedscopeAdapter } from "../src/formats/speedscope.js";
import { OPTS, chunks, rr } from "./helpers.js";

vi.mock("../src/formats/profile-common.js", async (orig) => ({
  ...(await orig<typeof import("../src/formats/profile-common.js")>()),
  MAX_STACK_DEPTH: 4,
  MAX_TOTAL_FRAMES: 40,
  MAX_PROFILE_ENTRIES: 6,
}));

type S = { stack: string[]; value: number };
const SCHEMA = "https://www.speedscope.app/file-format-schema.json";
const DEPTH = { limit: "maxStackDepth", max: 100_000 }; // profileTruncation reports the real cap
const frames = ["a", "b", "c", "d", "e", "f"].map((name) => ({ name }));
const MODES = [
  ["whole", speedscopeAdapter, false],
  ["streamed", createSpeedscopeAdapter({ wholeProfileBytes: 1 }), true],
] as const;
let adapter = speedscopeAdapter;
let streamed = false;
let calls = 0;
const ss = (profile: object, fr: object[] = frames) => {
  const t = JSON.stringify({ $schema: SCHEMA, shared: { frames: fr }, profiles: [profile] });
  const r = rr(t, 13);
  const reread = (): AsyncIterable<Uint8Array> => {
    calls++;
    return r.reread();
  };
  return adapter.parse(chunks(t, 13), streamed ? { ...OPTS, reread } : OPTS);
};
const col = (text: string) => collapsedAdapter.parse(chunks(text, 5), OPTS);
const out = (r: { dataset: unknown }) => (r.dataset as { samples: S[] }).samples;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );

describe.each(MODES)("speedscope sampled (%s)", (_n, ad, st) => {
  beforeEach(() => {
    adapter = ad;
    streamed = st;
    calls = 0;
  });
  it("cuts to the root-most frames and flags", async () => {
    const r = await ss({ type: "sampled", unit: "none", samples: [[0, 1, 2, 3, 4]] });
    expect(calls > 0).toBe(st); // the streamed mode took the second path
    expect(out(r)).toEqual([{ stack: ["a", "b", "c", "d"], value: 1 }]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
  });
  it("charges new stacks against the budget; later samples only merge", async () => {
    const samples = [[0], [1], [2], [3], [4], [0]];
    const r = await ss({ type: "sampled", unit: "none", samples });
    expect(out(r)).toEqual([
      { stack: ["a"], value: 2 },
      { stack: ["b"], value: 1 },
      { stack: ["c"], value: 1 },
      { stack: ["d"], value: 1 },
    ]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
  });
  it("caps the frame table", async () => {
    expect(await code(ss({ type: "sampled", samples: [[0]] }, [...frames, { name: "g" }]))).toBe(
      "E_PARSE",
    );
  });
});

describe.each(MODES)("speedscope evented (%s)", (_n, ad, st) => {
  beforeEach(() => {
    adapter = ad;
    streamed = st;
  });
  const ev = (type: "O" | "C", frame: number, at: number) => ({ type, frame, at });
  it("merges reopened stacks through the trie, in first-seen order", async () => {
    const events = [
      ev("O", 0, 0),
      ev("O", 1, 1),
      ev("C", 1, 2),
      ev("O", 1, 3),
      ev("C", 1, 4),
      ev("C", 0, 5),
    ];
    const r = await ss({ type: "evented", unit: "none", events });
    expect(out(r)).toEqual([
      { stack: ["a"], value: 3 },
      { stack: ["a", "b"], value: 2 },
    ]);
    expect(r.dataset.truncation.truncated).toBe(false);
  });
  it("time past the depth cap goes to the cap-depth stack, flagged; closes are still checked", async () => {
    const events = [0, 1, 2, 3, 4, 5].map((f) => ev("O", f, 0));
    events.push(ev("C", 5, 10), ev("C", 4, 10), ev("C", 3, 12), ev("C", 2, 15));
    const r = await ss({ type: "evented", unit: "none", events });
    expect(out(r)).toEqual([
      { stack: ["a", "b", "c", "d"], value: 12 },
      { stack: ["a", "b", "c"], value: 3 },
    ]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
    const bad = [...[0, 1, 2, 3, 4].map((f) => ev("O", f, 0)), ev("C", 3, 1)];
    expect(await code(ss({ type: "evented", events: bad }))).toBe("E_PARSE");
  });
  it("spends the budget once, then only merges", async () => {
    // Stacks [a] [a,b] [a,b,c] cost 9 + 10 + 11 = 30; [a,b,c,d] (12) does not fit; reopening [a,b] still merges.
    const events = [
      ev("O", 0, 0),
      ev("O", 1, 1),
      ev("O", 2, 2),
      ev("O", 3, 3),
      ev("C", 3, 4),
      ev("C", 2, 5),
      ev("C", 1, 6),
      ev("O", 1, 7),
      ev("C", 1, 8),
      ev("C", 0, 9),
    ];
    const r = await ss({ type: "evented", unit: "none", events });
    expect(out(r)).toEqual([
      { stack: ["a"], value: 3 },
      { stack: ["a", "b"], value: 3 },
      { stack: ["a", "b", "c"], value: 2 },
    ]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
  });
});

describe("collapsed", () => {
  it("cuts to the root-most frames before merging, and flags", async () => {
    const r = await col("a;b;c;d;e 1\na;b;c;d;f 2\n");
    expect(out(r)).toEqual([{ stack: ["a", "b", "c", "d"], value: 3 }]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
  });
  it("charges new stacks against the budget; later lines only merge", async () => {
    const r = await col("a 1\nb 1\nc 1\nd 1\ne 1\na 1\n");
    expect(out(r).map((s) => [s.stack[0], s.value])).toEqual([
      ["a", 2],
      ["b", 1],
      ["c", 1],
      ["d", 1],
    ]);
    expect(r.dataset.truncation.hits).toEqual([DEPTH]);
  });
});
