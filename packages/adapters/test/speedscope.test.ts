import { beforeEach, describe, expect, it } from "vitest";
import { createSpeedscopeAdapter, speedscopeAdapter } from "../src/formats/speedscope.js";
import { OPTS, chunks, rr } from "./helpers.js";

const SCHEMA = "https://www.speedscope.app/file-format-schema.json";
const frames = [{ name: "main" }, { name: "work" }, { name: "leaf" }];
const doc = (profiles: unknown[], shared: unknown = { frames }) =>
  JSON.stringify({ $schema: SCHEMA, shared, profiles });
// Every case runs in both modes: the whole path, and the streamed path (the whole path's cap lowered to 1 byte so
// every input falls back to it, D-185).
const MODES = [
  ["whole", speedscopeAdapter, false],
  ["streamed", createSpeedscopeAdapter({ wholeProfileBytes: 1 }), true],
] as const;
let adapter = speedscopeAdapter;
let streamed = false;
let lastRr: ReturnType<typeof rr> | undefined;
const withRe = (t: string, size: number, opts: typeof OPTS): typeof OPTS => {
  if (!streamed) return opts;
  lastRr = rr(t, size);
  return { ...opts, reread: lastRr.reread };
};
const parse = (t: string, opts = OPTS) => adapter.parse(chunks(t, 11), withRe(t, 11, opts));
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );
const samplesOf = async (t: string) =>
  (await parse(t)).dataset as { samples: unknown[]; unit: string };

