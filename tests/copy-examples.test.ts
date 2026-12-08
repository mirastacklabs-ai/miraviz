// C5 review Q02 (D-162): `plugin/examples` (shipped in the npm package and in the marketplace release commit) holds only
// git-tracked example files and never a dotfile or dot-directory (`.env.local`, `.miraviz/`, `.DS_Store`).
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { copyExamples, listExamples } from "../packages/cli/scripts/copy-examples.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split("\\").join("/"))
    .sort();
}

/** A scratch repo: tracked examples plus the untracked or ignored files a working copy accumulates. */
function scratchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-examples-"));
  tmp.push(dir);
  const put = (f: string, body = "x\n") => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  };
  const git = (...a: string[]) =>
    expect(spawnSync("git", a, { cwd: dir, encoding: "utf8" }).status, a.join(" ")).toBe(0);
  git("init", "-q");
  put(".gitignore", ".env*\n.miraviz/\n.DS_Store\n");
  put("examples/a/spec.yaml");
  put("examples/a/data.json");
  put("examples/b/spec.yaml");
  put("examples/b/.keep"); // tracked, but a dotfile
  git("add", "-f", ".gitignore", "examples/a", "examples/b");
  put("examples/a/.env.local", "SECRET=1\n");
  put("examples/.DS_Store");
  put("examples/b/.miraviz/cache.json");
  put("examples/c/untracked.yaml");
  return dir;
}

describe("copyExamples", () => {
  it("copies only git-tracked files, and no dotfile even when tracked", () => {
    const repo = scratchRepo();
    const out = join(repo, "out");
    const r = copyExamples(repo, out);
    expect(r.mode).toBe("git");
    expect(r.files).toEqual(["a/data.json", "a/spec.yaml", "b/spec.yaml"]);
    expect(walk(out)).toEqual(r.files);
  });

  it("without git, falls back to every file that is not a dotfile or under a dot-directory", () => {
    const repo = scratchRepo();
    const out = join(repo, "out");
    const r = copyExamples(repo, out, { useGit: false });
    expect(r.mode).toBe("walk");
    expect(r.files).toEqual(["a/data.json", "a/spec.yaml", "b/spec.yaml", "c/untracked.yaml"]);
    expect(walk(out)).toEqual(r.files);
  });

  it("replaces the destination, so a stale file never survives a rebuild", () => {
    const repo = scratchRepo();
    const out = join(repo, "out");
    mkdirSync(join(out, "old"), { recursive: true });
    writeFileSync(join(out, "old/.env.local"), "x\n");
    copyExamples(repo, out);
    expect(walk(out)).toEqual(["a/data.json", "a/spec.yaml", "b/spec.yaml"]);
  });

  it("the built plugin/examples has no dotfiles and exactly the tracked example files", () => {
    const built = walk(join(ROOT, "plugin/examples"));
    expect(built.length, "build first: scripts/dev.sh build").toBeGreaterThan(0);
    expect(built.filter((f) => f.split("/").some((s) => s.startsWith(".")))).toEqual([]);
    expect(built).toEqual(listExamples(ROOT).files);
  });
});
