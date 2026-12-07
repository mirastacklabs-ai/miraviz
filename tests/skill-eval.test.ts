// C2 (D-154..D-156): the skill-eval dataset is well-formed and the harness scores dummy attempts correctly.
// The dummy attempts in tests/fixtures/skill-eval test the harness only; they are not eval answers.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { markdown, matchPanels, prepare, score } from "../scripts/skill-eval.mjs";

const ROOT = resolve(__dirname, "..");
const CASES = join(ROOT, "evals/skill/cases");
const FIX = join(ROOT, "tests/fixtures/skill-eval");
const CLI = join(ROOT, "plugin/bin/miraviz.mjs");

interface Case {
  id: string;
  mode: "file" | "live";
  signal: string;
  difficulty: string;
  prompt: string;
  files?: string[];
  sources?: Record<string, { type: string; url: string }>;
  integrationProfile?: string;
  expect: {
    theme?: string;
    formats?: string[];
    panels: Array<{ intent: string[]; chart: string[] }>;
  };
}

const schema = JSON.parse(readFileSync(join(ROOT, "schema/v1.json"), "utf8")) as {
  $defs: { Intent: { enum: string[] }; Chart: { enum: string[] } };
};
const INTENTS = schema.$defs.Intent.enum;
const CHARTS = schema.$defs.Chart.enum;

