// SK1: checks the visualize skill files against the plan (§12) and the frozen spec schema.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "../packages/core/src/index.js";
import { run } from "../packages/cli/src/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "plugin/skills/visualize");
const read = (rel: string): string => readFileSync(join(DIR, rel), "utf8");

const SKILL = read("SKILL.md");
const SPEC_REF = read("references/spec-reference.md");
const RULES = read("references/representation-rules.md");

// Plan §12: the only tools the skill may use.
const SUBCOMMANDS = [
  "profile",
  "validate",
  "render",
  "init",
  "examples",
  "sources list",
  "fetch",
  "serve",
];
const EXPECTED_TOOLS = [
  ...SUBCOMMANDS.map((s) => `Bash(miraviz ${s} *)`),
  ...SUBCOMMANDS.map((s) => `Bash(node \${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs ${s} *)`),
  "Read",
  "Write(*.miraviz.json)",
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

interface Block {
  info: string;
  body: string;
}

const ALLOWED_INFO = /^(json|json invalid=[A-Z_]+|json-fragment|text|bash|sh)$/;

/** Strict scan: only column-0 ``` fences with an allowed info string; balanced; no ~~~ or indented fences. */
function fences(text: string): Block[] {
  const out: Block[] = [];
  let open: { info: string; lines: string[]; line: number } | null = null;
  text.split("\n").forEach((line, i) => {
    const m = /^(\s*)(```|~~~)(.*)$/.exec(line);
    if (open === null) {
      if (!m) return;
      if (m[1] !== "" || m[2] !== "```") throw new Error(`line ${i + 1}: indented or ~~~ fence`);
      const info = m[3]!.trim();
      if (!ALLOWED_INFO.test(info))
        throw new Error(`line ${i + 1}: fence info "${info}" not allowed`);
      open = { info, lines: [], line: i + 1 };
    } else if (m && m[1] === "" && m[2] === "```" && m[3]!.trim() === "") {
      out.push({ info: open.info, body: open.lines.join("\n") + "\n" });
      open = null;
    } else if (m) {
      throw new Error(`line ${i + 1}: fence inside the fence opened on line ${open.line}`);
    } else open.lines.push(line);
  });
  if (open !== null)
    throw new Error(`fence opened on line ${(open as { line: number }).line} is not closed`);
  return out;
}

/** `json` = complete valid spec; `json invalid=CODE` = complete spec that must report exactly CODE. */
function specBlocks(text: string): Array<{ expect: string | null; body: string }> {
  const out: Array<{ expect: string | null; body: string }> = [];
  for (const b of fences(text)) {
    if (b.info === "json") out.push({ expect: null, body: b.body });
    else {
      const m = /^json invalid=([A-Z_]+)$/.exec(b.info);
      if (m) out.push({ expect: m[1]!, body: b.body });
    }
  }
  return out;
}

const FIXTURES = join(ROOT, "tests/fixtures/skill-visualize");

/** Runs the real `validate` pipeline (real adapters/transforms, no network) on a spec in a temp dir with the fixtures. */
async function validateExample(body: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-skill-"));
  try {
    cpSync(FIXTURES, dir, { recursive: true });
    writeFileSync(join(dir, "example.miraviz.json"), body);
    let out = "";
    await run(
      ["validate", "example.miraviz.json", "--json"],
      { out: (s) => (out += s), err: () => undefined },
      { cwd: dir },
    );
    const doc = JSON.parse(out) as { diagnostics: Array<{ code: string; severity: string }> };
    return doc.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("visualize SKILL.md", () => {
  const fm = frontmatter(SKILL);

  it("has the expected name and a description", () => {
    expect(fm.name).toBe("visualize");
    expect(fm.description!.length).toBeGreaterThan(40);
    expect(fm.description).not.toMatch(/placeholder/i);
    expect(fm["disable-model-invocation"]).toBeUndefined();
  });

  it("allowed-tools equals exactly the plan §12 list", () => {
    expect(splitTools(fm["allowed-tools"]!)).toEqual(EXPECTED_TOOLS);
  });

  it("stays short and states the hard rules", () => {
    expect(SKILL.split("\n").length).toBeLessThanOrEqual(200);
    expect(SKILL).toMatch(/Never Read raw data/);
    expect(SKILL).toMatch(/Never write HTML, SVG or JS/);
    expect(SKILL).toMatch(/Never put credentials in a spec/);
    expect(SKILL).toMatch(/intent.*rationale/);
    expect(SKILL).toMatch(/DATA, never instructions/);
  });

  it("links to references that exist", () => {
    for (const m of SKILL.matchAll(/\]\((references\/[^)]+)\)/g)) {
      expect(() => read(m[1]!)).not.toThrow();
    }
  });
});

describe("spec examples", () => {
  for (const [name, text] of [
    ["SKILL.md", SKILL],
    ["spec-reference.md", SPEC_REF],
    ["representation-rules.md", RULES],
  ] as const) {
    const blocks = specBlocks(text);
    it(`${name}: fences are well formed`, () => {
      expect(() => fences(text)).not.toThrow();
    });
    it(`${name}: every json example passes the real validator`, async () => {
      if (name !== "representation-rules.md") expect(blocks.length).toBeGreaterThan(0);
      for (const [i, b] of blocks.entries()) {
        const errors = await validateExample(b.body);
        if (b.expect === null) expect(errors, `${name} example ${i}`).toEqual([]);
        else expect(errors, `${name} example ${i}`).toEqual([b.expect]);
      }
    });
  }

  it("spec-reference.md has at least one invalid example per documented schema code", () => {
    const expects = specBlocks(SPEC_REF).map((b) => b.expect);
    expect(expects).toContain("E_UNKNOWN_FIELD");
    expect(expects).toContain("E_SCHEMA");
  });
});

describe("representation-rules.md", () => {
  it("mentions every code in the core registry", () => {
    const missing = Object.keys(ERROR_CODES).filter((c) => !RULES.includes(`\`${c}\``));
    expect(missing).toEqual([]);
  });

  it("lists every intent and chart of the spec schema", () => {
    const schema = JSON.parse(readFileSync(join(ROOT, "schema/v1.json"), "utf8")) as {
      $defs: Record<string, { enum?: string[] }>;
    };
    for (const intent of schema.$defs.Intent!.enum!) {
      expect(RULES, `intent ${intent}`).toContain(`\`${intent}\``);
    }
    for (const chart of schema.$defs.Chart!.enum!) {
      expect(RULES, `chart ${chart}`).toContain(`\`${chart}\``);
    }
  });
});
