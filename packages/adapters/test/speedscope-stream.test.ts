// E3 (D-185): the streamed mode against the whole path. Every case is parsed both ways and must agree.
import { describe, expect, it } from "vitest";
import { createSpeedscopeAdapter, speedscopeAdapter } from "../src/formats/speedscope.js";
import { OPTS, chunks, rr } from "./helpers.js";

const SCHEMA = "https://www.speedscope.app/file-format-schema.json";
const frames = [{ name: "main" }, { name: "work" }, { name: "leaf" }];
const forced = createSpeedscopeAdapter({ wholeProfileBytes: 1 });
const whole = (t: string) => speedscopeAdapter.parse(chunks(t, 5), OPTS);
const streamed = (t: string, size = 5) =>
  forced.parse(chunks(t, size), { ...OPTS, reread: rr(t, size).reread });
const outcome = (p: Promise<unknown>) =>
  p.then(
    (r) => JSON.stringify(r),
    (e: { diagnostics: Array<{ code: string; message: string }> }) =>
      `E:${e.diagnostics[0]?.code}:${e.diagnostics[0]?.message}`,
  );
/** Both modes must give the same result (byte for byte) or the same error (code and text). */
async function same(text: string, codeOnly = false): Promise<string> {
  const a = await outcome(whole(text));
  const b = await outcome(streamed(text));
  // JSON syntax errors are worded by JSON.parse over a different span (the profile vs one element) and by the
  // reader without the path; their code is the contract.
  if (codeOnly) expect(b.split(":", 2).join(":")).toBe(a.split(":", 2).join(":"));
  else expect(b).toBe(a);
  return a;
}
const SYNTAX = ["malformed JSON inside an unused events", "missing comma"];
const j = JSON.stringify;
const prof = (extra: object = {}) => ({
  type: "sampled",
  name: "p",
  unit: "milliseconds",
  startValue: 0,
  endValue: 9,
  samples: [[0, 1], [0, 1, 2], [0], [0, 1]],
  weights: [2, 3, 0, 5],
  ...extra,
});
const ev = (type: "O" | "C", frame: number, at: number) => ({ type, frame, at });
const events = [
  ev("O", 0, 0),
  ev("O", 1, 2),
  ev("C", 1, 5),
  ev("O", 1, 6),
  ev("C", 1, 8),
  ev("C", 0, 10),
];

