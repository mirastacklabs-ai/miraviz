// C4: checks the docs site (docs/site) against the repo: links and anchors resolve, spec examples validate with the real
// CLI, every `miraviz ...` command uses real commands and flags, and the error-code page matches the registry.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  ERROR_CODES,
  SUMMARY_MAX_BYTES,
  parseSourcesConfig,
} from "../packages/core/src/index.js";
import { ExitCode, run } from "../packages/cli/src/index.js";
import { MAX_DIAGNOSTICS, OUT_CAP } from "../packages/cli/src/sources-cmd.js";
import { validateExample } from "./support/spec-harness.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "docs/site");
const PAGES = readdirSync(SITE)
  .filter((f) => f.endsWith(".md"))
  .sort();
const EXPECTED_PAGES = [
  "README.md",
  "cli.md",
  "errors.md",
  "install.md",
  "quickstart-file.md",
  "quickstart-live.md",
  "security.md",
  "sources.md",
  "spec.md",
  "troubleshooting.md",
];
const text = (f: string): string => readFileSync(join(SITE, f), "utf8");

interface Block {
  info: string;
  body: string;
  line: number;
}

const ALLOWED_INFO = /^(json|json sources|json-fragment|text|bash)$/;

/** Strict scan: column-0 ``` fences with an allowed info string, balanced, never nested. */
function fences(md: string): Block[] {
  const out: Block[] = [];
  let open: { info: string; lines: string[]; line: number } | null = null;
  md.split("\n").forEach((line, i) => {
    const m = /^(\s*)(```|~~~)(.*)$/.exec(line);
    if (open === null) {
      if (!m) return;
      if (m[1] !== "" || m[2] !== "```") throw new Error(`line ${i + 1}: indented or ~~~ fence`);
      const info = m[3]!.trim();
      if (!ALLOWED_INFO.test(info))
        throw new Error(`line ${i + 1}: fence info "${info}" not allowed`);
      open = { info, lines: [], line: i + 1 };
    } else if (m && m[1] === "" && m[2] === "```" && m[3]!.trim() === "") {
      out.push({ info: open.info, body: open.lines.join("\n") + "\n", line: open.line });
      open = null;
    } else if (m) {
      throw new Error(`line ${i + 1}: fence inside the fence opened on line ${open.line}`);
    } else open.lines.push(line);
  });
  if (open !== null) throw new Error("unclosed fence");
  return out;
}

/** Markdown with fenced code removed (links inside code are not links). */
function prose(md: string): string {
  return md.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, "");
}

