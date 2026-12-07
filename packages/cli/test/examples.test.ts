// X1: `miraviz examples list | show | copy` (contracts §9). Reads the repo-root `examples/` (the bundle reads
// `plugin/examples/`, checked by tests/e2e/launcher.test.ts).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";

const REPO_EXAMPLES = join(__dirname, "../../../examples");
const NAMES = readdirSync(REPO_EXAMPLES).sort();
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-x1-ex-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

async function exec(argv: string[], examplesDir?: string) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    { cwd, ...(examplesDir ? { examplesDir } : {}) },
  );
  return { code, out, err };
}
const errCode = (out: string): string => JSON.parse(out).diagnostics[0].code;

describe("examples list", () => {
  it("lists every bundled example, sorted, with title, kind, intent and chart", async () => {
    const r = await exec(["examples", "list", "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(true);
    expect(doc.examples.map((e: { name: string }) => e.name)).toEqual(NAMES);
    expect(doc.examples).toContainEqual({
      name: "cpu-flame",
      title: "Where the CPU goes",
      kind: "profile",
      intent: "flame",
      chart: "flamegraph",
    });
    expect(new Set(doc.examples.map((e: { kind: string }) => e.kind))).toEqual(
      new Set(["metric", "log", "trace", "profile"]),
    );
  });
  it("human output has one line per example", async () => {
    const r = await exec(["examples", "list"]);
    expect(r.out.trim().split("\n")).toHaveLength(NAMES.length);
    expect(r.out).toContain("error-rate  metric  trend/line");
  });
  it("cuts the list at 16 KiB and says so", async () => {
    const dir = join(cwd, "ex");
    for (let i = 0; i < 120; i++) {
      const name = `ex-${String(i).padStart(3, "0")}`;
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(
        join(dir, name, "spec.miraviz.json"),
        JSON.stringify({ title: "T".repeat(120), panels: [{ intent: "trend", chart: "line" }] }),
      );
    }
    const r = await exec(["examples", "list", "--json"], dir);
    expect(Buffer.byteLength(r.out)).toBeLessThanOrEqual(16384);
    const doc = JSON.parse(r.out);
    expect(doc.truncated).toBe(true);
    expect(doc.examples.length).toBeLessThan(120);
  });
  it("a missing examples directory is E_INTERNAL (exit 3)", async () => {
    const r = await exec(["examples", "list", "--json"], join(cwd, "nope"));
    expect(r.code).toBe(3);
    expect(errCode(r.out)).toBe("E_INTERNAL");
  });
});

describe("examples show", () => {
  it("returns title, description, the spec and the file list", async () => {
    const r = await exec(["examples", "show", "error-rate", "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc).toMatchObject({ ok: true, name: "error-rate", title: "Cart 5xx error rate" });
    expect(doc.description).toBe("Is the cart service returning more 5xx errors over time?");
    expect(doc.spec.panels[0].intent).toBe("trend");
    expect(doc.files).toEqual(["README.md", "data/errors.json", "spec.miraviz.json"]);
  });
  it("human output prints the spec", async () => {
    const r = await exec(["examples", "show", "cpu-flame"]);
    expect(r.out).toContain('"intent": "flame"');
    expect(r.out).toContain("  data/cpu-before.pprof");
  });
  it.each(["../etc", "Bad", "a/b", "-x", ""])("name %j is E_USAGE", async (n) => {
    const r = await exec(["examples", "show", n, "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_USAGE");
  });
  it("an unknown name is E_FILE_NOT_FOUND", async () => {
    const r = await exec(["examples", "show", "nope", "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_FILE_NOT_FOUND");
  });
  it("a spec too large for the output cap is E_OUTPUT_TOO_LARGE", async () => {
    const dir = join(cwd, "ex");
    mkdirSync(join(dir, "big"), { recursive: true });
    writeFileSync(
      join(dir, "big", "spec.miraviz.json"),
      JSON.stringify({ title: "T", ask: "a", panels: [{ rationale: "x".repeat(20000) }] }),
    );
    const r = await exec(["examples", "show", "big", "--json"], dir);
    expect(errCode(r.out)).toBe("E_OUTPUT_TOO_LARGE");
    const h = await exec(["examples", "show", "big"], dir);
    expect(h.code).toBe(2);
    expect(h.out).toBe("");
    expect(h.err).toContain("E_OUTPUT_TOO_LARGE");
  });
  it("a broken bundled example is E_INTERNAL", async () => {
    const dir = join(cwd, "ex");
    mkdirSync(join(dir, "bad"), { recursive: true });
    writeFileSync(join(dir, "bad", "spec.miraviz.json"), "{nope");
    const r = await exec(["examples", "show", "bad", "--json"], dir);
    expect(r.code).toBe(3);
  });
});

describe("examples copy", () => {
  it.each(NAMES)("%s copies into <cwd>/<name>/ and then validates and renders", async (name) => {
    const r = await exec(["examples", "copy", name, "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc.dir).toBe(name);
    for (const f of doc.files) expect(existsSync(join(cwd, name, f))).toBe(true);
    const spec = `${name}/spec.miraviz.json`;
    const v = await exec(["validate", spec, "--json"]);
    expect(JSON.parse(v.out)).toMatchObject({ ok: true, errorCount: 0 });
    const rr = await exec(["render", spec, "--html", "--json"]);
    expect(rr.code).toBe(0);
    expect(JSON.parse(rr.out).outputs[0].format).toBe("html");
  });
  it("refuses to overwrite (E_FILE_EXISTS) and keeps the existing directory", async () => {
    mkdirSync(join(cwd, "error-rate"));
    writeFileSync(join(cwd, "error-rate", "mine.txt"), "x");
    const r = await exec(["examples", "copy", "error-rate", "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_FILE_EXISTS");
    expect(readdirSync(join(cwd, "error-rate"))).toEqual(["mine.txt"]);
  });
  it("refuses a dangling symlink at the target", async () => {
    symlinkSync(join(cwd, "elsewhere"), join(cwd, "error-rate"));
    const r = await exec(["examples", "copy", "error-rate", "--json"]);
    expect(errCode(r.out)).toBe("E_FILE_EXISTS");
    expect(existsSync(join(cwd, "elsewhere"))).toBe(false);
  });
  it("E_USAGE for a bad name, E_FILE_NOT_FOUND for an unknown one; nothing is written", async () => {
    expect(errCode((await exec(["examples", "copy", "../x", "--json"])).out)).toBe("E_USAGE");
    expect(errCode((await exec(["examples", "copy", "nope", "--json"])).out)).toBe(
      "E_FILE_NOT_FOUND",
    );
    expect(readdirSync(cwd)).toEqual([]);
  });
  it("bundled examples stay under the stdout caps", async () => {
    for (const n of NAMES) {
      const r = await exec(["examples", "show", n, "--json"]);
      expect(Buffer.byteLength(r.out)).toBeLessThanOrEqual(16384);
      expect(JSON.parse(r.out).truncated).toBeUndefined();
      expect(readFileSync(join(REPO_EXAMPLES, n, "README.md"), "utf8")).toContain(
        `examples copy ${n}`,
      );
    }
  });
});

describe("examples usage", () => {
  it.each([
    [["examples"], "needs list, show or copy"],
    [["examples", "bogus"], "unknown examples command"],
    [["examples", "list", "x"], "takes no arguments"],
    [["examples", "show"], "exactly one"],
    [["examples", "copy", "a", "b"], "exactly one"],
    [["examples", "list", "--bogus"], "unknown flag"],
  ])("%j", async (argv, text) => {
    const r = await exec([...argv, "--json"]);
    expect(r.code).toBe(2);
    const d = JSON.parse(r.out).diagnostics[0];
    expect(d.code).toBe("E_USAGE");
    expect(d.message).toContain(text);
  });
});
