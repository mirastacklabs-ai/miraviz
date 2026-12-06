// MT7 / M3: fetch -> render against containerised Prometheus and VictoriaMetrics (the `metrics` compose profile).
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SECRET,
  anchorS,
  cleanup,
  cli,
  enabled,
  iso,
  metricSpec,
  put,
  seeded,
  seededAt,
  sourcesFile,
  tempDir,
} from "./support.js";

interface Pt {
  labels: Record<string, string>;
  points: Array<[number, number | null]>;
}
const NOTE = "needs scripts/it.sh test metrics";
let cwd: string;

beforeAll(() => {
  if (!enabled) return;
  cwd = tempDir("fetch");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  const data = (source: string, expr: string) => ({ source, query: { expr } });
  const gauge = 'app_queue_depth{service="svc-07"}';
  const counter = 'http_requests_total{service="svc-03",code="200"}';
  const panel = (id: string, d: string) => ({
    id,
    title: id,
    intent: "trend",
    data: d,
    chart: "line",
    rationale: "r",
  });
  put(
    cwd,
    "prom.miraviz.json",
    metricSpec({
      data: { depth: data("prom", gauge), total: data("prom", counter) },
      panels: [
        panel("p-depth", "depth"),
        { ...panel("p-total", "total"), transform: [{ op: "rate" }] },
      ],
    }),
  );
  put(
    cwd,
    "vm.miraviz.json",
    metricSpec({
      data: { depth: data("vm", gauge), total: data("vm", counter) },
      panels: [
        panel("p-depth", "depth"),
        { ...panel("p-total", "total"), transform: [{ op: "rate" }] },
      ],
    }),
  );
});
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

function snapshot(spec: string, id: string): Pt[] {
  const file = join(cwd, ".miraviz/snapshots", spec.replace(/\.miraviz\.json$/, ""), `${id}.json`);
  expect(existsSync(file), file).toBe(true);
  const snap = JSON.parse(readFileSync(file, "utf8")) as {
    miravizSnapshot: number;
    data: { kind: string; series: Pt[] };
  };
  expect(snap.miravizSnapshot).toBe(1);
  expect(snap.data.kind).toBe("metric");
  return snap.data.series;
}

