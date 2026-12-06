import { describe, expect, it } from "vitest";
import { ExitCode, VERSION, run } from "../src/index.js";
import pkg from "../package.json" with { type: "json" };

function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = run(argv, {
    out: (s) => (out += s),
    err: (s) => (err += s),
  });
  return { code, out, err };
}

describe("cli skeleton", () => {
  it("exposes exit code constants", () => {
    expect(ExitCode).toEqual({ OK: 0, VALIDATION: 1, INPUT: 2, INTERNAL: 3, BACKEND: 4 });
  });

  it("--version prints the package version", () => {
    const r = exec(["--version"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${pkg.version}\n`);
    expect(VERSION).toBe(pkg.version);
  });

  it("--version --json prints machine-readable output", () => {
    const r = exec(["--version", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ version: pkg.version });
  });

  it("--help lists every command", () => {
    const r = exec(["--help"]);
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

  it("unknown command exits 2", () => {
    const r = exec(["bogus"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("bogus");
  });

  it("unimplemented command exits 3", () => {
    const r = exec(["validate", "spec.json"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("not implemented yet");
  });

  it("unimplemented command with --json emits a JSON error on stdout", () => {
    const r = exec(["render", "spec.json", "--json"]);
    expect(r.code).toBe(3);
    expect(JSON.parse(r.out)).toEqual({ error: { code: 3, message: "not implemented yet" } });
  });
});
