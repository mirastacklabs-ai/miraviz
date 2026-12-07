// C1 (D-118): the gallery sources. At least 10 examples, within the size caps that X1 copies into plugin/examples/, snapshots
// from the four live signals, every chart family of M7, and every example renders to the same bytes twice.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const ROOT = resolve(__dirname, "..");
const EXAMPLES = join(ROOT, "examples");
const names = readdirSync(EXAMPLES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const dirBytes = (name: string): number =>
  walk(join(EXAMPLES, name)).reduce((a, f) => a + statSync(f).size, 0);

const specs = new Map(
  names.map((n) => [
    n,
    JSON.parse(readFileSync(join(EXAMPLES, n, "spec.miraviz.json"), "utf8")) as {
      theme?: string;
      layout?: { columns?: number };
      panels: Array<{ chart: string; intent: string }>;
    },
  ]),
);

describe("gallery sources (M7)", () => {
  it("has at least 10 examples, each with a spec and a README", () => {
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const n of names) {
      expect(existsSync(join(EXAMPLES, n, "spec.miraviz.json")), n).toBe(true);
      expect(existsSync(join(EXAMPLES, n, "README.md")), n).toBe(true);
    }
  });

  it("each example is <= 300 KB and examples/ is <= 2 MB in total", () => {
    for (const n of names) expect(dirBytes(n), n).toBeLessThanOrEqual(300 * 1024);
    expect(walk(EXAMPLES).reduce((a, f) => a + statSync(f).size, 0)).toBeLessThanOrEqual(
      2 * 1024 * 1024,
    );
  });

  it("has snapshots fetched from a live prometheus, loki, trace and pyroscope backend", () => {
    const connectors = new Set<string>();
    for (const n of names) {
      for (const f of walk(join(EXAMPLES, n, "data")).filter((x) => x.endsWith(".snapshot.json"))) {
        const s = JSON.parse(readFileSync(f, "utf8")) as {
          miravizSnapshot?: number;
          provenance?: { connector?: string; fetchedAt?: string };
        };
        expect(s.miravizSnapshot, f).toBe(1);
        connectors.add(s.provenance?.connector ?? "");
        expect(s.provenance?.fetchedAt, f).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/,
        );
        // Snapshots never carry credentials or endpoint URLs (contracts §7).
        expect(readFileSync(f, "utf8"), f).not.toMatch(
          /https?:\/\/|token|password|secret|\/(Users|home|private|tmp)\//i,
        );
      }
    }
    expect([...connectors].sort()).toEqual(["jaeger", "loki", "prometheus", "pyroscope"]);
  });

  it("covers every chart family, a multi-panel layout and the dark theme", () => {
    const charts = new Set([...specs.values()].flatMap((s) => s.panels.map((p) => p.chart)));
    for (const c of [
      "line",
      "area",
      "bar",
      "stat",
      "heatmap",
      "histogram",
      "boxplot",
      "line-dual-axis",
      "scatter",
      "table",
      "waterfall",
      "flamegraph",
    ])
      expect(charts.has(c), c).toBe(true);
    const intents = new Set([...specs.values()].flatMap((s) => s.panels.map((p) => p.intent)));
    for (const i of ["flame-diff", "trace-list", "log-volume", "log-table"])
      expect(intents.has(i), i).toBe(true);
    expect([...specs.values()].some((s) => (s.layout?.columns ?? 1) > 1)).toBe(true);
    expect([...specs.values()].some((s) => s.theme === "dark")).toBe(true);
  });
});

describe("gallery renders (no network, deterministic)", () => {
  let out: string;
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), "miraviz-c1-gallery-"));
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it.each(names)(
    "%s renders to identical bytes twice",
    async (name) => {
      const spec = join("examples", name, "spec.miraviz.json");
      const render = async (dir: string): Promise<string> => {
        let o = "";
        const code = await run(
          ["render", spec, "--html", "--out", dir, "--json"],
          { out: (s) => (o += s), err: (s) => (o += s) },
          { cwd: ROOT },
        );
        expect(code, o).toBe(0);
        return readFileSync(join(dir, "spec.html"), "utf8");
      };
      const a = await render(join(out, `${name}-a`));
      const b = await render(join(out, `${name}-b`));
      expect(a).toBe(b);
      expect(a.length).toBeGreaterThan(1000);
    },
    60_000,
  );
});
