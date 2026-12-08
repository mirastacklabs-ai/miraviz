// C5 (D-157, D-160): the wiki page set is built locally from docs/site (dry run only; this test never pushes).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/wiki-sync.sh");
const out = mkdtempSync(join(tmpdir(), "miraviz-wiki-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const sh = (...args: string[]) => spawnSync("sh", [SCRIPT, ...args], { encoding: "utf8" });

describe("wiki-sync", () => {
  it("--check builds and verifies the page set without writing anywhere", () => {
    const r = sh("--check");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("wiki-sync check OK: 11 files");
  });

  it("--build writes Home, a sidebar and one page per docs/site page", () => {
    const r = sh("--build", out);
    expect(r.status).toBe(0);
    expect(readdirSync(out).sort()).toEqual(
      [
        ".wiki-sync",
        "CLI.md",
        "Error-codes.md",
        "Home.md",
        "Install.md",
        "Quickstart-file.md",
        "Quickstart-live.md",
        "Security-model.md",
        "Sources.md",
        "Spec.md",
        "Troubleshooting.md",
        "_Sidebar.md",
      ].sort(),
    );
    const sidebar = readFileSync(join(out, "_Sidebar.md"), "utf8");
    expect(sidebar).toContain("[Install](Install)");
    expect(sidebar).toContain("[Error codes](Error-codes)");
  });

  it("rewrites site links to wiki names and repo links to absolute URLs", () => {
    const home = readFileSync(join(out, "Home.md"), "utf8");
    expect(home).toContain("[Install](Install)");
    expect(home).toContain("[Quickstart: file](Quickstart-file)");
    expect(home).toContain("(https://github.com/mirastacklabs-ai/miraviz/blob/main/docs/plan.md)");
    expect(home).toContain(
      "(https://github.com/mirastacklabs-ai/miraviz/blob/main/plugin/skills/visualize/references/spec-reference.md)",
    );
    for (const f of readdirSync(out)) {
      const body = readFileSync(join(out, f), "utf8");
      expect(body, f).not.toMatch(/\]\((?!https?:)[^)#]*\.md[)#]/);
      expect(body, f).not.toMatch(/\]\(\.\.\//);
    }
  });

  it("is deterministic and rejects unknown arguments", () => {
    const again = mkdtempSync(join(tmpdir(), "miraviz-wiki-"));
    try {
      expect(sh("--build", again).status).toBe(0);
      for (const f of readdirSync(out)) {
        expect(readFileSync(join(again, f), "utf8")).toBe(readFileSync(join(out, f), "utf8"));
      }
    } finally {
      rmSync(again, { recursive: true, force: true });
    }
    expect(sh("--push").status).toBe(2);
    expect(sh().status).toBe(2);
  });

  it("refuses an output directory inside the repo, or a non-empty one it did not create (Q12)", () => {
    for (const inside of [join(ROOT, "wiki-out"), join(ROOT, "docs", "x", "y"), ROOT]) {
      const r = sh("--build", inside);
      expect(r.status, inside).toBe(2);
      expect(r.stderr).toContain("inside the repository");
    }
    expect(readdirSync(ROOT)).not.toContain("wiki-out");
    const foreign = mkdtempSync(join(tmpdir(), "miraviz-wiki-"));
    try {
      writeFileSync(join(foreign, "keep.md"), "mine\n");
      const r = sh("--build", foreign);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("not empty");
      expect(readdirSync(foreign)).toEqual(["keep.md"]);
      // An empty existing directory, a new nested one, and a rebuild into the script's own output are fine.
      rmSync(join(foreign, "keep.md"));
      expect(sh("--build", foreign).status).toBe(0);
      expect(sh("--build", foreign).status).toBe(0);
      expect(sh("--build", join(foreign, "a", "b")).status).toBe(0);
    } finally {
      rmSync(foreign, { recursive: true, force: true });
    }
  });
});
