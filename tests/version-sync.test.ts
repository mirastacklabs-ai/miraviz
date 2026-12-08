// C5 (D-159): the npm package, CLI package, plugin manifest and marketplace entry carry one version.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { TARGETS, checkVersions, writeVersions } from "../scripts/version-sync.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp: string[] = [];
function copyRepoFiles(): string {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-vs-"));
  tmp.push(dir);
  for (const f of [
    ...(TARGETS as { file: string }[]).map((t) => t.file),
    "scripts/version-sync.mjs",
  ]) {
    cpSync(join(ROOT, f), join(dir, f), { recursive: true });
  }
  return dir;
}
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("version sync", () => {
  it("the repo versions agree (the CI check)", () => {
    const r = checkVersions(ROOT);
    expect(r.found.map((f: { version: string }) => f.version)).toEqual(
      r.found.map(() => r.expected),
    );
    expect(r.ok).toBe(true);
  });

  it("the script exits 0 on the repo and 1 on a mismatch", () => {
    expect(
      spawnSync("node", [join(ROOT, "scripts/version-sync.mjs")], { encoding: "utf8" }).status,
    ).toBe(0);
    const dir = copyRepoFiles();
    const f = join(dir, "plugin/.claude-plugin/plugin.json");
    writeFileSync(f, readFileSync(f, "utf8").replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
    const r = spawnSync("node", [join(dir, "scripts/version-sync.mjs")], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL plugin/.claude-plugin/plugin.json: 9.9.9");
    expect(r.stderr).toContain("FAIL version-sync");
  });

  it("detects a marketplace mismatch and --write repairs every target", () => {
    const dir = copyRepoFiles();
    const m = join(dir, ".claude-plugin/marketplace.json");
    writeFileSync(m, readFileSync(m, "utf8").replace(/"version": "[^"]+"/, '"version": "0.0.1"'));
    const cli = join(dir, "packages/cli/package.json");
    writeFileSync(
      cli,
      readFileSync(cli, "utf8").replace(/"version": "[^"]+"/, '"version": "0.0.2"'),
    );
    expect(checkVersions(dir).ok).toBe(false);
    expect(writeVersions(dir).sort()).toEqual([
      ".claude-plugin/marketplace.json",
      "packages/cli/package.json",
    ]);
    expect(checkVersions(dir).ok).toBe(true);
  });

  it("refuses a non-semver release version", () => {
    const dir = copyRepoFiles();
    for (const t of TARGETS as { file: string }[]) {
      const f = join(dir, t.file);
      writeFileSync(
        f,
        readFileSync(f, "utf8").replace(/"version": "[^"]+"/, '"version": "latest"'),
      );
    }
    expect(checkVersions(dir).ok).toBe(false);
  });
});