/** GitHub heading slug: lowercase, drop everything but letters, digits, spaces, `-` and `_`, spaces to `-`. */
function slug(heading: string): string {
  return heading
    .replace(/`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

function anchors(md: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const m of prose(md).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(m[1]!);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

function links(md: string): string[] {
  return [...prose(md).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
}

function checkLinks(file: string, md: string): string[] {
  const problems: string[] = [];
  for (const href of links(md)) {
    if (/^(https?:|mailto:)/.test(href)) continue;
    const [path, frag] = href.split("#") as [string, string | undefined];
    const target = path === "" ? file : resolve(dirname(file), path);
    if (target !== ROOT && !target.startsWith(ROOT + sep)) {
      problems.push(`${href}: leaves the repository`);
      continue;
    }
    if (!existsSync(target)) {
      problems.push(`${href}: file not found`);
      continue;
    }
    if (frag !== undefined && target.endsWith(".md")) {
      if (!anchors(readFileSync(target, "utf8")).has(frag))
        problems.push(`${href}: no such anchor`);
    }
  }
  return problems;
}

describe("docs/site pages", () => {
  it("has the expected pages", () => {
    expect(PAGES).toEqual([...EXPECTED_PAGES].sort());
  });

  it("the index links every page and the root README links the index", () => {
    const index = links(text("README.md")).filter((l) => l.endsWith(".md") && !l.includes("/"));
    for (const p of EXPECTED_PAGES.filter((p) => p !== "README.md")) expect(index).toContain(p);
    expect(links(readFileSync(join(ROOT, "README.md"), "utf8"))).toContain("docs/site/README.md");
  });

  it("reads as released (no pre-release wording)", () => {
    expect(text("install.md")).not.toMatch(
      /after the 0\.1\.0 release|not published yet|Until the release|Not usable yet/i,
    );
    expect(text("install.md")).toContain("npm install -g @mirastacklabs/miraviz");
  });
});

describe("links", () => {
  for (const page of PAGES) {
    it(`${page}: every relative link and anchor resolves`, () => {
      expect(checkLinks(join(SITE, page), text(page))).toEqual([]);
    });
  }
  it("README.md (root): every relative link and anchor resolves", () => {
    const f = join(ROOT, "README.md");
    expect(checkLinks(f, readFileSync(f, "utf8"))).toEqual([]);
  });
  for (const page of PAGES) {
    it(`${page}: only inline links (no reference-style links, no HTML anchors)`, () => {
      const p = prose(text(page)).replace(/`[^`]*`/g, "");
      expect(p).not.toMatch(/^\s{0,3}\[[^\]]+\]:\s/m);
      expect(p).not.toMatch(/\]\[/);
      expect(p).not.toMatch(/<a[\s>]/i);
    });
  }
  it("the checker rejects a target outside the repository", () => {
    const f = join(SITE, "README.md");
    expect(checkLinks(f, "[x](../../../outside.md)")).toEqual([
      "../../../outside.md: leaves the repository",
    ]);
  });
  it("the checker catches a broken link and anchor", () => {
    const f = join(SITE, "README.md");
    expect(
      checkLinks(f, "[a](nope.md) [b](cli.md#no-such-heading) [c](cli.md#exit-codes)"),
    ).toEqual(["nope.md: file not found", "cli.md#no-such-heading: no such anchor"]);
  });
});

const MIN_BLOCKS: Record<string, { json?: number; sources?: number }> = {
  "quickstart-file.md": { json: 1 },
  "quickstart-live.md": { json: 1, sources: 1 },
  "sources.md": { sources: 1 },
  "spec.md": { json: 1 },
};

describe("fenced examples", () => {
  for (const [page, min] of Object.entries(MIN_BLOCKS)) {
    it(`${page}: keeps its checked examples`, () => {
      const b = fences(text(page));
      expect(b.filter((x) => x.info === "json").length).toBeGreaterThanOrEqual(min.json ?? 0);
      expect(b.filter((x) => x.info === "json sources").length).toBeGreaterThanOrEqual(
        min.sources ?? 0,
      );
    });
  }
  it("every *Env value in a sources example is an env-var name", () => {
    let n = 0;
    for (const page of PAGES)
      for (const b of fences(text(page)).filter((x) => x.info === "json sources"))
        for (const m of b.body.matchAll(/"(\w+Env)":\s*"([^"]*)"/g)) {
          n++;
          expect(m[2], `${page} ${m[1]}`).toMatch(/^[A-Z_][A-Z0-9_]*$/);
        }
    expect(n).toBeGreaterThan(0);
  });

  for (const page of PAGES) {
    const md = text(page);
    const blocks = fences(md);
    it(`${page}: fences are well formed`, () => {
      expect(() => fences(md)).not.toThrow();
    });
    for (const b of blocks.filter((x) => x.info === "json")) {
      it(`${page}:${b.line} spec validates with the real CLI`, async () => {
        expect(await validateExample(b.body)).toEqual([]);
      });
    }
    for (const b of blocks.filter((x) => x.info === "json sources")) {
      it(`${page}:${b.line} sources config parses`, () => {
        const r = parseSourcesConfig(b.body, "miraviz.sources.json");
        expect(r.diagnostics).toEqual([]);
        expect(r.config).toBeDefined();
      });
    }
    for (const b of blocks.filter((x) => x.info === "json-fragment")) {
      it(`${page}:${b.line} fragment is valid JSON`, () => {
        expect(() => JSON.parse(b.body)).not.toThrow();
      });
    }
  }
});

