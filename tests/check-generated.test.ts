// C5 review Q07 (D-162): `scripts/check-generated.sh` fails when a committed generated file or a tracked release output
// (bundle, assets, examples) differs from the fresh build, or when a release commit leaves a built file untracked.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = join(
  resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  "scripts/check-generated.sh",
);
const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

function repo(trackRelease: boolean): { dir: string; put: (f: string, body?: string) => void } {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-gen-"));
  tmp.push(dir);
  const put = (f: string, body = "x\n") => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  };
  const git = (...a: string[]) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  put(".gitignore", "plugin/bin/miraviz.mjs\nplugin/bin/assets\nplugin/examples\n");
  put("packages/render-echarts/src/bundle/echarts-bundle.generated.ts");
  put("packages/html/src/generated/browser-scripts.generated.ts");
  put("plugin/bin/miraviz.mjs");
  put("plugin/bin/assets/resvg.wasm");
  put("plugin/examples/a/spec.miraviz.json");
  git("add", ".gitignore", "packages");
  if (trackRelease)
    git("add", "-f", "plugin/bin/miraviz.mjs", "plugin/bin/assets", "plugin/examples");
  return { dir, put };
}
const run = (cwd: string) => spawnSync("sh", [SCRIPT], { cwd, encoding: "utf8" });

describe("check-generated", () => {
  it("passes on a clean tree, with or without a release commit", () => {
    for (const track of [false, true]) {
      const r = run(repo(track).dir);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(track ? "tracked release outputs match" : "not tracked");
    }
  });

  it("fails when a generated browser bundle changed", () => {
    const { dir, put } = repo(false);
    put("packages/html/src/generated/browser-scripts.generated.ts", "y\n");
    expect(run(dir).status).toBe(1);
  });

  it("ignores untracked local build outputs when there is no release commit", () => {
    const { dir, put } = repo(false);
    put("plugin/examples/b/new.json");
    put("plugin/bin/miraviz.mjs", "rebuilt\n");
    expect(run(dir).status).toBe(0);
  });

  it("fails when a tracked bundle, asset or example differs from the fresh build", () => {
    for (const f of [
      "plugin/bin/miraviz.mjs",
      "plugin/bin/assets/resvg.wasm",
      "plugin/examples/a/spec.miraviz.json",
    ]) {
      const { dir, put } = repo(true);
      put(f, "rebuilt\n");
      const r = run(dir);
      expect(r.status, f).toBe(1);
      expect(r.stderr).toContain("FAIL generated files differ");
    }
  });

  it("fails when the release commit leaves a built file untracked", () => {
    const { dir, put } = repo(true);
    put("plugin/examples/b/spec.miraviz.json");
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("plugin/examples/b/spec.miraviz.json");
  });
});
