// C5 (D-159): the npm package, CLI package, plugin manifest and marketplace entry carry one version.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import * as versionSync from "../scripts/version-sync.mjs";

const { TARGETS, checkBundleVersion, checkVersions, writeVersions } = versionSync;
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

  it("--write on an in-sync repo leaves every file byte-identical", () => {
    const dir = copyRepoFiles();
    const before = (TARGETS as { file: string }[]).map((t) => readFileSync(join(dir, t.file)));
    expect(writeVersions(dir)).toEqual([]);
    (TARGETS as { file: string }[]).forEach((t, i) =>
      expect(readFileSync(join(dir, t.file)).equals(before[i] as Buffer), t.file).toBe(true),
    );
  });

  it("a bumped --write changes only the version strings (formatting kept, prettier-clean)", () => {
    const dir = copyRepoFiles();
    const files = (TARGETS as { file: string }[]).map((t) => t.file);
    const before = files.map((f) => readFileSync(join(dir, f), "utf8"));
    const old = checkVersions(dir).expected as string;
    const root = join(dir, "package.json");
    writeFileSync(
      root,
      readFileSync(root, "utf8").replace(`"version": "${old}"`, '"version": "7.8.9"'),
    );
    expect(writeVersions(dir).sort()).toEqual(files.slice(1).sort());
    expect(checkVersions(dir).ok).toBe(true);
    files.forEach((f, i) => {
      const a = (before[i] as string).split("\n");
      const b = readFileSync(join(dir, f), "utf8").split("\n");
      expect(b.length, f).toBe(a.length);
      const changed = b.flatMap((line, n) => (line === a[n] ? [] : [n]));
      expect(changed.length, f).toBe(1);
      const n = changed[0] as number;
      expect(b[n], f).toMatch(/^\s*"version": "7\.8\.9",?$/);
      expect(b[n]?.replace("7.8.9", old), f).toBe(a[n]);
    });
  });

  it("checks the version embedded in a tracked bundle (marketplace release commit)", () => {
    const dir = copyRepoFiles();
    const v = checkVersions(dir).expected as string;
    mkdirSync(join(dir, "plugin/bin"), { recursive: true });
    const bundle = join(dir, "plugin/bin/miraviz.mjs");
    const fake = (out: string) =>
      writeFileSync(bundle, `process.stdout.write(${JSON.stringify(out + "\n")});\n`);
    fake(v);
    expect(checkBundleVersion(dir, v, { tracked: () => true })).toEqual({
      checked: true,
      version: v,
      ok: true,
    });
    fake("0.0.1");
    expect(checkBundleVersion(dir, v, { tracked: () => true }).ok).toBe(false);
    // An untracked (gitignored, local) build is not checked: it is not what users install from git.
    expect(checkBundleVersion(dir, v, { tracked: () => false })).toEqual({
      checked: false,
      ok: true,
    });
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
