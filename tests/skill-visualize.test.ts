// SK1: checks the visualize skill files against the plan (§12) and the frozen spec schema.
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFile } from "../packages/adapters/src/index.js";
import {
  FILE_LIMITS,
  MAX_FILE_BYTES,
  ERROR_CODES,
  serializeDataset,
} from "../packages/core/src/index.js";
import type { ConnectorType, LogFieldMap, QueryObject } from "../packages/core/src/index.js";
import { checkQueryShape } from "../packages/core/src/spec/query-shape.js";
import { run } from "../packages/cli/src/index.js";
import { snapshotPath, writeSnapshot } from "../packages/snapshot/src/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "plugin/skills/visualize");
const read = (rel: string): string => readFileSync(join(DIR, rel), "utf8");

const SKILL = read("SKILL.md");
const SPEC_REF = read("references/spec-reference.md");
const RULES = read("references/representation-rules.md");

const SIGNAL_GUIDES = ["metrics", "logs", "traces", "profiles"];
const QUERY_GUIDES = [
  "promql-metricsql",
  "logql",
  "logsql",
  "elasticsearch-dsl",
  "traceql",
  "jaeger-zipkin",
  "pyroscope",
];
const GUIDE_FILES = [
  ...SIGNAL_GUIDES.map((n) => `references/signal-guides/${n}.md`),
  ...QUERY_GUIDES.map((n) => `references/query-guides/${n}.md`),
];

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

/**
 * Fixture data behind the source names of `fixtures/miraviz.sources.json`. A `source` data entry in an example has no
 * live backend here: the harness parses this file with the real adapters and writes the snapshot `miraviz fetch`
 * would have written. Key `<source>:<dataId>` wins over `<source>`.
 */
const SOURCE_DATA: Record<string, string> = {
  "prom-prod": "error-rate.json",
  "prom-prod:raw": "errors.json",
  "prom-prod:latency": "latency.json",
  "prom-prod:p95": "p95-by-service.json",
  "vm-prod": "error-rate.json",
  "loki-prod": "app-logs.json",
  "loki-prod:volume": "log-volume.json",
  "vlogs-prod": "vl-logs.ndjson",
  "vlogs-prod:volume": "log-volume.json",
  "es-prod": "es-logs.json",
  "jaeger-prod": "traces-checkout.json",
  "tempo-prod": "traces-checkout.json",
  "zipkin-prod": "traces-zipkin.json",
  "pyroscope-prod": "cpu-after.pprof",
  "pyroscope-prod:before": "cpu-before.pprof",
  "app-pprof": "cpu-after.pprof",
};

interface SourceEntry {
  source: string;
  query: QueryObject;
}

/** Writes `.miraviz/snapshots/...` for every source entry of the spec, as `fetch` would (no network). */
async function writeSnapshots(dir: string, specFile: string, body: string): Promise<void> {
  let spec: { data?: Record<string, unknown> };
  try {
    spec = JSON.parse(body) as typeof spec;
  } catch {
    return;
  }
  const sources = (
    JSON.parse(readFileSync(join(dir, "miraviz.sources.json"), "utf8")) as {
      sources: Record<string, { type: ConnectorType; flavor?: string }>;
    }
  ).sources;
  for (const [id, raw] of Object.entries(spec.data ?? {})) {
    const entry = raw as Partial<SourceEntry>;
    if (typeof entry.source !== "string") continue;
    const def = sources[entry.source];
    if (def === undefined) continue; // E_SOURCE_UNKNOWN is the validator's to report
    const file = SOURCE_DATA[`${entry.source}:${id}`] ?? SOURCE_DATA[entry.source];
    if (file === undefined)
      throw new Error(`no fixture data for source "${entry.source}" (entry "${id}")`);
    const es =
      def.type === "elasticsearch"
        ? (entry.query as unknown as Record<string, unknown>)
        : undefined;
    const f = es?.["fields"] as { message: string; level?: string; labels?: string[] } | undefined;
    const fieldMap: LogFieldMap | undefined =
      es && f
        ? {
            time: es["timeField"] as string,
            message: f.message,
            ...(f.level !== undefined ? { level: f.level } : {}),
            ...(f.labels !== undefined ? { labels: f.labels } : {}),
          }
        : undefined;
    const loaded = await parseFile(file, {
      cwd: dir,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
      ...(fieldMap ? { fieldMap } : {}),
    });
    if (loaded.provenance.type !== "file") throw new Error("expected a file provenance");
    const path = snapshotPath(dir, join(dir, specFile), id);
    await writeSnapshot(
      path,
      {
        miravizSnapshot: 1,
        miravizVersion: "0.0.0",
        spec: { file: specFile, dataId: id },
        provenance: {
          type: "source",
          source: entry.source,
          connector: def.type,
          ...(def.flavor !== undefined ? { flavor: def.flavor } : {}),
          query: entry.query as QueryObject,
          range: {
            from: "2023-11-14T22:13:20.000Z",
            to: "2023-11-14T22:14:20.000Z",
            fromMs: 1700000000000,
            toMs: 1700000060000,
            stepMs: 15000,
          },
          fetchedAt: "2023-11-14T22:15:00.000Z",
          format: loaded.provenance.format,
        },
        data: serializeDataset(loaded.dataset),
      },
      dir,
    );
  }
}

