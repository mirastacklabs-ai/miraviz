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
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CASES = join(ROOT, "evals/skill/cases");
const DEFAULT_OUT = join(ROOT, "evals/skill/work");
const DEFAULT_REPORT = join(ROOT, "evals/skill/report.json");
const DEFAULT_CLI = join(ROOT, "plugin/bin/miraviz.mjs");

const pct = (n, d) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export function loadCases(casesDir, only = []) {
  const ids = readdirSync(casesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(casesDir, d.name, "case.json")))
    .map((d) => d.name)
    .sort();
  const cases = ids.map((id) => {
    const c = readJson(join(casesDir, id, "case.json"));
    if (!ID_RE.test(String(c.id)) || c.id !== id) {
      throw new Error(`case id "${c.id}" must match ${ID_RE} and the directory name "${id}"`);
    }
    return c;
  });
  const missing = only.filter((id) => !ids.includes(id));
  if (missing.length > 0) throw new Error(`unknown case: ${missing.join(", ")}`);
  return cases.filter((c) => only.length === 0 || only.includes(c.id));
}

const isUnder = (child, parent) => resolve(child).startsWith(resolve(parent) + sep);

/** Creates the evaluator workspaces. Returns the list of workspace dirs. Refuses an outDir outside
 * evals/skill/work unless force (it wipes each workspace). */