async function usageText(): Promise<Map<string, string>> {
  let out = "";
  await run(["--help", "--json"], { out: (s) => (out += s), err: () => undefined });
  const usage = (JSON.parse(out) as { usage: string[] }).usage;
  const map = new Map<string, string>();
  for (const u of usage) map.set(u.split(" ")[1]!, u);
  return map;
}

/** Normalises `$ miraviz ...` and `node <path>/miraviz.mjs ...` to `miraviz ...`; null when it is neither. */
function normalise(raw: string): string | null {
  const t = raw
    .trim()
    .replace(/^\$\s+/, "")
    .replace(/^node\s+\S*miraviz\.mjs(\s|$)/, "miraviz$1");
  return /^miraviz(\s|$)/.test(t) ? t : null;
}

/** Every `miraviz ...` line of a bash/text fence and every inline `miraviz ...` span. */
function commandsIn(md: string): string[] {
  const out: string[] = [];
  for (const b of fences(md)) {
    if (b.info !== "bash" && b.info !== "text") continue;
    for (const l of b.body.split("\n")) {
      const c = normalise(l);
      if (c !== null) out.push(c);
    }
  }
  for (const m of prose(md).matchAll(/`((?:node \S*miraviz\.mjs|\$ miraviz|miraviz) [^`]*)`/g)) {
    const c = normalise(m[1]!);
    if (c !== null) out.push(c);
  }
  return out;
}

/** Every `scripts/dev.sh <x>` in the docs (fences and inline). */
function devCommands(md: string): string[] {
  const all = fences(md)
    .filter((b) => b.info === "bash" || b.info === "text")
    .flatMap((b) => b.body.split("\n"))
    .concat([...prose(md).matchAll(/`([^`]*)`/g)].map((m) => m[1]!));
  return all
    .map((l) => /^(?:\$\s+)?scripts\/dev\.sh\s+(\S+)/.exec(l.trim())?.[1])
    .filter((x): x is string => !!x);
}

const MIN_COMMANDS: Record<string, number> = {
  "install.md": 1,
  "quickstart-file.md": 8,
  "quickstart-live.md": 6,
  "cli.md": 8,
  "sources.md": 2,
};

describe("commands shown in the docs", () => {
  it("each uses a real command, subcommand, flags and flag values", async () => {
    const usage = await usageText();
    const GLOBAL = new Set(["--json", "--help", "--version"]);
    const bad: string[] = [];
    for (const page of PAGES) {
      for (const cmd of commandsIn(text(page))) {
        const words = cmd.split(/\s+/).slice(1);
        const first = words[0] ?? "";
        if (first.startsWith("<") || first === "...") continue; // placeholder such as `<args>`
        if (first.startsWith("--")) {
          if (!GLOBAL.has(first)) bad.push(`${page}: ${cmd}`);
          continue;
        }
        const u = usage.get(first);
        if (u === undefined) {
          bad.push(`${page}: ${cmd} (unknown command)`);
          continue;
        }
        const usageWords = new Set(u.split(/[\s|[\]<>]+/).filter(Boolean));
        if (["sources", "examples", "skills"].includes(first) && !usageWords.has(words[1] ?? "")) {
          bad.push(`${page}: ${cmd} (unknown subcommand)`);
        }
        words.forEach((w, i) => {
          if (!w.startsWith("--")) return;
          const [flag, inline] = w.split("=") as [string, string | undefined];
          if (!GLOBAL.has(flag) && !usageWords.has(flag))
            bad.push(`${page}: ${cmd} (flag ${flag})`);
          const value = inline ?? words[i + 1];
          if (flag === "--theme" && !["light", "dark"].includes(value ?? ""))
            bad.push(`${page}: ${cmd} (--theme value)`);
          if (
            flag === "--port" &&
            !(/^\d+$/.test(value ?? "") && +value! >= 1024 && +value! <= 65535)
          )
            bad.push(`${page}: ${cmd} (--port value)`);
        });
      }
    }
    expect(bad).toEqual([]);
  });

  for (const [page, min] of Object.entries(MIN_COMMANDS)) {
    it(`${page}: shows at least ${min} checked commands`, () => {
      expect(commandsIn(text(page)).length).toBeGreaterThanOrEqual(min);
    });
  }

  it("normalises $ prompts and node invocations", () => {
    expect(normalise("$ miraviz validate x")).toBe("miraviz validate x");
    expect(normalise("node /a/b/miraviz.mjs render x --png")).toBe("miraviz render x --png");
    expect(normalise("export PATH=x")).toBeNull();
  });

  it("scripts/dev.sh arguments are package.json scripts", () => {
    const scripts = Object.keys(
      (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: object }).scripts,
    );
    const used = PAGES.flatMap((p) => devCommands(text(p)));
    expect(used.length).toBeGreaterThan(0);
    for (const c of used) expect([...scripts, "install"], c).toContain(c);
  });

  it("the CLI page lists every command of the CLI usage", async () => {
    const usage = await usageText();
    const cli = text("cli.md");
    for (const u of usage.values()) expect(cli).toContain(u);
  });

  it("the command checker rejects an unknown command and flag", async () => {
    const usage = await usageText();
    expect(usage.has("frobnicate")).toBe(false);
    expect(usage.get("render")).not.toMatch(/--bogus/);
  });
});

