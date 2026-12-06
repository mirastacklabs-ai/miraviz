// P5: determinism matrix. The built CLI renders every chart kind of every signal (metrics, logs, traces, profiles)
// to HTML, SVG and PNG in child processes that differ in TZ, LANG/LC_ALL, working directory and JSON key order.
// The bytes must be identical (plan §10.3).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expectGolden } from "./support/golden.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const launcher = resolve(HERE, "../plugin/bin/miraviz");
const bundle = resolve(HERE, "../plugin/bin/miraviz.mjs");
const SKILL = join(HERE, "fixtures/skill-visualize");

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Same value, every object's keys in reverse order (arrays keep their order). */
function reverseKeys(v: Json): Json {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v !== null && typeof v === "object") {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(v).reverse()) out[k] = reverseKeys(v[k] as Json);
    return out;
  }
  return v;
}

const panel = (id: string, intent: string, chart: string, data: string, extra: object = {}) => ({
  id,
  title: `P ${id}`,
  intent,
  data,
  chart,
  rationale: "r",
  ...extra,
});

// Chart kinds implemented on main: line, area, stat (ECharts); bar (log volume); table; waterfall; flamegraph.
// Add each further kind here when its task (M7a/M7b) lands.
const metricPanels = [
  panel("trend-line", "trend", "line", "rate"),
  panel("trend-area", "trend", "area", "rate"),
  panel("cmp-line", "comparison", "line", "err"),
  panel("stat", "single-value", "stat", "rate"),
  panel("stat-many", "single-value", "stat", "err"),
];
const logPanels = [
  panel("vol", "log-volume", "bar", "logs", { transform: [{ op: "group_by_level" }] }),
  panel("tbl", "log-table", "table", "logs"),
];
const tracePanels = [
  panel("wf", "trace-waterfall", "waterfall", "t"),
  panel("tl-scatter", "trace-list", "scatter", "t"),
  panel("tl-table", "trace-list", "table", "t"),
];
const profilePanels = [
  panel("flame", "flame", "flamegraph", "after"),
  panel("flame-diff", "flame-diff", "flamegraph", "after", {
    transform: [{ op: "diff", baseline: "before" }],
  }),
];

interface Case {
  name: string;
  data: Record<string, { file: string; metricType?: string }>;
  panels: object[];
  files: string[];
}
const CASES: Case[] = [
  {
    name: "metrics",
    data: {
      rate: { file: "request-rate.json" },
      err: { file: "errors.json", metricType: "gauge" },
    },
    panels: metricPanels,
    files: ["request-rate.json", "errors.json"],
  },
  {
    name: "logs",
    data: { logs: { file: "app-logs.ndjson" } },
    panels: logPanels,
    files: ["app-logs.ndjson"],
  },
  {
    name: "traces",
    data: { t: { file: "traces.json" } },
    panels: tracePanels,
    files: ["traces.json"],
  },
  {
    name: "profiles",
    data: { before: { file: "cpu-before.pprof" }, after: { file: "cpu-after.pprof" } },
    panels: profilePanels,
    files: ["cpu-before.pprof", "cpu-after.pprof"],
  },
];

interface Env {
  name: string;
  env: Record<string, string>;
  shuffle: boolean;
}
const ENVS: Env[] = [
  { name: "utc-C", env: { TZ: "UTC", LANG: "C", LC_ALL: "C" }, shuffle: false },
  {
    name: "kiritimati-tr",
    env: { TZ: "Pacific/Kiritimati", LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8" },
    shuffle: true,
  },
  {
    name: "stjohns-de",
    env: { TZ: "America/St_Johns", LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8" },
    shuffle: true,
  },
];

let root: string;
function stage(c: Case, e: Env): string {
  const dir = mkdtempSync(join(root, `${c.name}-${e.name}-`));
  for (const f of c.files) {
    const src = join(SKILL, f);
    if (e.shuffle && f.endsWith(".json")) {
      writeFileSync(
        join(dir, f),
        JSON.stringify(reverseKeys(JSON.parse(readFileSync(src, "utf8")))),
      );
    } else cpSync(src, join(dir, f));
  }
  const panels = e.shuffle ? (c.panels.map((p) => reverseKeys(p as Json)) as Json[]) : c.panels;
  const spec = {
    version: "1",
    title: `Determinism ${c.name}`,
    ask: "same bytes?",
    data: c.data,
    panels,
  };
  writeFileSync(join(dir, "s.miraviz.json"), JSON.stringify(spec));
  return dir;
}

function render(dir: string, e: Env, theme: string): Record<string, string> {
  const out = join(dir, "out");
  const r = spawnSync(
    launcher,
    [
      "render",
      "s.miraviz.json",
      "--html",
      "--svg",
      "--png",
      "--theme",
      theme,
      "--out",
      out,
      "--json",
    ],
    { cwd: dir, encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: dir, ...e.env } },
  );
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  const hashes: Record<string, string> = {};
  for (const f of readdirSync(out).sort()) {
    hashes[f] = createHash("sha256")
      .update(readFileSync(join(out, f)))
      .digest("hex");
  }
  return hashes;
}

/** `<file> <sha256>` lines for the SVG and PNG outputs. */
const hashLines = (h: Record<string, string>): string =>
  Object.entries(h)
    .filter(([f]) => !f.endsWith(".html"))
    .map(([f, d]) => `${f} ${d}\n`)
    .join("");

beforeAll(() => {
  if (!existsSync(bundle))
    throw new Error(`bundle missing at ${bundle}: run 'scripts/dev.sh build' first`);
  root = mkdtempSync(join(tmpdir(), "miraviz-determinism-"));
  mkdirSync(root, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("determinism matrix: TZ, LANG, cwd and JSON key order do not change a byte", () => {
  for (const c of CASES) {
    for (const theme of ["light", "dark"]) {
      it(`${c.name} (${theme}): html, svg and png are identical in ${ENVS.length} environments`, () => {
        const runs = ENVS.map((e) => render(stage(c, e), e, theme));
        const first = runs[0] as Record<string, string>;
        expect(Object.keys(first).sort()).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/\.html$/),
            expect.stringMatching(/\.svg$/),
            expect.stringMatching(/\.png$/),
          ]),
        );
        for (const r of runs.slice(1)) expect(r).toEqual(first);
        // SVG and PNG hashes are pinned (the HTML embeds the CLI version, which changes per release).
        expectGolden(`determinism/${c.name}-${theme}.sha256`, hashLines(first));
      }, 120_000);
    }
  }
});
