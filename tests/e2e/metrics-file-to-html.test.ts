// MT7 / M1 E2E: Prometheus range result file -> spec -> validate -> render, through the built CLI bundle.
// The HTML must open offline (strict CSP, no network references) and put the time panels in the synced-zoom group.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CSP_SNAPSHOT } from "../../packages/core/src/index.js";

const bundle = resolve(__dirname, "../../plugin/bin/miraviz.mjs");
let cwd: string;

const T0 = 1_796_000_000;
const values = (base: number): Array<[number, string]> =>
  Array.from({ length: 40 }, (_, i): [number, string] => [
    T0 + i * 30,
    String(base + Math.round(10 * Math.sin(i / 4)) + i),
  ]);
const range = {
  status: "success",
  data: {
    resultType: "matrix",
    result: [
      { metric: { __name__: "app_queue_depth", service: "svc-01" }, values: values(50) },
      { metric: { __name__: "app_queue_depth", service: "svc-02" }, values: values(80) },
    ],
  },
};
const panel = (id: string, chart: string) => ({
  id,
  title: `Queue depth (${chart})`,
  intent: "trend",
  data: "depth",
  chart,
  rationale: "Gauge over time.",
});
const spec = {
  version: "1",
  title: "Queue depth",
  ask: "How deep are the queues?",
  data: { depth: { file: "depth.json" } },
  layout: { columns: 2 },
  panels: [panel("p-line", "line"), panel("p-area", "area")],
};

function cli(args: string[]): { code: number | null; json: Record<string, unknown> } {
  const r = spawnSync(process.execPath, [bundle, ...args, "--json"], { cwd, encoding: "utf8" });
  return { code: r.status, json: JSON.parse(r.stdout) as Record<string, unknown> };
}

beforeAll(() => {
  if (!existsSync(bundle))
    throw new Error(`bundle missing at ${bundle}: run 'scripts/dev.sh build'`);
  cwd = mkdtempSync(join(tmpdir(), "miraviz-mt7-file-"));
  writeFileSync(join(cwd, "depth.json"), JSON.stringify(range));
  writeFileSync(join(cwd, "queues.miraviz.json"), JSON.stringify(spec));
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

describe("file -> spec -> validate -> HTML (M1 E2E)", () => {
  it("validates, renders, and the page is offline with a synced zoom group", () => {
    const p = cli(["profile", "depth.json"]);
    expect(p.code).toBe(0);
    const v = cli(["validate", "queues.miraviz.json"]);
    expect(v.code, JSON.stringify(v.json)).toBe(0);
    expect(v.json["valid"]).toBe(true);
    expect(v.json["errorCount"]).toBe(0);

    const r = cli(["render", "queues.miraviz.json", "--html", "--out", "out"]);
    expect(r.code, JSON.stringify(r.json)).toBe(0);
    const html = readFileSync(join(cwd, "out", "queues.html"), "utf8");

    // Offline: the strict CSP, and no markup that loads a resource (script bodies are the inlined bundle: skipped).
    expect(
      html.includes(`<meta http-equiv="Content-Security-Policy" content="${CSP_SNAPSHOT}">`),
    ).toBe(true);
    expect(html.includes("connect-src")).toBe(false);
    const markup = html.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, "$1</script>");
    const bad = (re: RegExp): boolean => re.test(markup);
    expect(bad(/<(link|iframe|img|object|embed|video|audio|base|form)\b/i)).toBe(false);
    expect(bad(/<script[^>]*\ssrc=/i)).toBe(false);
    expect(bad(/\s(src|href|action|poster)=["']?(https?:)?\/\//i)).toBe(false);
    expect(bad(/@import|url\(\s*["']?(https?:)?\/\//i)).toBe(false);

    // Synced zoom: both panels are on the time axis and the bootstrap joins the mv-time group.
    const cfgText =
      /<script type="application\/json" id="miraviz-config">([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(cfgText).toBeDefined();
    const cfg = JSON.parse(cfgText as string) as {
      mode: string;
      panels: Array<{ id: string; timeAxis: boolean; widget: string }>;
    };
    expect(cfg.mode).toBe("snapshot");
    expect(cfg.panels.map((x) => [x.id, x.widget, x.timeAxis])).toEqual([
      ["p-line", "echarts", true],
      ["p-area", "echarts", true],
    ]);
    expect(html.includes("mv-time")).toBe(true);
    expect(/\.connect\(/.test(html)).toBe(true);
  });

  it("is byte-identical on a second render (determinism)", () => {
    const first = readFileSync(join(cwd, "out", "queues.html"));
    const r = cli(["render", "queues.miraviz.json", "--html", "--out", "out"]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(cwd, "out", "queues.html")).equals(first)).toBe(true);
  });
});
