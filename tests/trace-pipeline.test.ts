// TR2: trace specs validate and render end to end (real adapters, transforms, summary; no network).
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/skill-visualize");
const spec = (panel: Record<string, unknown>) =>
  JSON.stringify({
    version: "1",
    title: "Traces",
    ask: "why is /cart slow?",
    data: { t: { file: "traces.json" } },
    panels: [{ id: "p", title: "P", rationale: "r", data: "t", ...panel }],
  });
const PANELS = [
  { intent: "trace-waterfall", chart: "waterfall" },
  { intent: "trace-list", chart: "scatter" },
];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-tr2-"));
  cpSync(FIXTURES, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: string[]) {
  let out = "";
  const code = await run(args, { out: (s) => (out += s), err: () => undefined }, { cwd: dir });
  return { code, out };
}
const errors = (out: string) =>
  (JSON.parse(out) as { diagnostics: Array<{ code: string; severity: string }> }).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
const bytes = (s: string) => new TextEncoder().encode(s).length;

describe("trace specs", () => {
  it("validate and render with zero errors", async () => {
    for (const p of PANELS) {
      writeFileSync(join(dir, "s.miraviz.json"), spec(p));
      expect(errors((await cli(["validate", "s.miraviz.json", "--json"])).out), p.intent).toEqual(
        [],
      );
      const r = await cli(["render", "s.miraviz.json", "--html", "--out", "out", "--json"]);
      expect(r.code, r.out).toBe(0);
      expect(errors(r.out)).toEqual([]);
    }
  });

  it("profile --json: trace summary within 4 KB", async () => {
    const r = await cli(["profile", "traces.json", "--json"]);
    expect(r.code).toBe(0);
    expect(bytes(r.out)).toBeLessThanOrEqual(4096);
    const s = JSON.parse(r.out);
    expect(s.kind).toBe("trace");
    expect(s.trace).toMatchObject({
      traceCount: 2,
      spanCount: 4,
      maxDepth: 3,
      durationMs: { min: 50, max: 80 },
    });
    expect(s.trace.services).toEqual([
      { name: "web", spans: 2 },
      { name: "cart", spans: 1 },
      { name: "db", spans: 1 },
    ]);
  });

  it("profile (human): trace fields, within 4 KB, no control characters", async () => {
    const r = await cli(["profile", "traces.json"]);
    expect(r.code).toBe(0);
    expect(bytes(r.out)).toBeLessThanOrEqual(4096);
    expect(r.out).toContain("kind: trace");
    expect(r.out).toContain("trace.traceCount: 2");
    expect(r.out).toContain("trace.services[0]: web spans=2");
    // eslint-disable-next-line no-control-regex
    expect(r.out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
  });
});