describe("streamed mode parity", () => {
  // Cases that must parse (the rest are errors in both modes, which is also parity).
  const errs = [
    "frames split, the second key after profile 0",
    "duplicate samples, the last not an array",
    "garbage after the document when frames came last",
    "evented without events member",
  ];
  it.each<[string, string]>([
    ["baseline", j({ $schema: SCHEMA, shared: { frames }, profiles: [prof()] })],
    [
      "shared after profiles (py-spy)",
      j({ $schema: SCHEMA, profiles: [prof()], shared: { frames } }),
    ],
    [
      "shared between profiles",
      j({ profiles: [prof(), prof({ weights: [1, 1, 1, 1] })], shared: { frames } }),
    ],
    [
      "shared inside the profiles key order",
      `{"profiles":[${j(prof())},${j(prof())}],"shared":${j({ frames })},"x":1}`,
    ],
    [
      "weights before samples",
      `{"shared":${j({ frames })},"profiles":[{"type":"sampled","unit":"seconds","weights":[1,2,3,4],"samples":[[0],[1],[2],[0,1]]}]}`,
    ],
    [
      "type and unit last",
      `{"shared":${j({ frames })},"profiles":[{"samples":[[0],[1]],"weights":[1,1],"unit":"bytes","type":"sampled"}]}`,
    ],
    [
      "endValue before events",
      `{"shared":${j({ frames })},"profiles":[{"endValue":20,"type":"evented","unit":"none","events":${j(events)}}]}`,
    ],
    [
      "endValue after events, last one wins",
      `{"shared":${j({ frames })},"profiles":[{"type":"evented","unit":"none","endValue":3,"events":${j([ev("O", 1, 1)])},"endValue":9}]}`,
    ],
    [
      "frames split over two shared keys",
      `{"shared":{"frames":[{"name":"main"}]},"shared":{"frames":[{"name":"work"}]},"profiles":[${j(prof({ weights: undefined, samples: [[0, 1], [1]] }))}]}`,
    ],
    [
      "frames split, the second key after profile 0",
      `{"shared":{"frames":[{"name":"main"}]},"profiles":[${j(prof({ weights: undefined, samples: [[0, 1], [1]] }))}],"shared":{"frames":[{"name":"work"}]}}`,
    ],
    [
      "frames split inside one shared",
      `{"shared":{"frames":[{"name":"main"}],"x":1,"frames":[{"name":"work"}]},"profiles":[${j(prof({ samples: [[0, 1], [1], [1], [0]] }))}]}`,
    ],
    [
      "duplicate samples, the last non-empty",
      `{"shared":${j({ frames })},"profiles":[{"type":"sampled","samples":[[9]],"unit":"none","samples":[[0],[1]]}]}`,
    ],
    [
      "duplicate samples, the last empty",
      `{"shared":${j({ frames })},"profiles":[{"type":"sampled","samples":[[0]],"unit":"none","samples":[]}]}`,
    ],
    [
      "duplicate samples, the last not an array",
      `{"shared":${j({ frames })},"profiles":[{"type":"sampled","samples":[[0]],"samples":null}]}`,
    ],
    [
      "duplicate weights",
      `{"shared":${j({ frames })},"profiles":[{"type":"sampled","unit":"none","samples":[[0],[1]],"weights":[1],"weights":[4,5]}]}`,
    ],
    [
      "duplicate type and unit",
      `{"shared":${j({ frames })},"profiles":[{"type":"weird","unit":"bytes","samples":[[0]],"type":"sampled","unit":"seconds"}]}`,
    ],
    [
      "duplicate events",
      `{"shared":${j({ frames })},"profiles":[{"type":"evented","unit":"none","events":[],"events":${j(events)}}]}`,
    ],
    [
      "two profiles keys, the first empty",
      `{"profiles":[],"shared":${j({ frames })},"profiles":[${j(prof())}]}`,
    ],
    [
      "profiles key not an array, then a real one",
      `{"profiles":3,"shared":${j({ frames })},"profiles":[${j(prof())}]}`,
    ],
    [
      "a large unknown member",
      `{"shared":${j({ frames })},"junk":"${"x".repeat(900_000)}","profiles":[{"name":"${"y".repeat(500_000)}","big":[${"1,".repeat(100_000)}1],"type":"sampled","unit":"none","samples":[[0]]}]}`,
    ],
    [
      "garbage after profile 0 when frames came first",
      `{"shared":${j({ frames })},"profiles":[${j(prof())}, garbage here`,
    ],
    [
      "garbage after the document when frames came last",
      `{"profiles":[${j(prof())}],"shared":${j({ frames })}} trailing`,
    ],
    [
      "weights of zero everywhere",
      j({ shared: { frames }, profiles: [prof({ weights: [0, 0, 0, 0] })] }),
    ],
    ["empty samples", j({ shared: { frames }, profiles: [prof({ samples: [], weights: [] })] })],
    ["evented without events member", j({ shared: { frames }, profiles: [{ type: "evented" }] })],
    ["unused events in a sampled profile", j({ shared: { frames }, profiles: [prof({ events })] })],
  ])("%s", async (_n, text) => {
    const r = await same(text);
    expect(r.startsWith("E:")).toBe(errs.includes(_n));
  });

  it("results are right, not just equal", async () => {
    const t = `{"profiles":[{"type":"sampled","unit":"milliseconds","weights":[2,3,0],"samples":[[0,1],[0,1,2],[0]]}],"shared":${j({ frames })}}`;
    expect((await streamed(t, 3)).dataset).toMatchObject({
      unit: "cpu-ns",
      samples: [
        { stack: ["main", "work"], value: 2e6 },
        { stack: ["main", "work", "leaf"], value: 3e6 },
      ],
    });
  });
});

