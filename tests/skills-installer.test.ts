// D3 (D-168, D-176..D-179): the skills installer behind the npm postinstall and `miraviz skills`. Temp dirs only; never
// the real ~/.claude.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  chownSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MARKER,
  claudeConfigDir,
  installSkills,
  isCI,
  isGlobalInstall,
  isTopLevelPackage,
  oneLine,
  pluginInstalled,
  runPostinstall,
  skillsStatus,
  transformSkill,
  uninstallSkills,
} from "../packages/cli/scripts/skills.mjs";
import { frontmatter, splitTools } from "./helpers/skill.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "plugin/skills");
const V = "1.2.3";

let tmp: string;
let home: string;
const env = (extra: Record<string, string> = {}) => ({ ...extra });
const skillsDir = () => join(home, ".claude", "skills");
const vis = () => join(skillsDir(), "miraviz-visualize");
const exp = () => join(skillsDir(), "miraviz-export");
const install = (extra: Partial<Parameters<typeof installSkills>[0]> = {}) =>
  installSkills({ src: SRC, env: env(), home, version: V, uid: null, ...extra });

/** Every file under a dir, relative, sorted. */
function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out.sort();
}

/** A fake package root like the npm tarball: package.json + plugin/skills (no pnpm-workspace.yaml). */
function fakePkg(): string {
  const pkg = join(tmp, "pkg");
  mkdirSync(join(pkg, "plugin"), { recursive: true });
  spawnSync("cp", ["-R", SRC, join(pkg, "plugin/skills")]);
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@mirastacklabs/miraviz", version: V }),
  );
  return pkg;
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "mv-skills-"));
  home = join(tmp, "home");
  mkdirSync(home);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("claudeConfigDir (D-176)", () => {
  it("is <home>/.claude by default and $CLAUDE_CONFIG_DIR when set", () => {
    expect(claudeConfigDir({}, "/h")).toBe("/h/.claude");
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "" }, "/h")).toBe("/h/.claude");
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/x/cc" }, "/h")).toBe("/x/cc");
  });
  it("refuses a relative CLAUDE_CONFIG_DIR or a missing home", () => {
    expect(() => claudeConfigDir({ CLAUDE_CONFIG_DIR: "rel/cc" }, "/h")).toThrow(/absolute/);
    expect(() => claudeConfigDir({}, "")).toThrow(/home/);
    expect(() => claudeConfigDir({}, undefined)).toThrow(/home/);
  });
});

describe("transformSkill", () => {
  it("prefixes the frontmatter name and the sibling-skill links, nothing else", () => {
    const src = readFileSync(join(SRC, "export/SKILL.md"), "utf8");
    const out = transformSkill("export", src);
    expect(frontmatter(out).name).toBe("miraviz-export");
    expect(out).toContain("](../miraviz-visualize/references/representation-rules.md)");
    expect(out).not.toContain("](../visualize/");
    expect(frontmatter(out)["allowed-tools"]).toBe(frontmatter(src)["allowed-tools"]);
    // Only the name line and the link changed.
    const changed = src.split("\n").filter((l, i) => l !== out.split("\n")[i]);
    expect(changed.length).toBe(2);
  });
  it("visualize: name only (its links are its own references)", () => {
    const src = readFileSync(join(SRC, "visualize/SKILL.md"), "utf8");
    const out = transformSkill("visualize", src);
    expect(frontmatter(out).name).toBe("miraviz-visualize");
    expect(out.replace("name: miraviz-visualize", "name: visualize")).toBe(src);
  });
  it("the allowed Read scope covers the personal copies (D-179)", () => {
    for (const s of ["visualize", "export"]) {
      const tools = splitTools(
        frontmatter(readFileSync(join(SRC, `${s}/SKILL.md`), "utf8"))["allowed-tools"]!,
      );
      expect(tools).toContain("Read(~/.claude/skills/miraviz-*/**)");
    }
  });
});