d(`fetch -> render, Prometheus and VictoriaMetrics (${NOTE})`, () => {
  it.each(["prom", "vm"])("%s: fetch writes snapshots, render needs no network", (name) => {
    const spec = `${name}.miraviz.json`;
    const f = cli(cwd, ["fetch", spec]);
    expect(f.code, f.out + f.err).toBe(0);
    expect(f.json["ok"]).toBe(true);
    // The snapshots hold the data, the source name and no secret.
    for (const id of ["depth", "total"]) {
      const text = readFileSync(join(cwd, ".miraviz/snapshots", name, `${id}.json`), "utf8");
      expect(text).not.toContain(SECRET);
      expect(text).toContain(`"source":"${name}"`);
      expect(text).not.toMatch(/http:\/\/127\.0\.0\.1/);
    }

    const out = join(cwd, `out-${name}`);
    // render works from the snapshots alone: with the sources file gone it has no endpoint to call (D-06).
    renameSync(join(cwd, "miraviz.sources.json"), join(cwd, "sources.off"));
    let r;
    try {
      r = cli(cwd, ["render", spec, "--html", "--svg", "--out", out]);
    } finally {
      renameSync(join(cwd, "sources.off"), join(cwd, "miraviz.sources.json"));
    }
    expect(r.code, r.out + r.err).toBe(0);
    expect(readdirSync(out).sort()).toEqual([`${name}.html`, `${name}.svg`]);
    const html = readFileSync(join(out, `${name}.html`), "utf8");
    expect(html).not.toContain(SECRET);
    // The embedded page data carries the seeded values.
    const dataText = /<script type="application\/json" id="miraviz-data">([\s\S]*?)<\/script>/.exec(
      html,
    )?.[1];
    expect(dataText).toBeDefined();
    const page = JSON.parse(dataText as string) as {
      panels: Record<string, { seriesData?: Array<Array<[number, number | null]>> }>;
    };
    const pts = page.panels["p-depth"]?.seriesData?.[0] ?? [];
    expect(pts.length).toBeGreaterThan(20);
    const depthSeed = seeded("app_queue_depth", { service: "svc-07" });
    for (const [t, v] of pts) expect(v).toBe(seededAt(depthSeed, t));
    expect(readFileSync(join(out, `${name}.svg`), "utf8")).not.toContain(SECRET);
  });

  it.each(["prom", "vm"])("%s: snapshot values equal the seeded data", (name) => {
    for (const [id, metric, labels] of [
      ["depth", "app_queue_depth", { service: "svc-07" }],
      ["total", "http_requests_total", { service: "svc-03", code: "200" }],
    ] as const) {
      const series = snapshot(`${name}.miraviz.json`, id);
      expect(series).toHaveLength(1);
      const s = series[0] as Pt;
      expect(s.labels["service"]).toBe(labels.service);
      const values = seeded(metric, labels);
      expect(s.points.length).toBeGreaterThan(20);
      for (const [t, v] of s.points) {
        expect(t).toBeGreaterThanOrEqual((anchorS - 3600) * 1000);
        expect(t).toBeLessThanOrEqual(anchorS * 1000);
        expect(v, `${id}@${iso(t / 1000)}`).toBe(seededAt(values, t));
      }
    }
    // The documented anchor value.
    const total = snapshot(`${name}.miraviz.json`, "total")[0] as Pt;
    const atAnchor = total.points.find(([t]) => t === anchorS * 1000);
    expect(atAnchor).toBeDefined();
    expect(atAnchor?.[1]).toBe(24919);
  });

  it("Prometheus and VictoriaMetrics return equivalent datasets for the same query", () => {
    for (const id of ["depth", "total"]) {
      const a = snapshot("prom.miraviz.json", id);
      const b = snapshot("vm.miraviz.json", id);
      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      const [pa, pb] = [a[0] as Pt, b[0] as Pt];
      expect(pa.labels["service"]).toBe(pb.labels["service"]);
      const mb = new Map(pb.points);
      // Same step grid: compare every shared timestamp (the two servers may differ by an edge point).
      const shared = pa.points.filter(([t]) => mb.has(t));
      expect(shared.length).toBeGreaterThan(20);
      expect(shared.length).toBeGreaterThanOrEqual(
        Math.min(pa.points.length, pb.points.length) - 2,
      );
      for (const [t, v] of shared) expect(mb.get(t)).toBe(v);
    }
  });

  it("the source can be overridden between same-type sources (--source)", () => {
    const f = cli(cwd, [
      "fetch",
      "prom.miraviz.json",
      "--data",
      "depth",
      "--source",
      "depth=vm-two",
    ]);
    expect(f.code, f.out + f.err).toBe(0);
    const file = join(cwd, ".miraviz/snapshots/prom/depth.json");
    const text = readFileSync(file, "utf8");
    expect(text).toContain('"source":"vm-two"');
    const series = (JSON.parse(text) as { data: { series: Pt[] } }).data.series;
    const values = seeded("app_queue_depth", { service: "svc-07" });
    expect(series[0]?.points.length).toBeGreaterThan(20);
    for (const [t, v] of series[0]?.points ?? []) expect(v).toBe(seededAt(values, t));
  });

  it("sources test reports ok for both backends", () => {
    for (const s of ["prom", "vm"]) {
      const r = cli(cwd, ["sources", "test", s]);
      expect(r.code, r.out + r.err).toBe(0);
      expect(r.json["ok"]).toBe(true);
      expect(r.out).not.toContain(SECRET);
    }
  });

  it("a query for a missing metric fetches an empty dataset (not an error)", () => {
    put(
      cwd,
      "empty.miraviz.json",
      metricSpec({
        data: { depth: { source: "prom", query: { expr: "no_such_metric_mt7" } } },
      }),
    );
    const f = cli(cwd, ["fetch", "empty.miraviz.json"]);
    expect(f.code, f.out + f.err).toBe(0);
    expect((f.json["entries"] as Array<{ count: number }>)[0]?.count).toBe(0);
    expect(f.out + f.err).not.toContain(SECRET);
  });
});
