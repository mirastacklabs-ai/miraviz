import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

  it("the bundle ships its raster assets (wasm, fonts, OFL texts)", () => {
    const assets = resolve(__dirname, "../../plugin/bin/assets");
    for (const f of [
      "resvg.wasm",
      "fonts/Inter-Regular.ttf",
      "fonts/Inter-Bold.ttf",
      "fonts/JetBrainsMono-Regular.ttf",
      "fonts/OFL-Inter.txt",
      "fonts/OFL-JetBrainsMono.txt",
    ]) {
      expect(existsSync(join(assets, f)), f).toBe(true);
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
    const r = launch(["serve", "spec.json"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("not implemented yet");
  });

  it("render --png from the built bundle finds its wasm and fonts", () => {
    const dir = mkdtempSync(join(tmpdir(), "miraviz-e2e-"));
    try {
      writeFileSync(
        join(dir, "m.json"),
        JSON.stringify({
          status: "success",
          data: {
            resultType: "matrix",
            result: [
              {
                metric: { job: "a" },
                values: [
                  [1700000000, "1"],
                  [1700000060, "2"],
                ],
              },
            ],
          },
        }),
      );
      writeFileSync(
        join(dir, "s.miraviz.json"),
        JSON.stringify({
          version: "1",
          title: "T",
          ask: "A",
          data: { m: { file: "m.json", metricType: "gauge" } },
          panels: [
            { id: "p", title: "P", intent: "trend", data: "m", chart: "line", rationale: "r" },
          ],
        }),
      );
      const r = spawnSync(launcher, ["render", "s.miraviz.json", "--png", "--json"], {
        encoding: "utf8",
        cwd: dir,
      });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const png = readFileSync(join(dir, "s.png"));
      expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