/** Runs the real `validate` pipeline (real adapters/transforms, no network) on a spec in a temp dir with the fixtures. */
async function validateExample(body: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-skill-"));
  try {
    cpSync(FIXTURES, dir, { recursive: true });
    writeFileSync(join(dir, "example.miraviz.json"), body);
    await writeSnapshots(dir, "example.miraviz.json", body);
    let out = "";
    await run(
      ["validate", "example.miraviz.json", "--json"],
      { out: (s) => (out += s), err: () => undefined },
      { cwd: dir },
    );
    const doc = JSON.parse(out) as {
      diagnostics: Array<{ code: string; severity: string; message: string }>;
    };
    // Q07: a valid example is also free of warnings (an invalid one is judged on its errors alone).
    const errs = doc.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning");
    return errs.map((d) => d.code);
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

/** Connector type a `json-fragment` query belongs to, from its guide file and keys. */
function fragmentType(file: string, q: Record<string, unknown>): ConnectorType {
  if (file.endsWith("logql.md")) return "loki";
  if (file.endsWith("logsql.md")) return "victorialogs";
  if (file.endsWith("promql-metricsql.md")) return "prometheus";
  if (file.endsWith("elasticsearch-dsl.md")) return "elasticsearch";
  if (file.endsWith("traceql.md")) return "tempo";
  if (file.endsWith("pyroscope.md")) return "profile" in q ? "pprof-http" : "pyroscope";
  if (file.endsWith("jaeger-zipkin.md")) return "serviceName" in q ? "zipkin" : "jaeger";
  throw new Error(`no connector type for fragments in ${file}`);
}

describe("SK2 guides", () => {
  it("SKILL.md links every guide", () => {
    for (const f of GUIDE_FILES) expect(SKILL, f).toContain(`](${f})`);
    expect(SKILL).not.toMatch(/not yet included/);
  });

  it("there are no unexpected files in the guide folders", () => {
    const names = (d: string): string[] => readdirSync(join(DIR, d)).sort();
    expect(names("references/signal-guides")).toEqual(SIGNAL_GUIDES.map((n) => `${n}.md`).sort());
    expect(names("references/query-guides")).toEqual(QUERY_GUIDES.map((n) => `${n}.md`).sort());
  });

  for (const f of GUIDE_FILES) {
    const text = read(f);
    const blocks = specBlocks(text);
    const isSignal = f.includes("signal-guides");

    it(`${f}: fences are well formed`, () => {
      expect(() => fences(text)).not.toThrow();
    });

    it(`${f}: has enough json examples`, () => {
      const valid = blocks.filter((b) => b.expect === null);
      expect(valid.length).toBeGreaterThanOrEqual(2);
      if (!isSignal) {
        const withSource = valid.filter((b) => /"source"\s*:/.test(b.body));
        expect(withSource.length, "source-backed json examples").toBeGreaterThanOrEqual(2);
      }
    });

    it(`${f}: every json example passes the real validator`, async () => {
      for (const [i, b] of blocks.entries()) {
        const errors = await validateExample(b.body);
        if (b.expect === null) expect(errors, `${f} example ${i}`).toEqual([]);
        else expect(errors, `${f} example ${i}`).toEqual([b.expect]);
      }
    });

    it(`${f}: json-fragment blocks have a valid query shape`, () => {
      for (const b of fences(text).filter((x) => x.info === "json-fragment")) {
        const q = JSON.parse(b.body) as Record<string, unknown>;
        const type = fragmentType(f, q);
        expect(checkQueryShape(type, q), `${f}: ${b.body}`).toEqual([]);
      }
    });

    it(`${f}: never tells the model to read data`, () => {
      expect(text).not.toMatch(
        /(?<!not\s)(?<!never\s)\b(read|inspect|open|look at)\b[^.\n]{0,40}\b(the )?(page|result|snapshot|raw data)\b/i,
      );
    });

    it(`${f}: links resolve and no credentials appear`, () => {
      for (const m of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
        const target = m[1]!;
        if (/^https?:/.test(target)) continue;
        expect(existsSync(resolve(dirname(join(DIR, f)), target)), `${f} -> ${target}`).toBe(true);
      }
      expect(text).not.toMatch(/:\/\/[^/\s"']*:[^/\s"']*@/); // no userinfo in URLs
      expect(text).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{8,}/);
      expect(text).not.toMatch(/:\/\/[^/\s]*@/);
      expect(text).not.toMatch(/api[_-]?key=/i);
      expect(text).not.toMatch(/Authorization:/i);
      expect(text).not.toMatch(/password/i);
    });
  }
});