describe("installSkills", () => {
  it("fresh install: both skills with their references and a marker; parents created", () => {
    const r = install();
    expect(r.problems).toEqual([]);
    expect(r.skills.map((s) => [s.name, s.state])).toEqual([
      ["miraviz-visualize", "installed"],
      ["miraviz-export", "installed"],
    ]);
    expect(frontmatter(readFileSync(join(vis(), "SKILL.md"), "utf8")).name).toBe(
      "miraviz-visualize",
    );
    expect(frontmatter(readFileSync(join(exp(), "SKILL.md"), "utf8")).name).toBe("miraviz-export");
    expect(walk(vis())).toEqual([MARKER, ...walk(join(SRC, "visualize"))].sort());
    expect(readFileSync(join(vis(), "references/spec-reference.md"), "utf8")).toBe(
      readFileSync(join(SRC, "visualize/references/spec-reference.md"), "utf8"),
    );
    expect(JSON.parse(readFileSync(join(vis(), MARKER), "utf8"))).toEqual({
      managedBy: "@mirastacklabs/miraviz",
      skill: "visualize",
      version: V,
    });
    // Not the 0700 of the temp dir it was built in.
    expect(statSync(vis()).mode & 0o777).toBe(0o755);
    // No temp dirs left behind.
    expect(readdirSync(skillsDir()).sort()).toEqual(["miraviz-export", "miraviz-visualize"]);
  });

  it("upgrade: replaces a managed copy (old files gone), idempotent", () => {
    install({ version: "0.0.1" });
    writeFileSync(join(vis(), "stale.md"), "old");
    const r = install();
    expect(r.problems).toEqual([]);
    expect(r.skills.map((s) => s.state)).toEqual(["updated", "updated"]);
    expect(existsSync(join(vis(), "stale.md"))).toBe(false);
    expect(JSON.parse(readFileSync(join(vis(), MARKER), "utf8")).version).toBe(V);
    const again = install();
    expect(again.problems).toEqual([]);
    expect(walk(vis())).toEqual([MARKER, ...walk(join(SRC, "visualize"))].sort());
    expect(readdirSync(skillsDir()).sort()).toEqual(["miraviz-export", "miraviz-visualize"]);
  });

  it("refuses an existing directory without the marker, and leaves it untouched", () => {
    mkdirSync(vis(), { recursive: true });
    writeFileSync(join(vis(), "SKILL.md"), "mine");
    const r = install();
    expect(r.problems.map((p) => p.code)).toEqual(["E_FILE_EXISTS"]);
    expect(readFileSync(join(vis(), "SKILL.md"), "utf8")).toBe("mine");
    expect(r.skills.map((s) => s.name)).toEqual(["miraviz-export"]);
  });

  it("refuses a marker that is not ours, and a plain file at the target", () => {
    mkdirSync(vis(), { recursive: true });
    writeFileSync(join(vis(), MARKER), JSON.stringify({ managedBy: "someone-else" }));
    writeFileSync(exp(), "file");
    const r = install();
    expect(r.problems.map((p) => p.code)).toEqual(["E_FILE_EXISTS", "E_FILE_EXISTS"]);
    expect(readFileSync(exp(), "utf8")).toBe("file");
  });

  it("refuses a symlinked target and never writes through it", () => {
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(skillsDir(), { recursive: true });
    symlinkSync(elsewhere, vis());
    const r = install();
    expect(r.problems.map((p) => p.code)).toEqual(["E_PATH"]);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("refuses a symlinked skills dir or config dir (parents)", () => {
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(home, ".claude"));
    symlinkSync(elsewhere, skillsDir());
    let r = install();
    expect(r.problems.map((p) => p.code)).toEqual(["E_PATH"]);
    expect(r.skills).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);

    rmSync(join(home, ".claude"), { recursive: true });
    symlinkSync(elsewhere, join(home, ".claude"));
    r = install();
    expect(r.problems.map((p) => p.code)).toEqual(["E_PATH"]);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("a marker that is a symlink does not count as managed", () => {
    mkdirSync(vis(), { recursive: true });
    const fake = join(tmp, "m.json");
    writeFileSync(fake, JSON.stringify({ managedBy: "@mirastacklabs/miraviz" }));
    symlinkSync(fake, join(vis(), MARKER));
    expect(install().problems.map((p) => p.code)).toEqual(["E_FILE_EXISTS"]);
  });

  it("honours CLAUDE_CONFIG_DIR", () => {
    const cc = join(tmp, "cc");
    const r = install({ env: { CLAUDE_CONFIG_DIR: cc } });
    expect(r.problems).toEqual([]);
    expect(r.dir).toBe(join(cc, "skills"));
    expect(existsSync(join(cc, "skills/miraviz-visualize/SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("as root, refuses when the home, config dir or skills dir belongs to another user (install and uninstall)", () => {
    // In the dev container the tests run as root: give the home to uid 1000. Elsewhere it already is the test user's.
    if (process.getuid?.() === 0) chownSync(home, 1000, 1000);
    expect(install({ uid: 0 }).problems.map((p) => p.code)).toEqual(["E_PATH"]);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    // An existing (root-owned when run as root) .claude under that home is still refused: the home's owner could
    // swap it for a symlink between the checks and the writes.
    mkdirSync(vis(), { recursive: true });
    writeFileSync(join(vis(), MARKER), JSON.stringify({ managedBy: "@mirastacklabs/miraviz" }));
    expect(install({ uid: 0 }).problems.map((p) => p.code)).toEqual(["E_PATH"]);
    expect(uninstallSkills({ env: {}, home, uid: 0 }).problems.map((p) => p.code)).toEqual([
      "E_PATH",
    ]);
    expect(existsSync(join(vis(), MARKER))).toBe(true);
  });

  it("reports a read-only skills dir as a problem, never throws", () => {
    mkdirSync(skillsDir(), { recursive: true });
    spawnSync("chmod", ["555", skillsDir()]);
    const r = install();
    spawnSync("chmod", ["755", skillsDir()]);
    // Root ignores mode bits; then the install simply succeeds.
    if (r.problems.length > 0) expect(r.problems.every((p) => p.code === "E_PATH")).toBe(true);
  });

  it("skipIfPlugin: does nothing when the plugin is installed with user scope (D-178)", () => {
    const plugins = join(home, ".claude/plugins");
    mkdirSync(plugins, { recursive: true });
    const write = (scope: string) =>
      writeFileSync(
        join(plugins, "installed_plugins.json"),
        JSON.stringify({
          version: 2,
          plugins: { "miraviz@miraviz": [{ scope, version: "0.1.0" }] },
        }),
      );
    write("project");
    expect(pluginInstalled(join(home, ".claude"))).toBe(false);
    write("user");
    expect(pluginInstalled(join(home, ".claude"))).toBe(true);
    const r = install({ skipIfPlugin: true });
    expect(r.skipped).toBe(true);
    expect(existsSync(skillsDir())).toBe(false);
    // An explicit install still installs.
    expect(install().skills.map((s) => s.state)).toEqual(["installed", "installed"]);
  });

  it("pluginInstalled is false for a missing, malformed or foreign file", () => {
    const cc = join(home, ".claude");
    expect(pluginInstalled(cc)).toBe(false);
    mkdirSync(join(cc, "plugins"), { recursive: true });
    writeFileSync(join(cc, "plugins/installed_plugins.json"), "{nope");
    expect(pluginInstalled(cc)).toBe(false);
    writeFileSync(
      join(cc, "plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { "other@miraviz": [{ scope: "user" }] } }),
    );
    expect(pluginInstalled(cc)).toBe(false);
  });
});

describe("skillsStatus", () => {
  it("missing, installed, outdated, unmanaged, symlink", () => {
    const st = () => skillsStatus({ env: {}, home, version: V }).skills.map((s) => s.state);
    expect(st()).toEqual(["missing", "missing"]);
    install({ version: "0.0.1" });
    expect(st()).toEqual(["outdated", "outdated"]);
    install();
    expect(st()).toEqual(["installed", "installed"]);
    expect(skillsStatus({ env: {}, home, version: V }).skills[0]).toEqual({
      name: "miraviz-visualize",
      path: vis(),
      state: "installed",
      version: V,
    });
    rmSync(join(exp(), MARKER));
    expect(st()).toEqual(["installed", "unmanaged"]);
    rmSync(exp(), { recursive: true });
    symlinkSync(tmp, exp());
    expect(st()).toEqual(["installed", "symlink"]);
  });
});

describe("uninstallSkills", () => {
  it("removes only managed copies", () => {
    install();
    rmSync(join(exp(), MARKER));
    mkdirSync(join(skillsDir(), "other-skill"));
    const r = uninstallSkills({ env: {}, home });
    expect(r.problems).toEqual([]);
    expect(r.skills.map((s) => [s.name, s.state])).toEqual([
      ["miraviz-visualize", "removed"],
      ["miraviz-export", "unmanaged"],
    ]);
    expect(existsSync(vis())).toBe(false);
    expect(existsSync(join(exp(), "SKILL.md"))).toBe(true);
    expect(readdirSync(skillsDir()).sort()).toEqual(["miraviz-export", "other-skill"]);
  });
  it("leaves symlinks alone and is a no-op when nothing is installed", () => {
    expect(uninstallSkills({ env: {}, home }).skills.map((s) => s.state)).toEqual([
      "missing",
      "missing",
    ]);
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, MARKER), JSON.stringify({ managedBy: "@mirastacklabs/miraviz" }));
    mkdirSync(skillsDir(), { recursive: true });
    symlinkSync(elsewhere, vis());
    const r = uninstallSkills({ env: {}, home });
    expect(r.skills.map((s) => s.state)).toEqual(["symlink", "missing"]);
    expect(existsSync(join(elsewhere, MARKER))).toBe(true);
  });
  it("does not walk through a symlinked skills dir", () => {
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(join(elsewhere, "miraviz-visualize"), { recursive: true });
    writeFileSync(
      join(elsewhere, "miraviz-visualize", MARKER),
      JSON.stringify({ managedBy: "@mirastacklabs/miraviz" }),
    );
    mkdirSync(join(home, ".claude"));
    symlinkSync(elsewhere, skillsDir());
    const r = uninstallSkills({ env: {}, home });
    expect(r.skills.map((s) => s.state)).toEqual(["symlink", "symlink"]);
    expect(existsSync(join(elsewhere, "miraviz-visualize", MARKER))).toBe(true);
  });
});

describe("runPostinstall (D-177)", () => {
  const run = (e: Record<string, string>, pkgRoot = fakePkg()) => {
    const lines: string[] = [];
    const code = runPostinstall({ env: e, home, pkgRoot, uid: null, log: (l) => lines.push(l) });
    return { code, lines };
  };
  const G = { npm_config_global: "true" };

  it("global install: installs and prints one line", () => {
    const r = run(G);
    expect(r.code).toBe(0);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /^miraviz: Claude Code skills installed: \/miraviz-visualize, \/miraviz-export \(/,
    );
    expect(existsSync(join(vis(), "references/representation-rules.md"))).toBe(true);
  });

  it("npm_config_location=global counts as global", () => {
    expect(isGlobalInstall({ npm_config_location: "global" })).toBe(true);
    expect(isGlobalInstall({ npm_config_global: "false" })).toBe(false);
    expect(isGlobalInstall({})).toBe(false);
  });

  it("local (non-global) install: no-op with a hint", () => {
    const r = run({});
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([
      "miraviz: not a global install, Claude Code skills not installed (run `npx @mirastacklabs/miraviz skills install` to add them).",
    ]);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("MIRAVIZ_SKIP_SKILLS=1: skips", () => {
    const r = run({ ...G, MIRAVIZ_SKIP_SKILLS: "1" });
    expect(r.lines[0]).toMatch(/MIRAVIZ_SKIP_SKILLS=1/);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("CI: skips (D-177); CI=false does not", () => {
    expect(isCI({ CI: "true" })).toBe(true);
    expect(isCI({ CI: "1" })).toBe(true);
    expect(isCI({ CI: "false" })).toBe(false);
    expect(isCI({ CI: "" })).toBe(false);
    const r = run({ ...G, CI: "true" });
    expect(r.lines[0]).toMatch(/CI detected/);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(run({ ...G, CI: "false" }).lines[0]).toMatch(/skills installed/);
  });

  it("the development checkout (pnpm-workspace.yaml) is silent", () => {
    const pkg = fakePkg();
    writeFileSync(join(pkg, "pnpm-workspace.yaml"), "packages: []\n");
    expect(run(G, pkg)).toEqual({ code: 0, lines: [] });
  });

  it("plugin installed: skips with a note", () => {
    mkdirSync(join(home, ".claude/plugins"), { recursive: true });
    writeFileSync(
      join(home, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { "miraviz@miraviz": [{ scope: "user" }] } }),
    );
    const r = run(G);
    expect(r.lines[0]).toMatch(/plugin is installed/);
    expect(existsSync(skillsDir())).toBe(false);
  });

  it("never fails: problems become one warning line with the fix, exit 0", () => {
    mkdirSync(vis(), { recursive: true });
    let r = run(G);
    expect(r.code).toBe(0);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /^miraviz: warning: .*already exists.*then run `miraviz skills install`\.$/,
    );
    r = run({ ...G, CLAUDE_CONFIG_DIR: "relative" });
    expect(r.code).toBe(0);
    expect(r.lines[0]).toMatch(/^miraviz: warning: .*absolute/);
    // A broken package root (no package.json) still exits 0.
    r = run(G, join(tmp, "nowhere"));
    expect(r.code).toBe(0);
    expect(r.lines[0]).toMatch(/^miraviz: warning: /);
  });

  it("the postinstall script exits 0 and prints one warning line when everything fails", () => {
    // A package root like the tarball (no pnpm-workspace.yaml) with the real scripts in it.
    const pkg = fakePkg();
    const scripts = join(pkg, "packages/cli/scripts");
    mkdirSync(scripts, { recursive: true });
    for (const f of ["postinstall.mjs", "skills.mjs"])
      copyFileSync(join(ROOT, "packages/cli/scripts", f), join(scripts, f));
    const runScript = () =>
      spawnSync(process.execPath, [join(scripts, "postinstall.mjs")], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          npm_config_global: "true",
          CLAUDE_CONFIG_DIR: "nope",
        },
      });
    let r = runScript();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /^miraviz: warning: Claude Code skills not installed: .*absolute.*\n$/,
    );
    // The installer module is missing: the import fails, still exit 0 and one line.
    rmSync(join(scripts, "skills.mjs"));
    r = runScript();
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    expect(r.stdout).toMatch(/^miraviz: warning: Claude Code skills not installed: /);
    // From the repo itself (the development checkout) it is silent.
    const dev = spawnSync(process.execPath, [join(ROOT, "packages/cli/scripts/postinstall.mjs")], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: home,
        npm_config_global: "true",
        MIRAVIZ_SKIP_SKILLS: "1",
      },
    });
    expect(dev.status).toBe(0);
    expect(dev.stdout).toBe("");
  });

  it("a dependency of another global package (nested node_modules) only gets the hint", () => {
    expect(isTopLevelPackage("/usr/local/lib/node_modules/@mirastacklabs/miraviz")).toBe(true);
    expect(isTopLevelPackage("/x/lib/node_modules/tool/node_modules/@mirastacklabs/miraviz")).toBe(
      false,
    );
    const nested = join(tmp, "node_modules/tool/node_modules/@mirastacklabs");
    mkdirSync(nested, { recursive: true });
    const pkg = fakePkg();
    const lines: string[] = [];
    spawnSync("mv", [pkg, join(nested, "miraviz")]);
    runPostinstall({
      env: G,
      home,
      pkgRoot: join(nested, "miraviz"),
      uid: null,
      log: (l) => lines.push(l),
    });
    expect(lines[0]).toMatch(/not a global install/);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("partial success says so; output is one line without control characters", () => {
    mkdirSync(exp(), { recursive: true });
    const r = run(G);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^miraviz: warning: Claude Code skills partly installed: /);
    expect(oneLine("a\nb\u001b[31mc\u009b")).toBe("a?b?[31mc?");
    const bad = run({ ...G, CLAUDE_CONFIG_DIR: "rel\n\u001b[2Jx" });
    expect(bad.lines).toHaveLength(1);
    expect([...bad.lines[0]!].every((c) => c.charCodeAt(0) >= 0x20)).toBe(true);
  });
});
