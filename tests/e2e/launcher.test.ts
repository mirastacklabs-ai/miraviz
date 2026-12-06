import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import pkg from "../../packages/cli/package.json" with { type: "json" };

describe("launcher e2e", () => {
  it("plugin/bin/miraviz --version runs the built bundle", () => {
    const launcher = resolve(__dirname, "../../plugin/bin/miraviz");
    const out = execFileSync(launcher, ["--version"], { encoding: "utf8" });
    expect(out.trim()).toBe(pkg.version);
  });
});
