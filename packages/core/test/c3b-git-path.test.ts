// C3b review Q01: the gitignore probe runs git only from an absolute PATH entry outside cwd, never on win32.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveGitPath } from "../src/pipeline/fetch.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "miraviz-c3b-git-"));
  dirs.push(d);
  return d;
};
const plant = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "git");
  writeFileSync(p, "#!/bin/sh\nexit 0\n");
  chmodSync(p, 0o755);
  return p;
};

describe.skipIf(process.platform === "win32")("resolveGitPath", () => {
  it("skips empty, relative, cwd-equal and inside-cwd entries; takes the first absolute one outside", () => {
    const cwd = tmp();
    plant(cwd);
    plant(join(cwd, "bin"));
    const good = plant(join(tmp(), "usr-bin"));
    const path = ["", ".", "bin", "./bin", cwd, `${cwd}/`, join(cwd, "bin"), join(good, "..")].join(
      delimiter,
    );
    expect(resolveGitPath(cwd, path, "linux")).toBe(good);
  });
  it("null when no entry has an executable git file", () => {
    const cwd = tmp();
    plant(cwd);
    const dir = join(tmp(), "d");
    mkdirSync(dir);
    writeFileSync(join(dir, "git"), "not executable");
    const asDir = tmp();
    mkdirSync(join(asDir, "git"));
    expect(resolveGitPath(cwd, [".", cwd, dir, asDir].join(delimiter), "linux")).toBeNull();
    expect(resolveGitPath(cwd, undefined, "linux")).toBeNull();
  });
  it("null on win32, whatever PATH holds", () => {
    const cwd = tmp();
    const good = plant(join(tmp(), "bin"));
    expect(resolveGitPath(cwd, join(good, ".."), "win32")).toBeNull();
  });
});
