// LG2 / M6: a log spec validates and renders end to end (no E_INTERNAL), offline, and `profile` stays <= 4 KB.
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const FIXTURES = join(__dirname, "fixtures/skill-visualize");
const SPEC = {
  version: "1",
  title: "Log volume",
  ask: "how many log lines per level over time?",
  data: { app: { file: "app-logs.ndjson" } },
  panels: [
    {
      id: "volume",
      title: "Log volume by level",
      intent: "log-volume",
      data: "app",
      transform: [{ op: "group_by_level", step: "1m" }],
      chart: "bar",
      rationale: "Count lines per minute, stacked by level.",
    },
    {
      id: "lines",
      title: "Log lines",
      intent: "log-table",
      data: "app",
      chart: "table",
      rationale: "The newest lines for context.",
    },
  ],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-lg2-"));
  cpSync(FIXTURES, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (s) => (out += s), err: (s) => (err += s) }, { cwd: dir });
  return { code, out, err };
}

describe("log specs end to end", () => {
  it("validate: zero diagnostics", async () => {
    writeFileSync(join(dir, "x.miraviz.json"), JSON.stringify(SPEC));
    const r = await exec(["validate", "x.miraviz.json", "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { diagnostics: unknown[] };
    expect(doc.diagnostics).toEqual([]);
  });
  it("render --html writes a page with the volume chart and the table", async () => {
    writeFileSync(join(dir, "x.miraviz.json"), JSON.stringify(SPEC));
    const r = await exec(["render", "x.miraviz.json", "--html", "--out", "out", "--json"]);
    expect(r.err).toBe("");
    expect(r.out).not.toContain("E_INTERNAL");
    expect(r.code).toBe(0);
    const files = readdirSync(join(dir, "out"));
    const html = files.find((f) => f.endsWith(".html"));
    expect(html).toBeDefined();
    const page = readFileSync(join(dir, "out", html as string), "utf8");
    expect(page).toContain("timeout calling db");
    expect(existsSync(join(dir, "out"))).toBe(true);
  });
  it("profile: a log file summarizes under 4 KB", async () => {
    const r = await exec(["profile", "app-logs.ndjson", "--json"]);
    expect(r.code).toBe(0);
    expect(new TextEncoder().encode(r.out).length).toBeLessThanOrEqual(4096);
    const s = JSON.parse(r.out) as { kind: string; log: { count: number; levels: unknown[] } };
    expect(s.kind).toBe("log");
    expect(s.log.count).toBe(4);
  });
});
