import { describe, expect, it } from "vitest";
import { ExitCode, VERSION, run } from "../src/index.js";
import { fail } from "../src/sources-cmd.js";
import pkg from "../package.json" with { type: "json" };

const hasCtl = (s: string): boolean =>
  [...s].some((c) => (c.charCodeAt(0) < 32 && c !== "\n") || c.charCodeAt(0) === 127);

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    out: (s) => (out += s),
    err: (s) => (err += s),
  });
  return { code, out, err };
}

describe("cli skeleton", () => {
  it("exposes exit code constants", async () => {
    expect(ExitCode).toEqual({ OK: 0, VALIDATION: 1, INPUT: 2, INTERNAL: 3, BACKEND: 4 });
  });

  it("--version prints the package version", async () => {
    const r = await exec(["--version"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${pkg.version}\n`);
    expect(VERSION).toBe(pkg.version);
  });

  it("--version --json prints machine-readable output", async () => {
    const r = await exec(["--version", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ version: pkg.version });
  });

  it("--help lists every command", async () => {
    const r = await exec(["--help"]);
    expect(r.code).toBe(0);
    for (const c of [
      "profile",
      "sources",
      "fetch",
      "validate",
      "render",
      "init",
      "examples",
      "serve",
    ]) {
      expect(r.out).toContain(c);
    }
    expect(r.out).toContain("--json");
  });

  it("unknown command exits 2", async () => {
    const r = await exec(["bogus"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("bogus");
  });

  it("serve of a missing file exits 2 with the §9 failure envelope under --json", async () => {
    const r = await exec(["serve", "spec.json", "--json"]);
    expect(r.code).toBe(2);
    const j = JSON.parse(r.out);
    expect(j.ok).toBe(false);
    expect(j.diagnostics[0].code).toBe("E_FILE_NOT_FOUND");
  });

  it("unknown command: sanitized echo, E_USAGE envelope under --json", async () => {
    const r = await exec(["bo\x1b[31mgus\x07", "--json"]);
    expect(r.code).toBe(2);
    expect(hasCtl(r.out)).toBe(false);
    const j = JSON.parse(r.out);
    expect(j.ok).toBe(false);
    expect(j.diagnostics[0].code).toBe("E_USAGE");
    expect(j.diagnostics[0].message).toContain("bogus");
    const h = await exec(["bo\x1b[31mgus\x07"]);
    expect(hasCtl(h.err)).toBe(false);
  });

  it("failure diagnostics are sanitized and capped on the json and human paths", async () => {
    const d = [
      {
        code: "E_PARSE" as const,
        severity: "error" as const,
        file: `f\x1b[31m${"x".repeat(500)}`,
        pointer: `p\x07${"y".repeat(500)}`,
        message: `m\x1b]0;title\x07\x1b[2Jok${"z".repeat(500)}`,
        suggestion: `s\x01${"w".repeat(500)}`,
      },
    ];
    let out = "";
    let err = "";
    const io = { out: (s: string) => (out += s), err: (s: string) => (err += s) };
    fail(io, true, d);
    fail(io, false, d);
    expect(hasCtl(out + err)).toBe(false);
    const x = JSON.parse(out).diagnostics[0];
    expect(x.message.length).toBeLessThanOrEqual(300);
    expect(x.suggestion.length).toBeLessThanOrEqual(300);
    expect(x.pointer.length).toBeLessThanOrEqual(300);
    expect(x.file.length).toBeLessThanOrEqual(128);
    expect(x.message.startsWith("mok")).toBe(true);
  });

  it("--help --json is one JSON document listing the usage", async () => {
    const r = await exec(["--help", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(true);
    expect(doc.usage).toContain("miraviz examples list | show <name> | copy <name>");
  });

  it("<command> --help --json is that command's usage as JSON", async () => {
    for (const c of ["validate", "init", "examples", "serve", "fetch"]) {
      const r = await exec([c, "--help", "--json"]);
      expect(r.code).toBe(0);
      const doc = JSON.parse(r.out);
      expect(doc.ok).toBe(true);
      expect(doc.usage).toHaveLength(1);
      expect(doc.usage[0]).toContain(`miraviz ${c}`);
    }
  });

  it("unknown command --json is the failure envelope", async () => {
    const r = await exec(["bogus", "--json"]);
    expect(r.code).toBe(2);
    expect(r.err).toBe("");
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics[0]).toMatchObject({ code: "E_USAGE", severity: "error" });
  });

  it("an unknown flag in place of a command --json is the failure envelope", async () => {
    const r = await exec(["--bogus", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out)).toMatchObject({ ok: false });
  });
});
