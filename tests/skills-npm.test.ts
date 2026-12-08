// D3 (D-168): end to end through npm itself. `npm pack` the package, `npm install -g` the tarball into a temp prefix with
// a temp HOME, and check that the postinstall put the skills into Claude Code's personal skills dir. Offline (the package
// has no dependencies); never touches the real ~/.claude.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
let tmp: string;
let tgz: string;

/** A clean environment: no CI, no npm_config_* inherited from the test runner. */
function npmEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    npm_config_cache: join(tmp, "npm-cache"),
    npm_config_update_notifier: "false",
    ...extra,
  };
}

function npmInstall(
  home: string,
  prefix: string,
  extra: string[] = [],
  env: Record<string, string> = {},
) {
  return spawnSync(
    "npm",
    [
      "install",
      "-g",
      "--prefix",
      prefix,
      "--offline",
      "--no-audit",
      "--no-fund",
      "--foreground-scripts",
      ...extra,
      tgz,
    ],
    { encoding: "utf8", env: npmEnv(home, env), timeout: 120_000 },
  );
}

function miraviz(prefix: string, home: string, args: string[]) {
  return spawnSync(join(prefix, "bin/miraviz"), args, { encoding: "utf8", env: npmEnv(home) });
}

function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out.sort();
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "mv-npm-"));
  const r = spawnSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", tmp], {
    cwd: ROOT,
    encoding: "utf8",
    env: npmEnv(join(tmp, "packer")),
  });
  expect(r.status, r.stderr).toBe(0);
  tgz = join(tmp, JSON.parse(r.stdout)[0].filename);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("npm install -g installs the skills (D-168)", () => {
  it("postinstall copies both skills with their references; status reports them; re-install is idempotent", () => {
    const home = join(tmp, "h1");
    const prefix = join(tmp, "p1");
    mkdirSync(home);
    const r = npmInstall(home, prefix);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      "miraviz: Claude Code skills installed: /miraviz-visualize, /miraviz-export",
    );
    const vis = join(home, ".claude/skills/miraviz-visualize");
    expect(readFileSync(join(vis, "SKILL.md"), "utf8")).toMatch(/^---\nname: miraviz-visualize\n/);
    expect(walk(vis)).toEqual(
      [".miraviz-managed.json", ...walk(join(ROOT, "plugin/skills/visualize"))].sort(),
    );
    expect(existsSync(join(home, ".claude/skills/miraviz-export/SKILL.md"))).toBe(true);
    const st = miraviz(prefix, home, ["skills", "status", "--json"]);
    expect(st.status, st.stderr).toBe(0);
    expect(
      JSON.parse(st.stdout).skills.map((s: { state: string; version: string }) => [
        s.state,
        s.version,
      ]),
    ).toEqual([
      ["installed", pkg.version],
      ["installed", pkg.version],
    ]);
    const before = walk(join(home, ".claude"));
    const again = npmInstall(home, prefix);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain("Claude Code skills installed");
    expect(walk(join(home, ".claude"))).toEqual(before);
  }, 180_000);

  it("--ignore-scripts installs nothing; `miraviz skills install` then gives the same result; uninstall removes it", () => {
    const home = join(tmp, "h2");
    const prefix = join(tmp, "p2");
    mkdirSync(home);
    const r = npmInstall(home, prefix, ["--ignore-scripts"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    const inst = miraviz(prefix, home, ["skills", "install"]);
    expect(inst.status, inst.stderr).toBe(0);
    expect(walk(join(home, ".claude/skills"))).toEqual(walk(join(tmp, "h1/.claude/skills")));
    const un = miraviz(prefix, home, ["skills", "uninstall", "--json"]);
    expect(un.status, un.stderr).toBe(0);
    expect(readdirSync(join(home, ".claude/skills"))).toEqual([]);
  }, 180_000);

  it("CI=true and MIRAVIZ_SKIP_SKILLS=1 skip; a broken target still exits 0", () => {
    const skips: Record<string, string>[] = [{ CI: "true" }, { MIRAVIZ_SKIP_SKILLS: "1" }];
    for (const [i, env] of skips.entries()) {
      const home = join(tmp, `h3-${i}`);
      mkdirSync(home);
      const r = npmInstall(home, join(tmp, `p3-${i}`), [], env);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(home, ".claude"))).toBe(false);
    }
    const home = join(tmp, "h4");
    mkdirSync(join(home, ".claude/skills/miraviz-visualize"), { recursive: true });
    const r = npmInstall(home, join(tmp, "p4"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      /^miraviz: warning: Claude Code skills partly installed: .*already exists.*; move it away, then run `miraviz skills install`\.$/m,
    );
  }, 180_000);
});
