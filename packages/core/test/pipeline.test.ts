import { describe, expect, it } from "vitest";
import { createPipeline, type PipelineDeps } from "../src/index.js";
import { liveHtml } from "../src/pipeline/live-html.js";
import { livePanel } from "../src/pipeline/live-panel.js";
import { liveSaveSnapshot } from "../src/pipeline/live-save-snapshot.js";

const deps = {} as PipelineDeps;
const signal = new AbortController().signal;

async function code(p: Promise<unknown>): Promise<string | undefined> {
  const e = (await p.catch((x: unknown) => x)) as {
    diagnostics?: Array<{ code: string; message: string }>;
  };
  return e.diagnostics?.[0] ? `${e.diagnostics[0].code}: ${e.diagnostics[0].message}` : undefined;
}

// TEMPORARY: every stub assertion below is replaced by its owning task as the stage lands:
//   profile -> MT3, validate -> P2, render -> P3, fetch -> P8, live / livePanel / liveSaveSnapshot / liveHtml -> P9,
//   init -> X1 (contracts §1.4). Delete the row (and keep the real stage's own tests) when that task merges.
describe("pipeline skeleton (TEMPORARY stubs, see the owner tasks above)", () => {
  const p = createPipeline(deps);
  it.each([
    ["profile", () => p.profile("x")],
    ["validate", () => p.validate("x")],
    ["fetch", () => p.fetch("x", {})],
    ["render", () => p.render("x", { formats: ["html"] })],
    ["init", () => p.init("x")],
    ["live", () => p.live("x")],
    ["livePanel", () => livePanel(deps, "p", {}, signal)],
    ["liveSaveSnapshot", () => liveSaveSnapshot(deps, {}, signal)],
  ])("%s rejects with E_INTERNAL not implemented", async (_name, call) => {
    expect(await code(call())).toBe("E_INTERNAL: not implemented");
  });
  it("liveHtml throws E_INTERNAL not implemented", () => {
    expect(() => liveHtml(deps)).toThrowError("not implemented");
  });
});