describe.each(MODES)("speedscope adapter (%s)", (_name, ad, st) => {
  beforeEach(() => {
    adapter = ad;
    streamed = st;
  });
  it("reads the input again only in the streamed mode", async () => {
    lastRr = undefined;
    await parse(doc([{ type: "sampled", unit: "none", samples: [[0]], weights: [1] }]));
    const seen = lastRr as ReturnType<typeof rr> | undefined;
    if (streamed) expect(seen?.calls()).toBe(3);
    else expect(seen).toBeUndefined();
  });
  it("sampled profile with weights, first profile only, unit scaling", async () => {
    const t = doc([
      {
        type: "sampled",
        name: "a",
        unit: "milliseconds",
        startValue: 0,
        endValue: 9,
        samples: [[0, 1], [0, 1, 2], [0]],
        weights: [2, 3, 0],
      },
      { type: "sampled", name: "b", unit: "bytes", samples: [[2]], weights: [1] },
    ]);
    const d = await samplesOf(t);
    expect(d.unit).toBe("cpu-ns");
    expect(d.samples).toEqual([
      { stack: ["main", "work"], value: 2e6 },
      { stack: ["main", "work", "leaf"], value: 3e6 },
    ]);
  });
  it("bytes and unitless profiles", async () => {
    const mk = (unit: string) => doc([{ type: "sampled", unit, samples: [[0]], weights: [4] }]);
    expect(await samplesOf(mk("bytes"))).toMatchObject({
      unit: "bytes",
      samples: [{ stack: ["main"], value: 4 }],
    });
    expect(await samplesOf(mk("none"))).toMatchObject({ unit: "count" });
  });
  it("rounds cpu-ns values, leaves bytes/count as given, rejects sums past 2^53", async () => {
    const mk = (unit: string, weights: number[]) =>
      doc([{ type: "sampled", unit, samples: weights.map(() => [0]), weights }]);
    const ns = await samplesOf(mk("nanoseconds", [1.6]));
    expect(ns.samples).toEqual([{ stack: ["main"], value: 2 }]);
    const b = await samplesOf(mk("bytes", [1.5]));
    expect(b.samples).toEqual([{ stack: ["main"], value: 1.5 }]);
    const big = Number.MAX_SAFE_INTEGER;
    expect(await code(parse(mk("none", [big, big])))).toBe("E_PARSE");
    expect(await code(parse(mk("nanoseconds", [big * 2])))).toBe("E_PARSE");
  });
  it("sampled without weights counts 1 each", async () => {
    const d = await samplesOf(doc([{ type: "sampled", unit: "none", samples: [[0], [1]] }]));
    expect(d.samples).toEqual([
      { stack: ["main"], value: 1 },
      { stack: ["work"], value: 1 },
    ]);
  });
  it("evented profile becomes self-time per stack", async () => {
    const events = [
      { type: "O", at: 0, frame: 0 },
      { type: "O", at: 2, frame: 1 },
      { type: "C", at: 5, frame: 1 },
      { type: "O", at: 6, frame: 1 },
      { type: "C", at: 8, frame: 1 },
      { type: "C", at: 10, frame: 0 },
    ];
    const d = await samplesOf(
      doc([{ type: "evented", unit: "microseconds", startValue: 0, endValue: 10, events }]),
    );
    expect(d.samples).toEqual([
      { stack: ["main"], value: 2e3 + 1e3 + 2e3 },
      { stack: ["main", "work"], value: 3e3 + 2e3 },
    ]);
  });
  it("evented profile open at endValue is closed there", async () => {
    const d = await samplesOf(
      doc([
        { type: "evented", unit: "seconds", endValue: 4, events: [{ type: "O", at: 1, frame: 0 }] },
      ]),
    );
    expect(d.samples).toEqual([{ stack: ["main"], value: 3e9 }]);
  });
  it("accepts profiles before shared frames", async () => {
    const t = JSON.stringify({
      profiles: [{ type: "sampled", unit: "none", samples: [[1]], weights: [1] }],
      shared: { frames },
    });
    expect((await samplesOf(t)).samples).toEqual([{ stack: ["work"], value: 1 }]);
  });
  it("is deterministic across chunking", async () => {
    const t = doc([{ type: "sampled", unit: "none", samples: [[0, 1]], weights: [1] }]);
    expect(JSON.stringify(await parse(t))).toBe(
      JSON.stringify(await adapter.parse(chunks(t, 1), withRe(t, 1, OPTS))),
    );
  });
  it.each([
    ["not json"],
    [doc([])],
    [JSON.stringify({ $schema: SCHEMA, profiles: [{ type: "sampled", samples: [] }] })],
    [doc([{ type: "weird", unit: "none" }])],
    [doc([{ type: "sampled", unit: "none", samples: [[7]], weights: [1] }])],
    [doc([{ type: "sampled", unit: "none", samples: [[0]], weights: [1, 2] }])],
    [doc([{ type: "evented", unit: "none", events: [{ type: "C", at: 0, frame: 0 }] }])],
    [
      doc([
        {
          type: "evented",
          unit: "none",
          events: [
            { type: "O", at: 3, frame: 0 },
            { type: "C", at: 1, frame: 0 },
          ],
        },
      ]),
    ],
    [doc([{ type: "sampled", unit: "none", samples: [[0]] }], { frames: [{ nom: "x" }] })],
  ])("E_PARSE on malformed input %#", async (t) => {
    expect(await code(parse(t))).toBe("E_PARSE");
  });
  it("E_FILE_TOO_LARGE over the byte cap", async () => {
    const t = doc([{ type: "sampled", unit: "none", samples: [[0]], weights: [1] }]);
    expect(await code(parse(t, { ...OPTS, maxBytes: 20 }))).toBe("E_FILE_TOO_LARGE");
  });
  it("detects by $schema", () => {
    const h = (t: string) => ({ head: new TextEncoder().encode(t) });
    expect(adapter.detect(h(doc([])))).toBe(true);
    expect(adapter.detect(h('{"$schema": "https://example.com/other.json"}'))).toBe(false);
    expect(adapter.detect(h('{"nodes":[]}'))).toBe(false);
  });

  it("frame names over 1024 code points are cut and flagged only when a kept stack holds one (Q03)", async () => {
    const long = "z".repeat(1_000_000);
    const cut = `${"z".repeat(1024)}…`;
    const HIT = { truncated: true, hits: [{ limit: "maxFrameNameLength", max: 1024 }] };
    const fr = [{ name: "main" }, { name: long }];
    const sampled = (weights: number[]) =>
      parse(
        doc([{ type: "sampled", unit: "none", samples: [[0, 1], [0]], weights }], { frames: fr }),
      );
    const r = await sampled([2, 1]);
    expect(r.dataset).toMatchObject({
      samples: [
        { stack: ["main", cut], value: 2 },
        { stack: ["main"], value: 1 },
      ],
      truncation: HIT,
    });
    expect((await sampled([0, 1])).dataset.truncation.truncated).toBe(false);
    const evented = (closeAt: number) =>
      parse(
        doc(
          [
            {
              type: "evented",
              unit: "none",
              startValue: 0,
              endValue: 10,
              events: [
                { type: "O", frame: 0, at: 0 },
                { type: "O", frame: 1, at: 2 },
                { type: "C", frame: 1, at: closeAt },
                { type: "C", frame: 0, at: 10 },
              ],
            },
          ],
          { frames: fr },
        ),
      );
    const e = await evented(5);
    expect(e.dataset).toMatchObject({
      samples: [
        { stack: ["main"], value: 7 },
        { stack: ["main", cut], value: 3 },
      ],
      truncation: HIT,
    });
    // The long frame is open for no time: no kept stack holds it, no flag.
    const q = await evented(2);
    expect(q.dataset).toMatchObject({ samples: [{ stack: ["main"], value: 10 }] });
    expect(q.dataset.truncation.truncated).toBe(false);
  });
});