describe("streamed mode hostile input", () => {
  const sh = { frames };
  const cases: Array<[string, string]> = [
    ["unknown frame ref", j({ shared: sh, profiles: [{ type: "sampled", samples: [[7]] }] })],
    [
      "non-finite weight",
      `{"shared":${j(sh)},"profiles":[{"type":"sampled","samples":[[0]],"weights":[1e999]}]}`,
    ],
    [
      "weight not a number",
      j({ shared: sh, profiles: [{ type: "sampled", samples: [[0]], weights: ["1"] }] }),
    ],
    [
      "count mismatch",
      j({ shared: sh, profiles: [{ type: "sampled", samples: [[0]], weights: [1, 2] }] }),
    ],
    [
      "weights not an array",
      j({ shared: sh, profiles: [{ type: "sampled", samples: [[0]], weights: 5 }] }),
    ],
    ["non-array sample", j({ shared: sh, profiles: [{ type: "sampled", samples: [[0], 3] }] })],
    ["no samples", j({ shared: sh, profiles: [{ type: "sampled" }] })],
    [
      "out-of-order event",
      j({ shared: sh, profiles: [{ type: "evented", events: [ev("O", 0, 3), ev("C", 0, 1)] }] }),
    ],
    ["bad close", j({ shared: sh, profiles: [{ type: "evented", events: [ev("C", 0, 0)] }] })],
    ["event not an object", j({ shared: sh, profiles: [{ type: "evented", events: [4] }] })],
    [
      "unknown event type",
      j({ shared: sh, profiles: [{ type: "evented", events: [{ type: "X", at: 0, frame: 0 }] }] }),
    ],
    ["empty shared.frames (D-24)", j({ shared: { frames: [] }, profiles: [prof()] })],
    ["no shared", j({ profiles: [prof()] })],
    ["no profiles", j({ shared: sh, profiles: [] })],
    ["a long type", j({ shared: sh, profiles: [{ type: "q".repeat(100_000) }] })],
    ["type missing", j({ shared: sh, profiles: [{ samples: [] }] })],
    ["a frame with no name", j({ shared: { frames: [{ nom: "x" }] }, profiles: [prof()] })],
    [
      "malformed JSON inside an unused events",
      `{"shared":${j(sh)},"profiles":[{"type":"sampled","samples":[[0]],"events":[{"a":}]}]}`,
    ],
    ["profile not an object", j({ shared: sh, profiles: [5] })],
    ["root not an object", "[1,2]"],
    ["root a string", '"x"'],
    ["root an object that is not speedscope", '{"a":[1,{"b":2}]}'],
    ["root a scalar", "7"],
    ["truncated", `{"shared":${j(sh)},"profiles":[{"type":"sampled","samples":[[0],`],
    ["missing comma", `{"shared":${j(sh)} "profiles":[]}`],
  ];
  it.each(cases)("E_PARSE in both modes: %s", async (name, text) => {
    expect(await same(text, SYNTAX.includes(name))).toMatch(/^E:E_PARSE:/);
    if (name === "a long type") {
      const e = await streamed(text).catch((x: { diagnostics: Array<{ message: string }> }) => x);
      expect(
        (e as { diagnostics: Array<{ message: string }> }).diagnostics[0]?.message.length,
      ).toBeLessThan(300);
    }
  });
});

