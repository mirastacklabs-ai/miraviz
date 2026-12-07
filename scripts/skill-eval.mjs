// Skill eval harness (C2, D-154..D-156). Runs in a container: `scripts/dev.sh skill-eval <command> [flags]`.
//
//   prepare [--cases <dir>] [--out <dir>] [--case <id>...]
//       Builds one workspace per case under <out> (default evals/skill/work): data/ copies, miraviz.sources.json
//       (live cases, env-var names only), prompt.txt. The evaluator agent works inside <out>/<id>/.
//   score [--cases <dir>] [--out <dir>] [--report <file>] [--md <file>] [--cli <miraviz.mjs>]
//       Reads attempt-1.miraviz.json / attempt-2.miraviz.json from every <out>/<id>/, runs `miraviz validate --json`
//       (and `render` on the final valid spec), scores against case.json and writes report.json + report.md.
//
// The harness never writes a spec. Output is deterministic: sorted cases, no timestamps.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CASES = join(ROOT, "evals/skill/cases");
const DEFAULT_OUT = join(ROOT, "evals/skill/work");
const DEFAULT_REPORT = join(ROOT, "evals/skill/report.json");
const DEFAULT_CLI = join(ROOT, "plugin/bin/miraviz.mjs");

const pct = (n, d) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export function loadCases(casesDir, only = []) {
  const ids = readdirSync(casesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(casesDir, d.name, "case.json")))
    .map((d) => d.name)
    .sort();
  const cases = ids.map((id) => readJson(join(casesDir, id, "case.json")));
  const missing = only.filter((id) => !ids.includes(id));
  if (missing.length > 0) throw new Error(`unknown case: ${missing.join(", ")}`);
  return cases.filter((c) => only.length === 0 || only.includes(c.id));
}

/** Creates the evaluator workspaces. Returns the list of workspace dirs. */
export function prepare({ casesDir = DEFAULT_CASES, outDir = DEFAULT_OUT, only = [] } = {}) {
  const dirs = [];
  for (const c of loadCases(casesDir, only)) {
    const dir = join(outDir, c.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    if (c.files && c.files.length > 0) mkdirSync(join(dir, "data"));
    for (const f of c.files ?? []) copyFileSync(join(ROOT, f), join(dir, "data", basename(f)));
    if (c.sources) {
      writeFileSync(
        join(dir, "miraviz.sources.json"),
        `${JSON.stringify({ sources: c.sources }, null, 2)}\n`,
      );
    }
    writeFileSync(join(dir, ".gitignore"), ".miraviz/\nout/\nscored/\n");
    writeFileSync(join(dir, "prompt.txt"), `${c.prompt}\n`);
    dirs.push(dir);
  }
  return dirs;
}

function runCli(cli, cwd, args) {
  const r = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { exit: r.status, json };
}

function scoreAttempt(cli, dir, n) {
  const file = `attempt-${n}.miraviz.json`;
  if (!existsSync(join(dir, file))) return { n, present: false, valid: false };
  const r = runCli(cli, dir, ["validate", file]);
  const diags = r.json?.diagnostics ?? [];
  const errors = diags.filter((d) => d.severity === "error");
  return {
    n,
    present: true,
    valid: r.json?.valid === true && r.exit === 0,
    exit: r.exit,
    errorCount: errors.length,
    warningCount: diags.length - errors.length,
    errorCodes: [...new Set(errors.map((d) => d.code))].sort(),
  };
}

/** Greedy slot matching: every expected panel takes an unused actual panel with an acceptable intent, preferring one
 * that also has an acceptable chart. Returns per-slot results. */
export function matchPanels(expected, actual) {
  const used = new Set();
  return expected.map((slot) => {
    const byIntent = actual
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => !used.has(i) && slot.intent.includes(p.intent));
    const pick = byIntent.find(({ p }) => slot.chart.includes(p.chart)) ?? byIntent[0];
    if (!pick) return { intent: false, chart: false, got: null };
    used.add(pick.i);
    return {
      intent: true,
      chart: slot.chart.includes(pick.p.chart),
      got: { intent: pick.p.intent, chart: pick.p.chart },
    };
  });
}

