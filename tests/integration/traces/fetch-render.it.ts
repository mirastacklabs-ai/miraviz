// TR5 / M5: fetch -> snapshot -> render against containerised Jaeger (2.15.1 and 2.23), VictoriaTraces, Tempo and Zipkin
// (the `traces` compose profile). Values are asserted against the seeded traces (seed/common.mjs), never against "any".
import { readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKENDS,
  BIG,
  SECRET,
  TRACES,
  cleanup,
  cli,
  enabled,
  endpoints,
  errorsOf,
  expectSpansMatchSeed,
  pageData,
  put,
  readSnapshot,
  rootOf,
  seedName,
  servicesOf,
  sourcesFile,
  tableRows,
  tempDir,
  waitSeeded,
  traceSpec,
  type Table,
  type Wf,
} from "./support.js";
import { BIG_TRACE_SPANS, N_TRACES, type SeedSpan } from "../seed/common.mjs";

const NOTE = "needs scripts/it.sh test traces";
let cwd: string;

beforeAll(async () => {
  if (!enabled) return;
  await waitSeeded();
  cwd = tempDir("traces");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  for (const b of BACKENDS) {
    put(cwd, `${b.name}.miraviz.json`, traceSpec({ source: b.name, search: b.search }));
  }
});
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

d(`fetch -> render, every trace backend (${NOTE})`, () => {
  it("the seed has the documented shape (guards against an empty or wrong seed)", () => {
    expect(TRACES).toHaveLength(N_TRACES);
    expect(BIG.spans).toHaveLength(BIG_TRACE_SPANS);
    expect(rootOf(BIG).name).toBe("GET /checkout");
    expect(rootOf(BIG).service).toBe("svc-00");
    expect(rootOf(BIG).dur).toBe(900_000);
    expect(TRACES.filter((t) => errorsOf(t) > 0)).toHaveLength(5);
  });

  it.each(BACKENDS.map((b) => [b.name, b] as const))(
    "%s: fetch writes seeded snapshots (search = 50 traces, by id = the 1000-span trace)",
    (name, b) => {
      const spec = `${name}.miraviz.json`;
      const f = cli(cwd, ["fetch", spec]);
      expect(f.code, f.out + f.err).toBe(0);
      expect(f.json["ok"]).toBe(true);
      expect(f.out + f.err).not.toContain(SECRET);

      const search = readSnapshot(cwd, spec, "search");
      expect(search.snap.provenance.source).toBe(name);
      expect(search.snap.provenance.connector).toBe(b.type);
      expect(search.snap.provenance.query).toEqual(b.search);
      // The wire format shows which API the connector picked (D-16): OTLP JSON for v3 / Tempo, jaeger for legacy.
      expect(search.snap.provenance.format).toBe(b.format);
      expect(search.snap.data.truncation.truncated).toBe(false);
      expectSpansMatchSeed(search.snap.data.spans, TRACES, `${name} search`, b.lowerNames);
      // Snapshots hold no secret and no endpoint.
      expect(search.text).not.toContain(SECRET);
      expect(search.text).not.toMatch(/http:\/\/127\.0\.0\.1/);

      const byId = readSnapshot(cwd, spec, "byid");
      expect(byId.snap.provenance.format).toBe(b.format);
      expect(byId.snap.data.spans).toHaveLength(BIG_TRACE_SPANS);
      expectSpansMatchSeed(byId.snap.data.spans, [BIG], `${name} by id`, b.lowerNames);
    },
  );

  it.each(BACKENDS.map((b) => [b.name, b] as const))(
    "%s: render needs no network (sources file removed): waterfall, trace list, values",
    (name, b) => {
      const nm = (n: string): string => seedName(b, n);
      const spec = `${name}.miraviz.json`;
      const out = join(cwd, `out-${name}`);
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
      const svg = readFileSync(join(out, `${name}.svg`), "utf8");
      for (const text of [html, svg]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toMatch(/http:\/\/127\.0\.0\.1/);
      }
      const page = pageData(html);

      // Waterfall of the search: the longest trace (the seeded 1000-span, 900 ms one), "1 of 50".
      const wf = page.panels["p-wf"]?.widget as Wf;
      expect(wf.traceId).toBe(BIG.traceId);
      expect(wf.traceCount).toBe(N_TRACES);
      expect(wf.spans).toHaveLength(BIG_TRACE_SPANS);
      expect(wf.durationUs).toBe(900_000);
      expect(wf.services).toEqual(servicesOf(BIG));
      const root = wf.spans[0] as Wf["spans"][number];
      expect(root).toMatchObject({ parent: -1, depth: 0, name: nm("GET /checkout"), startUs: 0 });
      expect(wf.services[root.service]).toBe("svc-00");
      expect(root.durationUs).toBe(900_000);
      expect(page.panels["p-wf"]?.notices.join(" ")).toContain(`1 of ${N_TRACES}`);
      // Every waterfall span is a seeded span of that trace.
      const seeded = new Map(BIG.spans.map((s) => [s.spanId, s]));
      for (const s of wf.spans) {
        const e = seeded.get(s.id);
        expect(e, s.id).toBeDefined();
        expect({ name: s.name, service: wf.services[s.service], dur: s.durationUs }).toEqual({
          name: nm(e?.name ?? ""),
          service: e?.service,
          dur: e?.dur,
        });
      }

      // Waterfall by id.
      const wfId = page.panels["p-id"]?.widget as Wf;
      expect(wfId.traceId).toBe(BIG.traceId);
      expect(wfId.traceCount).toBe(1);
      expect(wfId.spans).toHaveLength(BIG_TRACE_SPANS);
      expect(wfId.spans.map((s) => s.id)).toEqual(wf.spans.map((s) => s.id));

      // Trace list: one row per seeded trace, with its root, duration, span and error counts.
      const rows = tableRows(page.panels["p-list"]?.widget as Table);
      expect(rows).toHaveLength(N_TRACES);
      const byTrace = new Map(rows.map((x) => [x["traceId"], x]));
      for (const t of TRACES) {
        const row = byTrace.get(t.traceId);
        expect(row, t.traceId).toBeDefined();
        expect(row).toMatchObject({
          service: "svc-00",
          root: nm("GET /checkout"),
          duration: rootOf(t).dur / 1000,
          spans: t.spans.length,
          errors: errorsOf(t),
        });
      }
      // The scatter option carries one point per trace.
      const sc = page.panels["p-scatter"]?.seriesData;
      expect(sc?.[0]).toHaveLength(N_TRACES);
    },
  );

  it("sources test reports ok for every backend and leaks nothing", () => {
    for (const b of BACKENDS) {
      const r = cli(cwd, ["sources", "test", b.name]);
      expect(r.code, `${b.name}: ${r.out}${r.err}`).toBe(0);
      expect(r.json["ok"]).toBe(true);
      expect(r.out + r.err).not.toContain(SECRET);
    }
  });

  it("a search for an unknown service fetches an empty dataset (not an error)", () => {
    put(
      cwd,
      "none.miraviz.json",
      traceSpec({ source: "jaeger-current", search: { service: "no-such-service", limit: 10 } }),
    );
    const f = cli(cwd, ["fetch", "none.miraviz.json", "--data", "search"]);
    expect(f.code, f.out + f.err).toBe(0);
    expect(readSnapshot(cwd, "none.miraviz.json", "search").snap.data.spans).toEqual([]);
  });
});