export function prepare({
  casesDir = DEFAULT_CASES,
  outDir = DEFAULT_OUT,
  only = [],
  force = false,
} = {}) {
  if (!force && resolve(outDir) !== DEFAULT_OUT && !isUnder(outDir, DEFAULT_OUT)) {
    throw new Error(`--out must be under ${DEFAULT_OUT} (or pass --force)`);
  }
  const dirs = [];
  for (const c of loadCases(casesDir, only)) {
    const dir = join(outDir, c.id);
    if (!isUnder(dir, outDir)) throw new Error(`workspace ${dir} is not inside ${outDir}`);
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

const CLI_TIMEOUT_MS = 120000;

function runCli(cli, cwd, args) {
  const r = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: CLI_TIMEOUT_MS,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { exit: r.status, json, timedOut: r.error?.code === "ETIMEDOUT" };
}

function summariseValidate(json, exit) {
  const diags = json?.diagnostics ?? [];
  const errors = diags.filter((d) => d.severity === "error");
  return {
    valid: json?.valid === true && (exit === undefined || exit === 0),
    errorCount: errors.length,
    warningCount: diags.length - errors.length,
    errorCodes: [...new Set(errors.map((d) => d.code))].sort(),
  };
}

/** Scores one attempt: re-validates, and uses the evaluator's recorded `attempt-N.validate.json` when present
 * (a mismatch with the re-validation is flagged). A missing record counts as re-validated. */
function scoreAttempt(cli, dir, n) {
  const file = `attempt-${n}.miraviz.json`;
  if (!existsSync(join(dir, file))) return { n, present: false, valid: false };
  const r = runCli(cli, dir, ["validate", file]);
  const re = summariseValidate(r.json, r.exit);
  let recorded = null;
  const recFile = join(dir, `attempt-${n}.validate.json`);
  if (existsSync(recFile)) {
    try {
      recorded = summariseValidate(readJson(recFile));
    } catch {
      recorded = null; // an unreadable record counts as a mismatch below
    }
    if (recorded === null)
      recorded = { unreadable: true, valid: false, errorCount: 0, warningCount: 0, errorCodes: [] };
  }
  const used = recorded && !recorded.unreadable ? recorded : re;
  const mismatch =
    recorded !== null &&
    (recorded.unreadable ||
      recorded.valid !== re.valid ||
      recorded.errorCodes.join() !== re.errorCodes.join());
  return {
    n,
    present: true,
    ...used,
    valid: used.valid,
    source: recorded && !recorded.unreadable ? "recorded" : "revalidated",
    mismatch,
    revalidated: { valid: re.valid, errorCodes: re.errorCodes },
    exit: r.exit,
  };
}

/** Exhaustive assignment of expected panels to distinct actual panels (or none): maximises fully matched slots, then
 * intent matches, then chart matches. Order independent. Expected lists are short (<= 3 slots). */
export function matchPanels(expected, actual) {
  const pool = actual.slice(0, 12);
  const none = { intent: false, chart: false, got: null };
  const eval1 = (slot, p) => {
    if (!slot.intent.includes(p.intent)) return none;
    return {
      intent: true,
      chart: slot.chart.includes(p.chart),
      got: { intent: p.intent, chart: p.chart },
    };
  };
  const rank = (slots) =>
    slots.reduce(
      (a, s) => a + (s.intent && s.chart ? 1000 : 0) + (s.intent ? 10 : 0) + (s.chart ? 1 : 0),
      0,
    );
  let best = { score: -1, slots: expected.map(() => none) };
  const go = (i, used, acc) => {
    if (i === expected.length) {
      const score = rank(acc);
      if (score > best.score) best = { score, slots: [...acc] };
      return;
    }
    go(i + 1, used, [...acc, none]);
    pool.forEach((p, k) => {
      if (used.has(k)) return;
      const r = eval1(expected[i], p);
      if (!r.intent) return;
      used.add(k);
      go(i + 1, used, [...acc, r]);
      used.delete(k);
    });
  };
  go(0, new Set(), []);
  return best.slots;
}

function scoreCase(cli, workDir, c) {
  const dir = join(workDir, c.id);
  const present = existsSync(dir);
  const a1 = present ? scoreAttempt(cli, dir, 1) : { n: 1, present: false, valid: false };
  // Protocol: attempt 2 is scored only when attempt 1 exists and is invalid. A lone attempt 2 (or an attempt 3) is a
  // violation and fails the case. An attempt 2 next to a valid attempt 1 is ignored.
  const a2 =
    present && a1.present && !a1.valid
      ? scoreAttempt(cli, dir, 2)
      : { n: 2, present: false, valid: false };
  const protocolViolations = [];
  if (present && !a1.present && existsSync(join(dir, "attempt-2.miraviz.json"))) {
    protocolViolations.push("attempt-2 without attempt-1");
  }
  if (present && existsSync(join(dir, "attempt-3.miraviz.json"))) {
    protocolViolations.push("attempt-3 exists");
  }
  const ignoredAttempt2 = a1.valid && existsSync(join(dir, "attempt-2.miraviz.json"));
  const protocolOk = protocolViolations.length === 0;
  const firstTryValid = a1.valid;
  const validWithinTwo = protocolOk && (a1.valid || a2.valid);
  const finalAttempt = !protocolOk ? null : a1.valid ? 1 : a2.valid ? 2 : null;
  const mismatches = [a1, a2].filter((a) => a.mismatch).length;

  const expectPanels = c.expect.panels;
  let spec = null;
  if (finalAttempt) spec = readJson(join(dir, `attempt-${finalAttempt}.miraviz.json`));
  const slots = spec
    ? matchPanels(expectPanels, spec.panels ?? [])
    : expectPanels.map(() => ({ intent: false, chart: false, got: null }));
  const intentMatched = slots.filter((s) => s.intent).length;
  const chartMatched = slots.filter((s) => s.chart).length;
  const actualPanels = spec?.panels?.length ?? 0;
  const panelCountOk = !spec || actualPanels <= expectPanels.length + 1;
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
    const errorCodes = [
      ...new Set(
        (r.json?.diagnostics ?? []).filter((d) => d.severity === "error").map((d) => d.code),
      ),
    ].sort();
    render = {
      attempted: true,
      ok: r.exit === 0 && r.json?.ok === true && formats.every((f) => got.has(f)),
      exit: r.exit,
      timedOut: r.timedOut,
      errorCodes,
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
    panelCountOk &&
    render.ok &&
    themeMatch !== false &&
    formatsDelivered !== false;
  return {
    id: c.id,
    mode: c.mode,
    signal: c.signal,
    difficulty: c.difficulty,
    attempted: a1.present || existsSync(join(dir, "attempt-2.miraviz.json")),
    attempts: [a1, a2].filter((a) => a.present),
    protocolViolations,
    ignoredAttempt2,
    mismatches,
    firstTryValid,
    validWithinTwo,
    finalAttempt,
    panels: {
      expected: expectPanels.length,
      actual: actualPanels,
      countOk: panelCountOk,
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
    mismatches: rows.reduce((a, r) => a + r.mismatches, 0),
    protocolViolations: rows.reduce((a, r) => a + r.protocolViolations.length, 0),
    panelCountFailures: count((r) => !r.panels.countOk),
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
    ...(report.partial ? [`**Partial run ${s.attempted}/${report.totalCases}**`, ""] : []),
    `- Cases: ${s.cases} (attempted: ${s.attempted})`,
    `- Valid on try 1: ${s.firstTryValidPct}%`,
    `- Valid on try 1 or 2: ${s.validWithinTwoPct}%`,
    `- Intent match: ${s.intentMatchPct}% of panels (${s.intentMatchCasesPct}% of cases)`,
    `- Chart match: ${s.chartMatchPct}% of panels (${s.chartMatchCasesPct}% of cases)`,
    `- Render ok: ${s.renderOkPct}%`,
    `- Pass (valid within 2, intent and chart match, panel count, render ok, requested formats delivered): ${s.passPct}%`,
    `- Recorded vs re-validated mismatches: ${s.mismatches}`,
    `- Protocol violations: ${s.protocolViolations}`,
    "",
    "| Case | Mode | Signal | Try 1 | Try 1-2 | Panels (actual/expected) | Intent | Chart | Render | Formats | Mismatch | Pass | Errors (try 1) |",
    "| ---- | ---- | ------ | ----- | ------- | ------------------------ | ------ | ----- | ------ | ------- | -------- | ---- | -------------- |",
  ];
  const yn = (b) => (b ? "yes" : "no");
  for (const r of report.cases) {
    const first = r.attempts[0]?.errorCodes?.join(" ") ?? "";
    const fmt = r.formatsDelivered === null ? "-" : yn(r.formatsDelivered);
    const viol = r.protocolViolations.length > 0 ? ` (${r.protocolViolations.join("; ")})` : "";
    lines.push(
      `| ${r.id} | ${r.mode} | ${r.signal} | ${yn(r.firstTryValid)} | ${yn(r.validWithinTwo)} | ${r.panels.actual}/${r.panels.expected} | ${r.panels.intentMatched}/${r.panels.expected} | ${r.panels.chartMatched}/${r.panels.expected} | ${yn(r.render.ok)} | ${fmt} | ${r.mismatches} | ${yn(r.pass)} | ${first}${viol} |`,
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
  const totalCases = loadCases(casesDir).length;
  const rows = loadCases(casesDir, only).map((c) => scoreCase(cli, outDir, c));
  const summary = summarise(rows);
  const partial = summary.attempted < totalCases;
  return { version: 1, partial, totalCases, summary, cases: rows };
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
    else if (a === "--force") o.force = true;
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
      const md = o.md ?? file.replace(/\.json$/, ".md");
      if (!o.force && (existsSync(file) || existsSync(md))) {
        throw new Error(`${file} or ${md} exists: pass --force to overwrite`);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
      writeFileSync(md, markdown(report));
      console.log(markdown(report));
    } else {
      throw new Error(
        "usage: skill-eval.mjs prepare|score [--cases d] [--out d] [--case id] [--report f] [--md f] [--cli f] [--force]",
      );
    }
  } catch (e) {
    console.error(`ERROR skill-eval: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