function scoreCase(cli, workDir, c) {
  const dir = join(workDir, c.id);
  const present = existsSync(dir);
  const a1 = present ? scoreAttempt(cli, dir, 1) : { n: 1, present: false, valid: false };
  // attempt 2 only counts when attempt 1 was invalid (the first validate result is try 1).
  const a2 =
    present && !a1.valid ? scoreAttempt(cli, dir, 2) : { n: 2, present: false, valid: false };
  const firstTryValid = a1.valid;
  const validWithinTwo = a1.valid || a2.valid;
  const finalAttempt = a1.valid ? 1 : a2.valid ? 2 : null;

  const expectPanels = c.expect.panels;
  let spec = null;
  if (finalAttempt) spec = readJson(join(dir, `attempt-${finalAttempt}.miraviz.json`));
  const slots = spec
    ? matchPanels(expectPanels, spec.panels ?? [])
    : expectPanels.map(() => ({ intent: false, chart: false, got: null }));
  const intentMatched = slots.filter((s) => s.intent).length;
  const chartMatched = slots.filter((s) => s.chart).length;
  const themeMatch = c.expect.theme ? spec?.theme === c.expect.theme : null;

  let render = { ok: false, attempted: false };
  const formats = ["html", ...(c.expect.formats ?? [])];
  if (finalAttempt) {
    const flags = formats.map((f) => `--${f}`);
    const r = runCli(cli, dir, [
      "render",
      `attempt-${finalAttempt}.miraviz.json`,
      ...flags,
      "--out",
      "scored",
    ]);
    const outs = r.json?.outputs ?? [];
    const got = new Set(outs.map((o) => o.format));
    render = {
      attempted: true,
      ok: r.exit === 0 && r.json?.ok === true && formats.every((f) => got.has(f)),
    };
  }
  // The evaluator's own deliverable: the requested SVG/PNG must exist under out/.
  let formatsDelivered = null;
  if (c.expect.formats) {
    const outDir = join(dir, "out");
    const names = existsSync(outDir) ? readdirSync(outDir) : [];
    formatsDelivered = c.expect.formats.every((f) => names.some((n) => n.endsWith(`.${f}`)));
  }

  const pass =
    validWithinTwo &&
    intentMatched === expectPanels.length &&
    chartMatched === expectPanels.length &&
    render.ok &&
    themeMatch !== false;
  return {
    id: c.id,
    mode: c.mode,
    signal: c.signal,
    difficulty: c.difficulty,
    attempted: a1.present,
    attempts: [a1, a2].filter((a) => a.present),
    firstTryValid,
    validWithinTwo,
    finalAttempt,
    panels: {
      expected: expectPanels.length,
      actual: spec?.panels?.length ?? 0,
      intentMatched,
      chartMatched,
      slots,
    },
    themeMatch,
    render,
    formatsDelivered,
    pass,
  };
}