describe("numbers in the docs match the code", () => {
  it("cli.md: output caps, exit codes and port range", async () => {
    const cli = text("cli.md");
    expect(cli).toContain(`${SUMMARY_MAX_BYTES} bytes`);
    expect(cli).toContain(`${MAX_DIAGNOSTICS} diagnostics`);
    expect(OUT_CAP).toBe(16 * 1024);
    expect(cli).toContain("16 KiB");
    const rows = Object.entries(ExitCode).map(([, v]) => v);
    for (const v of rows) expect(cli).toMatch(new RegExp(`^\\| ${v} \\|`, "m"));
    expect(cli).toContain("1024-65535");
    for (const [port, ok] of [
      ["1023", false],
      ["65536", false],
      ["1024", true],
    ] as const) {
      let err = "";
      await run(
        ["serve", "--live", "x.miraviz.json", "--port", port, "--json"],
        {
          out: (o) => (err += o),
          err: () => undefined,
        },
        { cwd: SITE, openUrl: () => undefined, untilShutdown: () => Promise.resolve() },
      );
      expect(err.includes("--port needs an integer"), `port ${port}`).toBe(!ok);
    }
  });

  it("sources.md: default limits", () => {
    const src = text("sources.md");
    for (const [k, v] of Object.entries(DEFAULT_LIMITS)) {
      expect(src, k).toContain(String(v));
      expect(src, k).toContain(k);
    }
  });

  it("security.md: live server caps", () => {
    const server = readFileSync(join(ROOT, "packages/server/src/server.ts"), "utf8");
    expect(server).toMatch(/MAX_BODY_BYTES = 4096;/);
    expect(server).toMatch(/DEFAULT_MAX_RESPONSE_BYTES = 33554432;/);
    expect(text("security.md")).toContain("4096 bytes");
    expect(text("security.md")).toContain("32 MiB");
  });

  it("quickstarts do not assert the M8 timings as facts", () => {
    for (const p of ["quickstart-file.md", "quickstart-live.md", "README.md"])
      expect(text(p)).not.toMatch(/under [25] minutes|in under/i);
  });
});

describe("error codes page", () => {
  const rows = new Map<string, string>();
  for (const l of text("errors.md").split("\n")) {
    const m = /^\| `([A-Z_]+)` \| (\d+) \|/.exec(l);
    if (m) rows.set(m[1]!, m[2]!);
  }

  it("lists every registry code with its exit code (CLI) or HTTP status (live API)", () => {
    const wrong: string[] = [];
    for (const [code, info] of Object.entries(ERROR_CODES)) {
      const want = info.exit !== null ? String(info.exit) : String(info.http);
      if (rows.get(code) !== want) wrong.push(`${code}: page ${rows.get(code)}, registry ${want}`);
    }
    expect(wrong).toEqual([]);
  });

  it("lists no code that is not in the registry", () => {
    expect(Object.keys(ERROR_CODES)).toEqual(expect.arrayContaining([...rows.keys()]));
    expect(rows.size).toBe(Object.keys(ERROR_CODES).length);
  });
});
