import { describe, expect, it } from "vitest";
import { createPipeline, type PipelineDeps } from "../src/index.js";

const deps = {} as PipelineDeps;

async function code(p: Promise<unknown>): Promise<string | undefined> {
  const e = (await p.catch((x: unknown) => x)) as {
    diagnostics?: Array<{ code: string; message: string }>;
  };
  return e.diagnostics?.[0] ? `${e.diagnostics[0].code}: ${e.diagnostics[0].message}` : undefined;
}

// TEMPORARY: every stub assertion below is replaced by its owning task as the stage lands:
//   validate -> P2, render -> P3, init -> X1 (live: P9, tested in live.test.ts) (contracts §1.4). Delete the row (and keep the real stage's own tests) when that task merges.
describe("pipeline skeleton (TEMPORARY stubs, see the owner tasks above)", () => {
  const p = createPipeline(deps);
  it.each([
    ["validate", () => p.validate("x")],
    ["render", () => p.render("x", { formats: ["html"] })],
    ["init", () => p.init("x")],
  ])("%s rejects with E_INTERNAL not implemented", async (_name, call) => {
    expect(await code(call())).toBe("E_INTERNAL: not implemented");
  });
});
