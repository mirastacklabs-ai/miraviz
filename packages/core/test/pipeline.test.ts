import { describe, expect, it } from "vitest";
import { createPipeline, type PipelineDeps } from "../src/index.js";

const deps = {} as PipelineDeps;

// Every stage has landed (init: X1); the stub-rejection rows are gone. The stages' own tests live in the CLI package.
describe("pipeline skeleton", () => {
  it("exposes every stage", () => {
    const p = createPipeline(deps);
    for (const k of ["profile", "validate", "fetch", "render", "init", "live"] as const) {
      expect(typeof p[k]).toBe("function");
    }
  });
});
