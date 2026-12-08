// SK3: checks the export skill file against the plan (§12), the CLI render usage and the D-03 / D-62 / D-81 decisions.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RENDER_USAGE } from "../packages/cli/src/render-cmd.js";
import { frontmatter, splitTools } from "./helpers/skill.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "plugin/skills/export");
const SKILL = readFileSync(join(DIR, "SKILL.md"), "utf8");

// Plan §12: the only tools the export skill may use (no Write).
const SUBCOMMANDS = ["validate", "render", "fetch", "serve"];
const EXPECTED_TOOLS = [
  ...SUBCOMMANDS.map((s) => `Bash(miraviz ${s} *)`),
  ...SUBCOMMANDS.map((s) => `Bash(node \${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs ${s} *)`),
  "Read(*.miraviz.json)",
  "Read(~/.claude/plugins/cache/*/miraviz/*/skills/**)",
  "Read(~/.claude/skills/miraviz-*/**)",
];

/** Long flags (`--svg`, `--out`, ...) in a text. */
const flagsIn = (text: string): Set<string> => new Set(text.match(/--[a-z]+/g) ?? []);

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

  it("names the CLI invocation order for the plugin and npm routes (D-179)", () => {
    const i = SKILL.indexOf("**Running the CLI**");
    expect(i).toBeGreaterThan(0);
    const para = SKILL.slice(i, SKILL.indexOf("\n\n", i));
    const order = [
      "(1) `miraviz <args>`",
      "(2) ",
      "node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>",
      "(3) ",
    ];
    const at = order.map((s) => para.indexOf(s));
    expect(at).not.toContain(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("states the hard rules", () => {
    expect(SKILL).toMatch(/Never Read raw data or snapshot files/);
    expect(SKILL).toMatch(/Never write HTML, SVG or JS/);
    expect(SKILL).toMatch(/You are not granted Write; never write any file/);
    expect(SKILL).toMatch(/Never edit the spec's `data`/);
    expect(SKILL).toMatch(/Validate before render/);
    expect(SKILL).toMatch(/Re-fetch only if the user asks/);
    expect(SKILL).toMatch(/`outputs\[\]\.file`/);
  });

  it("documents the render flags exactly as the CLI usage declares them", () => {
    const cli = flagsIn(RENDER_USAGE);
    // Only the render lines (argument-hint, workflow, examples); `serve --live` is a different command.
    const doc = flagsIn(
      SKILL.split("\n")
        .filter((l) => /render|argument-hint/i.test(l))
        .join("\n"),
    );
    expect([...doc].sort()).toEqual([...cli].sort());
    expect(RENDER_USAGE).toContain("--out <dir>");
  });

  it("states the D-03 default, the network rule and the output-size errors", () => {
    expect(SKILL).toMatch(/HTML only by default/);
    expect(SKILL).toMatch(/[Rr]ender never touches the network/);
    expect(SKILL).toContain("E_OUTPUT_TOO_LARGE");
    expect(SKILL).toContain("E_PATH");
    expect(SKILL).toContain("16 384 px");
    expect(SKILL).toContain("64 Mpx");
    expect(SKILL).toContain("25 MiB");
  });

  it("documents the fetch step as conditional and the E_NO_SNAPSHOT fetch as approval-gated", () => {
    expect(SKILL).toMatch(/Only if the user asked for fresh data/);
    expect(SKILL).toMatch(/only after their approval/);
    expect(SKILL).toContain("miraviz fetch <spec> --json");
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