d(`jaeger connector API selection and filters (D-16, D-77) (${NOTE})`, () => {
  it("Jaeger 2.23 answers 404 on the legacy API and 200 on /api/v3 (why the connector must probe)", async () => {
    const base = endpoints()["jaeger-current"];
    expect((await fetch(`${base}/api/services`)).status).toBe(404);
    const v3 = await fetch(`${base}/api/v3/services`);
    expect(v3.status).toBe(200);
    expect(((await v3.json()) as { services: string[] }).services).toContain("svc-00");
  });

  it("VictoriaTraces answers 400 on /api/v3 (so the connector picks the legacy API, D-112)", async () => {
    const base = endpoints().victoriatraces;
    const v3 = await fetch(`${base}/select/jaeger/api/v3/services`);
    expect(v3.status).toBe(400);
    expect(await v3.text()).toContain("unsupported path");
    const legacy = await fetch(`${base}/select/jaeger/api/services`);
    expect(((await legacy.json()) as { data: string[] }).data).toContain("svc-00");
  });

  // query.attributes (v3, D-77) and tags (legacy) carry the JSON map the connector builds. Jaeger applies service and
  // tags to the SAME span, so the expected traces are those with a matching span of svc-00. Jaeger 2.15.1's /api/v3
  // ignores query.attributes (it returns all 50 traces), so the v3 filter is verified on 2.23 only.
  const tagCases = [
    { tags: { error: "true" }, pred: (s: SeedSpan) => s.error },
    { tags: { "it.depth": "6" }, pred: (s: SeedSpan) => s.depth === 6 },
  ];
  it.each((["jaeger-current", "vt"] as const).flatMap((n) => tagCases.map((c) => [n, c] as const)))(
    "%s: tags filter returns exactly the seeded traces with a matching svc-00 span",
    (name, c) => {
      const want = TRACES.filter((t) => t.spans.some((s) => s.service === "svc-00" && c.pred(s)));
      expect(want.length).toBeGreaterThan(0);
      expect(want.length).toBeLessThan(TRACES.length);
      const file = `tags-${name}-${Object.keys(c.tags).join("")}.miraviz.json`;
      put(
        cwd,
        file,
        traceSpec({ source: name, search: { service: "svc-00", tags: c.tags, limit: 100 } }),
      );
      const f = cli(cwd, ["fetch", file, "--data", "search"]);
      expect(f.code, f.out + f.err).toBe(0);
      const { snap } = readSnapshot(cwd, file, "search");
      expect(new Set(snap.data.spans.map((s) => s.traceId))).toEqual(
        new Set(want.map((t) => t.traceId)),
      );
      // Whole traces come back, not only the matching spans.
      expectSpansMatchSeed(snap.data.spans, want, `${name} tags`);
    },
  );

  it.each([["jaeger"], ["jaeger-current"], ["vt"]])(
    "%s: `minDuration` 300ms returns exactly the seeded traces at least that long",
    (name) => {
      const want = TRACES.filter((t) => rootOf(t).dur >= 300_000);
      expect(want.length).toBeGreaterThan(0);
      expect(want.length).toBeLessThan(TRACES.length);
      put(
        cwd,
        `dur-${name}.miraviz.json`,
        traceSpec({
          source: name,
          search: { service: "svc-00", minDuration: "300ms", limit: 100 },
        }),
      );
      const f = cli(cwd, ["fetch", `dur-${name}.miraviz.json`, "--data", "search"]);
      expect(f.code, f.out + f.err).toBe(0);
      const { snap } = readSnapshot(cwd, `dur-${name}.miraviz.json`, "search");
      expect(new Set(snap.data.spans.map((s) => s.traceId))).toEqual(
        new Set(want.map((t) => t.traceId)),
      );
    },
  );

  it("the legacy Jaeger JSON of Jaeger 2.15.1 (/api/traces/<id>) renders as a file, equal to the seed", async () => {
    const base = endpoints().jaeger;
    const res = await fetch(`${base}/api/traces/${BIG.traceId}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    put(cwd, "legacy-jaeger.json", body);
    put(cwd, "legacy.miraviz.json", {
      version: "1",
      title: "Legacy Jaeger JSON",
      ask: "Does the legacy document parse?",
      data: { t: { file: "legacy-jaeger.json" } },
      panels: [
        {
          id: "p",
          title: "p",
          intent: "trace-waterfall",
          data: "t",
          chart: "waterfall",
          rationale: "r",
        },
      ],
    });
    const out = join(cwd, "out-legacy");
    const r = cli(cwd, ["render", "legacy.miraviz.json", "--html", "--out", out]);
    expect(r.code, r.out + r.err).toBe(0);
    const wf = pageData(readFileSync(join(out, "legacy.html"), "utf8")).panels["p"]?.widget as Wf;
    expect(wf.traceId).toBe(BIG.traceId);
    expect(wf.spans).toHaveLength(BIG_TRACE_SPANS);
    expect(wf.durationUs).toBe(900_000);
    expect(wf.spans[0]?.name).toBe("GET /checkout");
  });

  it("zipkin refuses `tags`, which it cannot map, with F_QUERY (no silent drop)", () => {
    put(
      cwd,
      "zip-tags.miraviz.json",
      traceSpec({
        source: "zipkin",
        search: { serviceName: "svc-00", limit: 10 },
      }),
    );
    // Zipkin's query shape has no `tags`: the spec is rejected before any request is made.
    const bad = JSON.parse(readFileSync(join(cwd, "zip-tags.miraviz.json"), "utf8")) as {
      data: { search: { query: Record<string, unknown> } };
    };
    bad.data.search.query["tags"] = { error: "true" };
    put(cwd, "zip-tags.miraviz.json", bad);
    const f = cli(cwd, ["fetch", "zip-tags.miraviz.json", "--data", "search"]);
    expect(f.code, f.out + f.err).not.toBe(0);
    expect(f.out + f.err).toMatch(/E_QUERY_SHAPE|F_QUERY/);
  });
});
