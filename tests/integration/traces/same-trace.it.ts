// TR5 / M5 acceptance: "the same trace via Jaeger and VictoriaTraces renders identically".
// Both sources get the SAME name ("backend") in separate working directories, so that the only difference between the
// two runs is which server answered (and, by D-16, which Jaeger API: current Jaeger = v3 OTLP, VictoriaTraces = legacy).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKENDS,
  BIG,
  cleanup,
  cli,
  enabled,
  pageData,
  put,
  readSnapshot,
  sourcesFile,
  tempDir,
  waitSeeded,
  traceSpec,
  type Wf,
} from "./support.js";
import { BIG_TRACE_SPANS } from "../seed/common.mjs";

interface Run {
  html: string;
  svg: string;
  waterfall: Wf;
  spanKeys: string[];
}
const dirs: string[] = [];
const runs = new Map<string, Run>();

function render(backend: string): Run {
  const b = BACKENDS.find((x) => x.name === backend);
  if (b === undefined) throw new Error(backend);
  const cwd = tempDir(`same-${backend}`);
  dirs.push(cwd);
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile({ name: backend, as: "backend" }));
  // The by-id entry only: the same trace, asked for by its id.
  const spec = traceSpec({ source: "backend", search: b.search }) as {
    data: Record<string, unknown>;
    panels: Array<{ id: string }>;
  };
  put(cwd, "same.miraviz.json", {
    ...spec,
    data: { byid: spec.data["byid"] },
    panels: spec.panels.filter((p) => p.id === "p-id"),
  });
  const f = cli(cwd, ["fetch", "same.miraviz.json", "--data", "byid"]);
  expect(f.code, f.out + f.err).toBe(0);
  const r = cli(cwd, ["render", "same.miraviz.json", "--html", "--svg", "--out", "out"]);
  expect(r.code, r.out + r.err).toBe(0);
  const html = readFileSync(join(cwd, "out/same.html"), "utf8");
  const svg = readFileSync(join(cwd, "out/same.svg"), "utf8");
  const { snap } = readSnapshot(cwd, "same.miraviz.json", "byid");
  return {
    html,
    svg,
    waterfall: pageData(html).panels["p-id"]?.widget as Wf,
    spanKeys: snap.data.spans.map((s) => `${s.traceId}/${s.spanId}`).sort(),
  };
}

beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded();
  for (const name of ["jaeger", "jaeger-current", "vt"]) runs.set(name, render(name));
});
afterAll(() => {
  for (const d of dirs) cleanup(d);
});

const d = describe.skipIf(!enabled);

d("same trace via Jaeger and VictoriaTraces (needs scripts/it.sh test traces)", () => {
  it("each run rendered the full seeded 1000-span trace (not an empty page)", () => {
    for (const [name, run] of runs) {
      expect(run.waterfall.traceId, name).toBe(BIG.traceId);
      expect(run.waterfall.spans, name).toHaveLength(BIG_TRACE_SPANS);
      expect(run.spanKeys, name).toHaveLength(BIG_TRACE_SPANS);
      expect(run.svg, name).toContain("GET /checkout");
    }
  });

  // Same trace, three servers, two wire formats (Jaeger v3 = OTLP JSON; VictoriaTraces = legacy Jaeger JSON). The adapters
  // normalise scope/kind and status so the pages are byte-identical (D-114). The snapshot model differs only in the OTLP
  // OK status, which legacy JSON cannot express; the waterfall shows it as `unset` (checked on the payload too).
  it.each([["jaeger"], ["jaeger-current"]])(
    "Jaeger (%s, v3 API) and VictoriaTraces (legacy API) render a byte-identical HTML page and SVG",
    (jaeger) => {
      const a = runs.get(jaeger) as Run;
      const b = runs.get("vt") as Run;
      expect(a.spanKeys).toEqual(b.spanKeys);
      expect(a.waterfall).toEqual(b.waterfall);
      expect(a.svg === b.svg).toBe(true);
      expect(a.html === b.html).toBe(true);
    },
  );

  it("the shared waterfall carries the normalised attributes and no error", () => {
    const wf = (runs.get("vt") as Run).waterfall;
    expect(wf.spans.every((x) => x.status === "unset")).toBe(true);
    const root = wf.spans[0] as Wf["spans"][number];
    expect(root.attrs).toContainEqual(["span.kind", "server"]);
    expect(root.attrs).toContainEqual(["otel.scope.name", "miraviz-it"]);
    for (const x of wf.spans) {
      const keys = x.attrs.map(([k]) => k);
      expect(new Set(keys).size, x.id).toBe(keys.length);
    }
  });

  it("Jaeger 2.15.1 and Jaeger 2.23 (both v3) render a byte-identical HTML page and SVG", () => {
    const a = runs.get("jaeger") as Run;
    const b = runs.get("jaeger-current") as Run;
    expect(a.html === b.html).toBe(true);
    expect(a.svg === b.svg).toBe(true);
  });
});
