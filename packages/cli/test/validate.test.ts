// contracts §9: `miraviz validate <spec>` end to end (real adapters and profile; the transform stage is a fake until MT2 lands).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Dataset, PipelineDeps } from "@miraviz/core";
import { run } from "../src/index.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p2-"));
  mkdirSync(join(cwd, "data"));
  writeFileSync(
    join(cwd, "data", "m.json"),
    JSON.stringify({
      status: "success",
      data: {
        resultType: "matrix",
        result: [
          {
            metric: { __name__: "up", job: "api" },
            values: [
              [1700000000, "1"],
              [1700000015, "1"],
            ],
          },
        ],
      },
    }),
  );
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const stages: Partial<PipelineDeps> = {
  transform: {
    apply: (d: Dataset) => ({
      ok: true,
      output: d,
      steps: [{ kind: "metric", labels: ["job"], seriesCount: 1, truncation: d.truncation }],
    }),
  } as unknown as PipelineDeps["transform"],
};

function spec(over: Record<string, unknown> = {}): string {
  const s = {
    version: "1",
    title: "t",
    ask: "a",
    data: { up: { file: "data/m.json" } },
    panels: [{ id: "up", title: "up", intent: "trend", data: "up", chart: "line", rationale: "r" }],
    ...over,
  };
  writeFileSync(join(cwd, "spec.miraviz.json"), JSON.stringify(s));
  return "spec.miraviz.json";
}

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (s) => (out += s), err: (s) => (err += s) }, { cwd, stages });
  return { code, out, err };
}

describe("miraviz validate", () => {
  it("a valid spec exits 0", async () => {
    const r = await exec(["validate", spec(), "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      valid: true,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      truncated: false,
    });
    expect(r.err).toBe("");
  });

  it("human output: summary on stdout", async () => {
    const r = await exec(["validate", spec()]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("valid: 0 errors, 0 warnings\n");
  });

  it("a fixture error exits 1 with sorted diagnostics", async () => {
    const s = spec({
      panels: [
        { id: "a", title: "a", intent: "trend", data: "upp", chart: "line", rationale: "r" },
        {
          id: "b",
          title: "b",
          intent: "trend",
          data: "up",
          chart: "bar-horizontal",
          rationale: "r",
        },
      ],
    });
    const r = await exec(["validate", s, "--json"]);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out) as {
      ok: boolean;
      errorCount: number;
      diagnostics: Array<{ code: string; pointer: string; suggestion?: string }>;
    };
    expect(doc.ok).toBe(false);
    expect(doc.errorCount).toBe(2);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["E_UNKNOWN_DATA_REF", "/panels/0/data"],
      ["E_INTENT_CHART_MISMATCH", "/panels/1/chart"],
    ]);
    expect(doc.diagnostics[0]?.suggestion).toBe('did you mean "up"?');
  });

  it("human errors go to stderr as one line each", async () => {
    const r = await exec([
      "validate",
      spec({
        panels: [
          { id: "a", title: "a", intent: "trend", data: "upp", chart: "line", rationale: "r" },
        ],
      }),
    ]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("invalid: 1 errors, 0 warnings\n");
    expect(r.err).toBe(
      'error E_UNKNOWN_DATA_REF spec.miraviz.json#/panels/0/data: data entry "upp" does not exist (did you mean "up"?)\n',
    );
  });

  it("a missing spec or a usage error exits 2", async () => {
    expect((await exec(["validate", "nope.miraviz.json", "--json"])).code).toBe(2);
    expect((await exec(["validate"])).code).toBe(2);
    expect((await exec(["validate", "a", "b"])).code).toBe(2);
    expect((await exec(["validate", "--bogus"])).code).toBe(2);
  });
});