const dirs = readdirSync(CASES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const cases: Case[] = dirs.map(
  (d) => JSON.parse(readFileSync(join(CASES, d, "case.json"), "utf8")) as Case,
);
const allCharts = (c: Case): string[] => c.expect.panels.flatMap((p) => p.chart);

describe("skill eval dataset", () => {
  it("has 20 cases whose id is the directory name", () => {
    expect(cases).toHaveLength(20);
    expect(cases.map((c) => c.id)).toEqual(dirs);
  });

  it("covers all 4 signals and file and live modes", () => {
    for (const s of ["metrics", "logs", "traces", "profiles"]) {
      expect(
        cases.some((c) => c.signal === s),
        s,
      ).toBe(true);
    }
    expect(cases.filter((c) => c.mode === "file").length).toBeGreaterThanOrEqual(10);
    expect(cases.filter((c) => c.mode === "live").length).toBeGreaterThanOrEqual(6);
    expect(cases.some((c) => c.difficulty === "easy")).toBe(true);
    expect(cases.some((c) => c.difficulty === "ambiguous")).toBe(true);
  });

  it("live cases span prometheus, loki, a jaeger-family source and pyroscope", () => {
    const types = new Set(
      cases
        .filter((c) => c.mode === "live")
        .flatMap((c) => Object.values(c.sources ?? {}).map((s) => s.type)),
    );
    for (const t of ["prometheus", "loki", "pyroscope"]) expect(types.has(t), t).toBe(true);
    expect(["jaeger", "tempo", "zipkin"].some((t) => types.has(t))).toBe(true);
  });

  it("has at least 2 multi-panel cases, a dark theme, an SVG ask and a PNG ask", () => {
    expect(cases.filter((c) => c.expect.panels.length >= 2).length).toBeGreaterThanOrEqual(2);
    expect(cases.some((c) => c.expect.theme === "dark")).toBe(true);
    expect(cases.some((c) => c.expect.formats?.includes("svg"))).toBe(true);
    expect(cases.some((c) => c.expect.formats?.includes("png"))).toBe(true);
  });

  it("accepts each M7c chart in some case", () => {
    const seen = new Set(cases.flatMap(allCharts));
    for (const ch of ["area-stacked", "bar-horizontal", "bar-grouped", "bar-stacked", "gauge"]) {
      expect(seen.has(ch), ch).toBe(true);
    }
  });

  it("uses only intent and chart names from schema/v1.json", () => {
    for (const c of cases) {
      expect(c.expect.panels.length, c.id).toBeGreaterThan(0);
      for (const p of c.expect.panels) {
        expect(p.intent.length, c.id).toBeGreaterThan(0);
        expect(p.chart.length, c.id).toBeGreaterThan(0);
        for (const i of p.intent) expect(INTENTS, `${c.id} intent ${i}`).toContain(i);
        for (const ch of p.chart) expect(CHARTS, `${c.id} chart ${ch}`).toContain(ch);
      }
    }
  });

  it("file cases reference existing data with unique names; live cases have sources and a stack profile", () => {
    for (const c of cases) {
      expect(c.prompt.length, c.id).toBeGreaterThan(20);
      if (c.mode === "file") {
        expect(c.sources, c.id).toBeUndefined();
        expect(c.files?.length, c.id).toBeGreaterThan(0);
        const names = (c.files ?? []).map((f) => f.split("/").pop());
        expect(new Set(names).size, c.id).toBe(names.length);
        for (const f of c.files ?? []) {
          expect(existsSync(join(ROOT, f)), `${c.id}: ${f}`).toBe(true);
          expect(c.prompt, `${c.id} prompt names data/${f.split("/").pop()}`).toContain(
            `data/${f.split("/").pop()}`,
          );
        }
      } else {
        expect(c.files, c.id).toBeUndefined();
        expect(Object.keys(c.sources ?? {}).length, c.id).toBeGreaterThan(0);
        expect(["metrics", "logs", "traces", "profiles"], c.id).toContain(c.integrationProfile);
        for (const [name, s] of Object.entries(c.sources ?? {})) {
          expect(c.prompt, c.id).toContain(name);
          expect(s.url, c.id).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        }
      }
    }
  });

  it("holds no secrets and stays small (< 2 MB incl. referenced data)", () => {
    let bytes = 0;
    for (const d of dirs) {
      const raw = readFileSync(join(CASES, d, "case.json"), "utf8");
      expect(raw, d).not.toMatch(/token|password|secret|apikey/i);
      bytes += raw.length;
    }
    for (const c of cases) for (const f of c.files ?? []) bytes += statSync(join(ROOT, f)).size;
    expect(bytes).toBeLessThan(2 * 1024 * 1024);
  });
});

describe("skill eval harness (self-test with dummy attempts)", () => {
  const tmp = mkdtempSync(join(tmpdir(), "skill-eval-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("matches panels per slot, order independent", () => {
    const slots = matchPanels(
      [
        { intent: ["trend"], chart: ["line"] },
        { intent: ["ranking"], chart: ["bar-horizontal"] },
      ],
      [
        { intent: "ranking", chart: "bar-horizontal" },
        { intent: "trend", chart: "area" },
      ],
    ) as Array<{ intent: boolean; chart: boolean }>;
    expect(slots.map((s) => [s.intent, s.chart])).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("prepares workspaces with data, sources config and prompt", () => {
    const out = join(tmp, "prep");
    const dirsOut = prepare({
      casesDir: CASES,
      outDir: out,
      force: true,
      only: ["f01-p95-latency", "l03-loki-volume"],
    }) as string[];
    expect(dirsOut).toHaveLength(2);
    expect(existsSync(join(out, "f01-p95-latency/data/latency.json"))).toBe(true);
    expect(existsSync(join(out, "f01-p95-latency/miraviz.sources.json"))).toBe(false);
    const cfg = JSON.parse(
      readFileSync(join(out, "l03-loki-volume/miraviz.sources.json"), "utf8"),
    ) as {
      sources: Record<string, unknown>;
    };
    expect(Object.keys(cfg.sources)).toEqual(["it-loki"]);
    expect(readFileSync(join(out, "l03-loki-volume/prompt.txt"), "utf8")).toContain("it-loki");
  });

  it("scores try 1, try 2, intent, chart, theme and render", () => {
    const work = join(tmp, "work");
    cpSync(join(FIX, "work"), work, { recursive: true });
    const report = score({ casesDir: join(FIX, "cases"), outDir: work, cli: CLI }) as {
      summary: Record<string, number>;
      cases: Array<
        Record<string, unknown> & { panels: { intentMatched: number; chartMatched: number } }
      >;
    };
    const [t1, t2] = report.cases;
    expect(report.cases.map((c) => c.id)).toEqual(["t1-valid-first", "t2-fixed-second"]);
    expect(t1).toMatchObject({
      firstTryValid: true,
      validWithinTwo: true,
      finalAttempt: 1,
      pass: true,
    });
    expect(t2).toMatchObject({
      firstTryValid: false,
      validWithinTwo: true,
      finalAttempt: 2,
      themeMatch: false,
      pass: false,
    });
    expect((t2?.attempts as Array<{ errorCodes: string[] }>)[0]?.errorCodes).toContain(
      "E_INTENT_CHART_MISMATCH",
    );
    expect(t2?.panels).toMatchObject({ intentMatched: 0, chartMatched: 0 });
    expect(report.summary).toMatchObject({
      cases: 2,
      attempted: 2,
      firstTryValidPct: 50,
      validWithinTwoPct: 100,
      intentMatchPct: 50,
      chartMatchPct: 50,
      renderOkPct: 100,
      passPct: 50,
    });
    expect(markdown(report)).toContain("Valid on try 1: 50%");
    // deterministic: a second scoring gives identical JSON
    const again = score({ casesDir: join(FIX, "cases"), outDir: work, cli: CLI });
    expect(JSON.stringify(again)).toBe(JSON.stringify(report));
  });

  it("counts a case with no workspace as not attempted", () => {
    const report = score({
      casesDir: join(FIX, "cases"),
      outDir: join(tmp, "nowhere"),
      cli: CLI,
    }) as {
      summary: Record<string, number>;
    };
    expect(report.summary).toMatchObject({
      cases: 2,
      attempted: 0,
      firstTryValidPct: 0,
      passPct: 0,
    });
  });

  const fresh = (name: string): string => {
    const work = join(tmp, name);
    cpSync(join(FIX, "work"), work, { recursive: true });
    return work;
  };
  const run = (work: string) =>
    score({ casesDir: join(FIX, "cases"), outDir: work, cli: CLI }) as {
      partial: boolean;
      summary: Record<string, number>;
      cases: Array<Record<string, unknown>>;
    };

  it("uses a recorded validate result and flags a mismatch with the re-validation (Q02)", () => {
    const work = fresh("recorded");
    // matches the re-validation: counted as recorded, no mismatch
    writeFileSync(
      join(work, "t1-valid-first/attempt-1.validate.json"),
      JSON.stringify({ ok: true, valid: true, errorCount: 0, warningCount: 0, diagnostics: [] }),
    );
    // claims valid, but the CLI says invalid: the record is used, the mismatch is counted
    writeFileSync(
      join(work, "t2-fixed-second/attempt-1.validate.json"),
      JSON.stringify({ ok: true, valid: true, diagnostics: [] }),
    );
    const report = run(work);
    const [t1, t2] = report.cases as Array<{
      attempts: Array<{ source: string; mismatch: boolean }>;
      firstTryValid: boolean;
    }>;
    expect(t1?.attempts[0]).toMatchObject({ source: "recorded", mismatch: false });
    expect(t2?.attempts[0]).toMatchObject({ source: "recorded", mismatch: true });
    expect(t2?.firstTryValid).toBe(true);
    expect(report.summary.mismatches).toBe(1);
    expect(markdown(report)).toContain("Recorded vs re-validated mismatches: 1");
  });

  it("fails a lone attempt-2 and an attempt-3 as protocol violations (Q03)", () => {
    const work = fresh("protocol");
    rmSync(join(work, "t2-fixed-second/attempt-1.miraviz.json"));
    cpSync(
      join(work, "t1-valid-first/attempt-1.miraviz.json"),
      join(work, "t1-valid-first/attempt-3.miraviz.json"),
    );
    const report = run(work);
    const [t1, t2] = report.cases as Array<{
      validWithinTwo: boolean;
      pass: boolean;
      protocolViolations: string[];
    }>;
    expect(t2).toMatchObject({ validWithinTwo: false, pass: false });
    expect(t2?.protocolViolations).toEqual(["attempt-2 without attempt-1"]);
    expect(t1).toMatchObject({ validWithinTwo: false, pass: false });
    expect(t1?.protocolViolations).toEqual(["attempt-3 exists"]);
    expect(report.summary.protocolViolations).toBe(2);
  });

  it("assigns panels to slots exhaustively, maximising fully matched slots (Q04)", () => {
    // greedy would give slot 0 the first line panel and leave slot 1 with an area it rejects
    const slots = matchPanels(
      [
        { intent: ["trend"], chart: ["line", "area"] },
        { intent: ["trend"], chart: ["line"] },
      ],
      [
        { intent: "trend", chart: "line" },
        { intent: "trend", chart: "area" },
      ],
    ) as Array<{ intent: boolean; chart: boolean; got: { chart: string } | null }>;
    expect(slots.map((s) => [s.intent, s.chart, s.got?.chart])).toEqual([
      [true, true, "area"],
      [true, true, "line"],
    ]);
  });

  it("fails a spec with more than one extra panel and shows actual/expected (Q05)", () => {
    const work = fresh("extra");
    const f = join(work, "t1-valid-first/attempt-1.miraviz.json");
    const spec = JSON.parse(readFileSync(f, "utf8")) as { panels: Array<{ id: string }> };
    const p = spec.panels[0] as { id: string };
    spec.panels = [p, { ...p, id: "b" }, { ...p, id: "c" }];
    writeFileSync(f, JSON.stringify(spec));
    const report = run(work);
    const t1 = report.cases[0] as { pass: boolean; panels: { actual: number; countOk: boolean } };
    expect(t1.panels).toMatchObject({ actual: 3, countOk: false });
    expect(t1.pass).toBe(false);
    expect(markdown(report)).toContain("| 3/1 |");
  });

  it("refuses a bad case id, an outside --out without --force, and report overwrite (Q06, Q12)", () => {
    const cases = join(tmp, "badcases");
    cpSync(join(FIX, "cases/t1-valid-first"), join(cases, "t1-valid-first"), { recursive: true });
    writeFileSync(
      join(cases, "t1-valid-first/case.json"),
      readFileSync(join(FIX, "cases/t1-valid-first/case.json"), "utf8").replace(
        '"t1-valid-first"',
        '"../x"',
      ),
    );
    expect(() => prepare({ casesDir: cases, outDir: join(tmp, "o"), force: true })).toThrow(
      /must match/,
    );
    expect(() => prepare({ casesDir: join(FIX, "cases"), outDir: join(tmp, "outside") })).toThrow(
      /must be under/,
    );
    const work = fresh("overwrite");
    const args = ["scripts/skill-eval.mjs", "score", "--cases", join(FIX, "cases"), "--out", work];
    const report = join(tmp, "r.json");
    const go = (extra: string[]) =>
      spawnSync(process.execPath, [...args, "--report", report, ...extra], {
        cwd: ROOT,
        encoding: "utf8",
      });
    expect(go([]).status).toBe(0);
    const again = go([]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("--force");
    expect(go(["--force"]).status).toBe(0);
    expect(readFileSync(report, "utf8")).toContain('"partial": false');
  });

  it("marks a partial run (Q13)", () => {
    const report = run(join(tmp, "nowhere2"));
    expect(report.partial).toBe(true);
    expect(markdown(report)).toContain("Partial run 0/2");
  });
});

describe("scripts/skill-eval-cli.sh guards (Q01, Q08)", () => {
  const SH = join(ROOT, "scripts/skill-eval-cli.sh");
  const tmp = mkdtempSync(join(tmpdir(), "skill-eval-sh-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const sh = (dir: string) =>
    spawnSync("sh", [SH, dir, "--version"], { cwd: ROOT, encoding: "utf8" });

  it("rejects a workspace outside evals/skill/work and a symlinked workspace", () => {
    const outside = join(tmp, "ws");
    mkdirSync(outside);
    expect(sh(outside)).toMatchObject({ status: 2 });
    expect(sh(outside).stderr).toContain("under evals/skill/work");
    const link = join(tmp, "link");
    symlinkSync(join(ROOT, "evals/skill/cases"), link);
    expect(sh(link).stderr).toContain("must not be a symlink");
  });

  it("runs with no network unless LIVE=1, no capabilities and no privilege escalation", () => {
    const src = readFileSync(SH, "utf8");
    expect(src).toContain('net="--network none"');
    expect(src).toMatch(/LIVE:-\}" = 1 \]; then net="--network host"/);
    expect(src).toContain("--cap-drop ALL");
    expect(src).toContain("--security-opt no-new-privileges");
    expect(src).toContain("pwd -P");
  });
});
