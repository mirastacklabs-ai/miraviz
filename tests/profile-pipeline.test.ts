// PR2: profile specs validate and render end to end (real adapters, transforms, summary; no network).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/skill-visualize");
const spec = (panel: Record<string, unknown>) =>
  JSON.stringify({
    version: "1",
    title: "CPU",
    ask: "what changed?",
    data: { before: { file: "cpu-before.pprof" }, after: { file: "cpu-after.pprof" } },
    panels: [{ id: "p", title: "P", rationale: "r", ...panel }],
  });
const DIFF = {
  intent: "flame-diff",
  data: "after",
  chart: "flamegraph",
  transform: [{ op: "diff", baseline: "before" }],
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-pr2-"));
  cpSync(FIXTURES, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: string[], stages?: object) {
  let out = "";
  const code = await run(args, { out: (s) => (out += s), err: () => undefined }, {
    cwd: dir,
    stages,
  } as never);
  return { code, out };
}
const errors = (out: string) =>
  (JSON.parse(out) as { diagnostics: Array<{ code: string; severity: string }> }).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

describe("profile specs", () => {
  it("validate: flame, flame-diff and self_time/total_time panels have zero errors", async () => {
    for (const panel of [
      { intent: "flame", data: "after", chart: "flamegraph" },
      DIFF,
      {
        intent: "ranking",
        data: "after",
        chart: "bar-horizontal",
        transform: [{ op: "self_time" }],
      },
      {
        intent: "ranking",
        data: "after",
        chart: "bar-horizontal",
        transform: [{ op: "total_time" }],
      },
    ]) {
      writeFileSync(join(dir, "s.miraviz.json"), spec(panel));
      const r = await cli(["validate", "s.miraviz.json", "--json"]);
      expect(errors(r.out), JSON.stringify(panel)).toEqual([]);
    }
  });

  it("validate: diff with an unknown baseline is E_UNKNOWN_DATA_REF", async () => {
    writeFileSync(
      join(dir, "s.miraviz.json"),
      spec({ ...DIFF, transform: [{ op: "diff", baseline: "nope" }] }),
    );
    expect(errors((await cli(["validate", "s.miraviz.json", "--json"])).out)).toContain(
      "E_UNKNOWN_DATA_REF",
    );
  });

  it("validate: a diff against a different-unit profile is E_TRANSFORM_KIND", async () => {
    writeFileSync(join(dir, "heap.folded"), "main;alloc 5\n");
    writeFileSync(join(dir, "s.miraviz.json"), spec(DIFF));
    const sp = JSON.parse(readFileSync(join(dir, "s.miraviz.json"), "utf8"));
    sp.data.before = { file: "errors.json" };
    writeFileSync(join(dir, "s.miraviz.json"), JSON.stringify(sp));
    expect(errors((await cli(["validate", "s.miraviz.json", "--json"])).out)).toContain(
      "E_TRANSFORM_KIND",
    );
  });

  it("profile: summarizes a pprof file in <= 4 KB", async () => {
    const r = await cli(["profile", "cpu-after.pprof", "--json"]);
    expect(new TextEncoder().encode(r.out).length).toBeLessThanOrEqual(4096);
    const s = JSON.parse(r.out);
    expect(s.kind).toBe("profile");
    expect(s.profile.total).toBe(1050);
    expect(s.profile.topSelf[0]).toEqual({ frame: "render", self: 700, selfPct: 66.7 });
  });

  it("render (M4): a diff of two pprof files renders a diff flame (real render-flame)", async () => {
    writeFileSync(join(dir, "s.miraviz.json"), spec(DIFF));
    const r = await cli(["render", "s.miraviz.json", "--html", "--svg", "--out", "out", "--json"]);
    expect(r.code).toBe(0);
    const files = readdirSync(join(dir, "out"));
    const svg = readFileSync(
      join(
        dir,
        "out",
        files.find((f) => f.endsWith(".svg"))!,
      ),
      "utf8",
    );
    const html = readFileSync(
      join(
        dir,
        "out",
        files.find((f) => f.endsWith(".html"))!,
      ),
      "utf8",
    );
    expect(svg).toContain("render");
    expect(svg).toContain("handler");
    expect(svg).toContain("cache");
    expect(html).toContain('"flame"');
    expect(html).toContain("miravizWidgets");
    expect(html).toContain("cache");
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });
});
