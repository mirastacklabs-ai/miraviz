// D3 (D-168, contracts §9): `miraviz skills install | uninstall | status`. Temp homes only; never the real ~/.claude.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VERSION, run } from "../src/index.js";

const SRC = join(__dirname, "../../../plugin/skills");
let tmp: string;
let home: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "miraviz-d3-"));
  home = join(tmp, "home");
  mkdirSync(home);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function exec(argv: string[], hostEnv: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    { cwd: tmp, home, hostEnv, skillsSrc: SRC, uid: null },
  );
  return { code, out, err };
}
const dir = () => join(home, ".claude", "skills");

describe("miraviz skills", () => {
  it("status --json before and after install", async () => {
    let r = await exec(["skills", "status", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      dir: dir(),
      plugin: false,
      skills: [
        { name: "miraviz-visualize", path: join(dir(), "miraviz-visualize"), state: "missing" },
        { name: "miraviz-export", path: join(dir(), "miraviz-export"), state: "missing" },
      ],
    });
    r = await exec(["skills", "install", "--json"]);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(true);
    expect(doc.skills.map((s: { state: string }) => s.state)).toEqual(["installed", "installed"]);
    expect(existsSync(join(dir(), "miraviz-visualize/references/spec-reference.md"))).toBe(true);
    r = await exec(["skills", "status", "--json"]);
    expect(JSON.parse(r.out).skills).toEqual([
      {
        name: "miraviz-visualize",
        path: join(dir(), "miraviz-visualize"),
        state: "installed",
        version: VERSION,
      },
      {
        name: "miraviz-export",
        path: join(dir(), "miraviz-export"),
        state: "installed",
        version: VERSION,
      },
    ]);
  });

  it("human output names each skill, its state and the slash command", async () => {
    let r = await exec(["skills", "install"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("installed /miraviz-visualize");
    expect(r.out).toContain("installed /miraviz-export");
    r = await exec(["skills", "install"]);
    expect(r.out).toContain("updated /miraviz-visualize");
    r = await exec(["skills", "status"]);
    expect(r.out).toMatch(/miraviz-visualize\s+installed/);
  });

  it("install refuses an unmanaged directory: E_FILE_EXISTS, exit 2", async () => {
    mkdirSync(join(dir(), "miraviz-export"), { recursive: true });
    const r = await exec(["skills", "install", "--json"]);
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics.map((d: { code: string }) => d.code)).toEqual(["E_FILE_EXISTS"]);
    // The other skill was still installed.
    expect(existsSync(join(dir(), "miraviz-visualize/SKILL.md"))).toBe(true);
  });

  it("install refuses a symlinked skills dir: E_PATH", async () => {
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(tmp, "elsewhere"));
    symlinkSync(join(tmp, "elsewhere"), dir());
    const r = await exec(["skills", "install"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^error E_PATH .*symlink/m);
  });

  it("a relative CLAUDE_CONFIG_DIR is E_PATH (exit 2) for every subcommand, not E_INTERNAL", async () => {
    for (const sub of ["status", "install", "uninstall"]) {
      const r = await exec(["skills", sub, "--json"], { CLAUDE_CONFIG_DIR: "rel/cc" });
      expect(r.code, sub).toBe(2);
      const d = JSON.parse(r.out).diagnostics[0];
      expect(d.code, sub).toBe("E_PATH");
      expect(d.message).toMatch(/not an absolute path/);
    }
  });

  it("honours CLAUDE_CONFIG_DIR", async () => {
    const cc = join(tmp, "cc");
    const r = await exec(["skills", "install", "--json"], { CLAUDE_CONFIG_DIR: cc });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).dir).toBe(join(cc, "skills"));
    expect(readFileSync(join(cc, "skills/miraviz-export/SKILL.md"), "utf8")).toMatch(
      /^---\nname: miraviz-export\n/,
    );
  });

  it("install notes the plugin when it is installed (two copies)", async () => {
    mkdirSync(join(home, ".claude/plugins"), { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(home, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { "miraviz@miraviz": [{ scope: "user" }] } }),
    );
    const r = await exec(["skills", "install"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/plugin is also installed/);
    expect(JSON.parse((await exec(["skills", "status", "--json"])).out).plugin).toBe(true);
  });

  it("uninstall removes only managed copies", async () => {
    await exec(["skills", "install"]);
    rmSync(join(dir(), "miraviz-export/.miraviz-managed.json"));
    const r = await exec(["skills", "uninstall", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).skills.map((s: { state: string }) => s.state)).toEqual([
      "removed",
      "unmanaged",
    ]);
    expect(existsSync(join(dir(), "miraviz-visualize"))).toBe(false);
    expect(existsSync(join(dir(), "miraviz-export/SKILL.md"))).toBe(true);
  });

  it("usage errors: E_USAGE, exit 2; --help prints the usage", async () => {
    for (const argv of [
      ["skills"],
      ["skills", "bogus"],
      ["skills", "status", "extra"],
      ["skills", "install", "--force"],
    ]) {
      const r = await exec([...argv, "--json"]);
      expect(r.code, argv.join(" ")).toBe(2);
      expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_USAGE");
    }
    const h = await exec(["skills", "--help"]);
    expect(h.code).toBe(0);
    expect(h.out).toBe("Usage: miraviz skills install | uninstall | status [--json]\n");
    const hj = await exec(["skills", "--help", "--json"]);
    expect(JSON.parse(hj.out)).toEqual({
      ok: true,
      usage: ["miraviz skills install | uninstall | status [--json]"],
    });
  });
});
