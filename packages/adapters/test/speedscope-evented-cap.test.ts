// E3 (D-185): the evented bound MAX_EVENTED_ENTRIES (open frames, trie nodes), scaled down to 4.
import { describe, expect, it, vi } from "vitest";
import { createSpeedscopeAdapter, speedscopeAdapter } from "../src/formats/speedscope.js";
import { OPTS, chunks, rr } from "./helpers.js";

vi.mock("../src/formats/profile-common.js", async (orig) => ({
  ...(await orig<typeof import("../src/formats/profile-common.js")>()),
  MAX_EVENTED_ENTRIES: 4,
}));

const frames = ["a", "b", "c", "d", "e", "f"].map((name) => ({ name }));
const ev = (type: "O" | "C", frame: number, at: number) => ({ type, frame, at });
const doc = (events: object[]) =>
  JSON.stringify({ shared: { frames }, profiles: [{ type: "evented", unit: "none", events }] });
const run = (t: string, streamed: boolean) =>
  (streamed ? createSpeedscopeAdapter({ wholeProfileBytes: 1 }) : speedscopeAdapter)
    .parse(chunks(t, 7), streamed ? { ...OPTS, reread: rr(t, 7).reread } : OPTS)
    .then(
      () => "ok",
      (e: { diagnostics: Array<{ code: string; message: string }> }) =>
        `${e.diagnostics[0]?.code}: ${e.diagnostics[0]?.message}`,
    );

describe.each([false, true])("MAX_EVENTED_ENTRIES (streamed: %s)", (streamed) => {
  it("four open frames are fine, a fifth is E_PARSE", async () => {
    const four = [0, 1, 2, 3].map((f) => ev("O", f, f));
    expect(await run(doc(four), streamed)).toBe("ok");
    expect(await run(doc([...four, ev("O", 4, 5)]), streamed)).toMatch(
      /E_PARSE.*more than 4 open frames/,
    );
  });
  it("distinct open stacks past the bound are E_PARSE", async () => {
    // [a], [b], [c], [d] are four nodes; [e] would be the fifth. Frames are closed in between: few are open at once.
    const evs: object[] = [];
    let at = 0;
    for (const f of [0, 1, 2, 3, 4]) evs.push(ev("O", f, at++), ev("C", f, at++));
    expect(await run(doc(evs.slice(0, 8)), streamed)).toBe("ok");
    expect(await run(doc(evs), streamed)).toMatch(/E_PARSE.*more than 4 distinct open stacks/);
  });
  it("reopening an existing stack does not add a node", async () => {
    const evs: object[] = [];
    for (let i = 0; i < 10; i++) evs.push(ev("O", 0, 2 * i), ev("C", 0, 2 * i + 1));
    expect(await run(doc(evs), streamed)).toBe("ok");
  });
});
