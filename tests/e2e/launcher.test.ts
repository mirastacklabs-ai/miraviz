import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import pkg from "../../packages/cli/package.json" with { type: "json" };

const launcher = resolve(__dirname, "../../plugin/bin/miraviz");
const bundle = resolve(__dirname, "../../plugin/bin/miraviz.mjs");

function launch(args: string[]) {
  const r = spawnSync(launcher, args, { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("launcher e2e", () => {
  beforeAll(() => {
    if (!existsSync(bundle)) {
      throw new Error(`bundle missing at ${bundle}: run 'scripts/dev.sh build' first`);
    }
  });

  it("--version runs the built bundle", () => {
    const r = launch(["--version"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(pkg.version);
  });

  it("--version --json prints JSON", () => {
    const r = launch(["--version", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ version: pkg.version });
  });

  it("unknown command exits 2", () => {
    expect(launch(["bogus"]).code).toBe(2);
  });

  it("stub command exits 3", () => {
    const r = launch(["validate", "spec.json"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("not implemented yet");
  });
});