function summarise(rows) {
  const n = rows.length;
  const count = (f) => rows.filter(f).length;
  const slots = rows.reduce((s, r) => s + r.panels.expected, 0);
  const intent = rows.reduce((s, r) => s + r.panels.intentMatched, 0);
  const chart = rows.reduce((s, r) => s + r.panels.chartMatched, 0);
  const group = (key) => {
    const out = {};
    for (const k of [...new Set(rows.map((r) => r[key]))].sort()) {
      const g = rows.filter((r) => r[key] === k);
      out[k] = {
        cases: g.length,
        firstTryValidPct: pct(g.filter((r) => r.firstTryValid).length, g.length),
        validWithinTwoPct: pct(g.filter((r) => r.validWithinTwo).length, g.length),
        passPct: pct(g.filter((r) => r.pass).length, g.length),
      };
    }
    return out;
  };
  return {
    cases: n,
    attempted: count((r) => r.attempted),
    firstTryValidPct: pct(
      count((r) => r.firstTryValid),
      n,
    ),
    validWithinTwoPct: pct(
      count((r) => r.validWithinTwo),
      n,
    ),
    intentMatchPct: pct(intent, slots),
    chartMatchPct: pct(chart, slots),
    intentMatchCasesPct: pct(
      count((r) => r.panels.intentMatched === r.panels.expected),
      n,
    ),
    chartMatchCasesPct: pct(
      count((r) => r.panels.chartMatched === r.panels.expected),
      n,
    ),
    renderOkPct: pct(
      count((r) => r.render.ok),
      n,
    ),
    passPct: pct(
      count((r) => r.pass),
      n,
    ),
    bySignal: group("signal"),
    byMode: group("mode"),
    byDifficulty: group("difficulty"),
  };
}

export function markdown(report) {
  const s = report.summary;
  const lines = [
    "# Skill eval report",
    "",
    `- Cases: ${s.cases} (attempted: ${s.attempted})`,
    `- Valid on try 1: ${s.firstTryValidPct}%`,
    `- Valid on try 1 or 2: ${s.validWithinTwoPct}%`,
    `- Intent match: ${s.intentMatchPct}% of panels (${s.intentMatchCasesPct}% of cases)`,
    `- Chart match: ${s.chartMatchPct}% of panels (${s.chartMatchCasesPct}% of cases)`,
    `- Render ok: ${s.renderOkPct}%`,
    `- Pass (valid within 2, intent and chart match, render ok): ${s.passPct}%`,
    "",
    "| Case | Mode | Signal | Try 1 | Try 1-2 | Intent | Chart | Render | Pass | Errors (try 1) |",
    "| ---- | ---- | ------ | ----- | ------- | ------ | ----- | ------ | ---- | -------------- |",
  ];
  const yn = (b) => (b ? "yes" : "no");
  for (const r of report.cases) {
    const first = r.attempts[0]?.errorCodes?.join(" ") ?? "";
    lines.push(
      `| ${r.id} | ${r.mode} | ${r.signal} | ${yn(r.firstTryValid)} | ${yn(r.validWithinTwo)} | ${r.panels.intentMatched}/${r.panels.expected} | ${r.panels.chartMatched}/${r.panels.expected} | ${yn(r.render.ok)} | ${yn(r.pass)} | ${first} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function score({
  casesDir = DEFAULT_CASES,
  outDir = DEFAULT_OUT,
  cli = DEFAULT_CLI,
  only = [],
} = {}) {
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run \`pnpm build\` first`);
  const rows = loadCases(casesDir, only).map((c) => scoreCase(cli, outDir, c));
  return { version: 1, summary: summarise(rows), cases: rows };
}

function parseArgs(argv) {
  const o = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return resolve(v);
    };
    if (a === "--cases") o.casesDir = next();
    else if (a === "--out") o.outDir = next();
    else if (a === "--report") o.report = next();
    else if (a === "--md") o.md = next();
    else if (a === "--cli") o.cli = next();
    else if (a === "--case") o.only.push(argv[++i]);
    else throw new Error(`unknown flag ${a}`);
  }
  return o;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const o = parseArgs(rest);
    if (cmd === "prepare") {
      const dirs = prepare(o);
      console.log(`prepared ${dirs.length} workspaces under ${o.outDir ?? DEFAULT_OUT}`);
    } else if (cmd === "score") {
      const report = score(o);
      const file = o.report ?? DEFAULT_REPORT;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
      const md = o.md ?? file.replace(/\.json$/, ".md");
      writeFileSync(md, markdown(report));
      console.log(markdown(report));
    } else {
      throw new Error(
        "usage: skill-eval.mjs prepare|score [--cases d] [--out d] [--case id] [--report f] [--md f] [--cli f]",
      );
    }
  } catch (e) {
    console.error(`ERROR skill-eval: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