describe("streamed mode trigger", () => {
  const body = (n: number) =>
    j({
      $schema: SCHEMA,
      shared: { frames },
      profiles: [
        prof({
          samples: Array.from({ length: n }, (_, i) => [0, i % 3]),
          weights: Array.from({ length: n }, (_, i) => i % 5),
        }),
      ],
    });
  const real = (t: string) => speedscopeAdapter.parse(chunks(t, 5), OPTS);

  it("a value cap triggers the second pass, with the same result as the real adapter", async () => {
    const t = body(300);
    const capped = createSpeedscopeAdapter({ wholeProfileBytes: 200 });
    const r = rr(t, 9);
    const got = await capped.parse(chunks(t, 9), { ...OPTS, reread: r.reread });
    expect(JSON.stringify(got)).toBe(JSON.stringify(await real(t)));
    expect(r.calls()).toBe(3); // pass 1, samples, weights
  });
  it("without reread the cap is the old E_PARSE", async () => {
    const t = body(300);
    const capped = createSpeedscopeAdapter({ wholeProfileBytes: 200 });
    const e = await capped.parse(chunks(t, 9), OPTS).catch((x: unknown) => x);
    expect(
      (e as { diagnostics: Array<{ code: string; message: string }> }).diagnostics[0],
    ).toMatchObject({
      code: "E_PARSE",
    });
    expect(JSON.stringify(e)).toContain("value larger than 200 bytes");
  });
  it("the real adapter never calls reread on an input that fits", async () => {
    const t = body(50);
    const r = rr(t, 9);
    await speedscopeAdapter.parse(chunks(t, 9), { ...OPTS, reread: r.reread });
    expect(r.calls()).toBe(0);
  });
  it("counts the passes: 2 without weights, 2 evented", async () => {
    const capped = createSpeedscopeAdapter({ wholeProfileBytes: 200 });
    const t1 = j({
      shared: { frames },
      profiles: [prof({ weights: undefined, samples: Array.from({ length: 100 }, () => [0]) })],
    });
    const r1 = rr(t1, 9);
    await capped.parse(chunks(t1, 9), { ...OPTS, reread: r1.reread });
    expect(r1.calls()).toBe(2);
    const t2 = j({
      shared: { frames },
      profiles: [
        {
          type: "evented",
          unit: "none",
          endValue: 400,
          events: [...Array(30).keys()].flatMap((i) => [
            ev("O", 0, i * 10),
            ev("C", 0, i * 10 + 5),
          ]),
        },
      ],
    });
    const r2 = rr(t2, 9);
    const got = await capped.parse(chunks(t2, 9), { ...OPTS, reread: r2.reread });
    expect(r2.calls()).toBe(2);
    expect(JSON.stringify(got)).toBe(JSON.stringify(await real(t2)));
  });
  it("a changed input is E_PARSE", async () => {
    const t = body(100);
    const shorter = body(60);
    let n = 0;
    const reread = () => chunks(++n === 1 ? t : shorter, 9);
    const e = await createSpeedscopeAdapter({ wholeProfileBytes: 1 })
      .parse(chunks(t, 9), { ...OPTS, reread })
      .catch((x: unknown) => x);
    expect(JSON.stringify(e)).toContain("changed while it was read");
  });
  it("an input that grew is E_PARSE too", async () => {
    const t = body(60);
    const longer = body(100);
    let n = 0;
    const reread = () => chunks(++n === 1 ? t : longer, 9);
    const e = await createSpeedscopeAdapter({ wholeProfileBytes: 1 })
      .parse(chunks(t, 9), { ...OPTS, reread })
      .catch((x: unknown) => x);
    expect(JSON.stringify(e)).toContain("changed while it was read");
  });
  it("E_FILE_TOO_LARGE still applies in the second pass", async () => {
    const t = body(100);
    const e = await createSpeedscopeAdapter({ wholeProfileBytes: 1 })
      .parse(chunks(t, 9), { ...OPTS, maxBytes: 400, reread: rr(t, 9).reread })
      .catch((x: unknown) => x);
    expect((e as { diagnostics: Array<{ code: string }> }).diagnostics[0]?.code).toBe(
      "E_FILE_TOO_LARGE",
    );
  });
});

describe("streamed mode: pass 2 checks the member it seeks to (Q01)", () => {
  const fr = JSON.stringify(frames);
  const mk = (a: string, b: string) =>
    `{"shared":{"frames":${fr}},"profiles":[{"type":"sampled","unit":"none","${a}":[[0],[1]],"${b}":[1,2]}]}`;
  const run = async (first: string, second: string) => {
    let n = 0;
    const reread = () => chunks(++n === 1 ? first : second, 9);
    return outcome(forced.parse(chunks(first, 9), { ...OPTS, reread }));
  };
  it("a different key at the recorded ordinal is E_PARSE changed", async () => {
    const r = await run(mk("samples", "weights"), mk("foo", "weights"));
    expect(r).toMatch(/^E:E_PARSE:.*changed while it was read/);
  });
  it("swapped samples and weights with the same counts is E_PARSE changed", async () => {
    const swapped = `{"shared":{"frames":${fr}},"profiles":[{"type":"sampled","unit":"none","weights":[[0],[1]],"samples":[1,2]}]}`;
    const r = await run(mk("samples", "weights"), swapped);
    expect(r).toMatch(/^E:E_PARSE:.*changed while it was read/);
  });
  it("an unchanged input is fine", async () => {
    expect(await run(mk("samples", "weights"), mk("samples", "weights"))).not.toMatch(/^E:/);
  });
});
