// SK3: checks the export skill file against the plan (§12) and the CLI render contract (§11).
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "plugin/skills/export");
const SKILL = readFileSync(join(DIR, "SKILL.md"), "utf8");

// Plan §12: the only tools the export skill may use (no Write).
const SUBCOMMANDS = ["validate", "render", "fetch", "serve"];
const EXPECTED_TOOLS = [
  ...SUBCOMMANDS.map((s) => `Bash(miraviz ${s} *)`),
  ...SUBCOMMANDS.map((s) => `Bash(node \${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs ${s} *)`),
  "Read(*.miraviz.json)",
];

function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error("no frontmatter");
  const out: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Splits "A(x y) B C(z)" on spaces outside parentheses. */
function splitTools(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === " " && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

describe("export SKILL.md", () => {
  const fm = frontmatter(SKILL);

  it("has the expected name and a usable description", () => {
    expect(fm.name).toBe("export");
    expect(fm.description!.length).toBeGreaterThan(40);
    expect(fm.description).not.toMatch(/placeholder|not yet usable/i);
    expect(fm["disable-model-invocation"]).toBeUndefined();
    expect(SKILL).not.toMatch(/TODO/);
  });

  it("has an argument-hint like visualize", () => {
    expect(fm["argument-hint"]!.length).toBeGreaterThan(0);
  });

  it("allowed-tools equals exactly the plan §12 list (read-only, no Write)", () => {
    expect(splitTools(fm["allowed-tools"]!)).toEqual(EXPECTED_TOOLS);
  });

  it("stays short and states the hard rules", () => {
    expect(SKILL.split("\n").length).toBeLessThanOrEqual(80);
    expect(SKILL).toMatch(/Never Read raw data or snapshot files/);
    expect(SKILL).toMatch(/Never write HTML, SVG or JS/);
    expect(SKILL).toMatch(/Never edit the spec's `data`/);
    expect(SKILL).toMatch(/Validate before render/);
    expect(SKILL).toMatch(/Re-fetch only if the user asks/);
    expect(SKILL).toMatch(/`outputs\[\]\.file`/);
  });

  it("documents the render flags from the CLI contract (§11)", () => {
    for (const flag of ["--svg", "--png", "--html", "--theme light|dark", "--out <dir>", "--json"]) {
      expect(SKILL, flag).toContain(flag);
    }
  });

  it("shows SVG, dark PNG and all-formats examples", () => {
    expect(SKILL).toMatch(/render .*--svg/);
    expect(SKILL).toMatch(/render .*--png --theme dark/);
    expect(SKILL).toMatch(/--html --svg --png --out/);
  });

  it("links to references that exist", () => {
    for (const m of SKILL.matchAll(/\]\((\.\.\/[^)]+)\)/g)) {
      expect(readFileSync(join(DIR, m[1]!), "utf8")).toBeTruthy();
    }
  });
});
