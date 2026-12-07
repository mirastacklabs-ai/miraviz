// TR5 integration helpers for the `traces` profile: sources file, seeded expectations, snapshot / page readers.
// Reuses the shared MT7 harness (tests/integration/support.ts: CLI runner, live server driver, HTTP helper, temp dirs).
// Runs only through `scripts/it.sh test traces` (MIRAVIZ_IT=1, IT_ANCHOR, IT_ENDPOINTS from the script).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import {
  BIG_TRACE_INDEX,
  BIG_TRACE_SPANS,
  N_TRACES,
  buildTraces,
  type SeedTrace,
} from "../seed/common.mjs";
import { anchorS, endpoints as sharedEndpoints, iso } from "../support.js";

export {
  SECRET,
  anchorS,
  cleanup,
  cli,
  enabled,
  http,
  iso,
  put,
  startLive,
  tempDir,
  type Live,
  type Res,
} from "../support.js";

export interface Endpoints {
  jaeger: string;
  "jaeger-current": string;
  victoriatraces: string;
  tempo: string;
  zipkin: string;
}
export const endpoints = (): Endpoints => sharedEndpoints<Endpoints & Record<string, string>>();

export type Wire = "otlp-traces" | "jaeger" | "zipkin-v2";
export interface Backend {
  /** Source name in the sources file and prefix of the spec file. */
  name: string;
  type: "jaeger" | "tempo" | "zipkin";
  url: (e: Endpoints) => string;
  search: Record<string, unknown>;
  /** Wire format the adapter must have parsed: tells which Jaeger API the connector picked (D-16). */
  format: Wire;
  /** Zipkin lower-cases span names on ingest; every other backend keeps them. */
  lowerNames?: boolean;
}
const SERVICE = "svc-00";
export const BACKENDS: Backend[] = [
  // Jaeger 2.15.1 serves both APIs; the connector picks v3 (OTLP JSON) for it.
  {
    name: "jaeger",
    type: "jaeger",
    url: (e) => e.jaeger,
    search: { service: SERVICE, limit: 100 },
    format: "otlp-traces",
  },
  // Jaeger 2.23 serves /api/v3 only.
  {
    name: "jaeger-current",
    type: "jaeger",
    url: (e) => e["jaeger-current"],
    search: { service: SERVICE, limit: 100 },
    format: "otlp-traces",
  },
  // VictoriaTraces: the legacy Jaeger API under /select/jaeger (D-07).
  {
    name: "vt",
    type: "jaeger",
    url: (e) => `${e.victoriatraces}/select/jaeger`,
    search: { service: SERVICE, limit: 100 },
    format: "jaeger",
  },
  {
    name: "tempo",
    type: "tempo",
    url: (e) => e.tempo,
    search: { traceql: `{ resource.service.name = "${SERVICE}" }`, limit: 100 },
    format: "otlp-traces",
  },
  {
    name: "zipkin",
    type: "zipkin",
    url: (e) => e.zipkin,
    search: { serviceName: SERVICE, limit: 100 },
    format: "zipkin-v2",
    lowerNames: true,
  },
];

/** A dummy bearer credential on every source: the stack has no auth, so it must never be echoed anywhere. */
const auth = { type: "bearer", tokenEnv: "MIRAVIZ_IT_TOKEN" } as const;
export function sourcesFile(only?: { name: string; as: string }): unknown {
  const e = endpoints();
  const sources: Record<string, unknown> = {};
  for (const b of BACKENDS) {
    if (only !== undefined && b.name !== only.name) continue;
    sources[only?.as ?? b.name] = { type: b.type, url: b.url(e), auth };
  }
  // Nothing listens on port 1.
  if (only === undefined) sources["dead"] = { type: "jaeger", url: "http://127.0.0.1:1", auth };
  return { sources };
}

export const TRACES: SeedTrace[] = buildTraces();
export const BIG = TRACES[BIG_TRACE_INDEX] as SeedTrace;
export const FROM_S = anchorS - 3600;
export const TO_S = anchorS + 600;
/** A window that ends before the first seeded trace (anchor - 600 s): no backend may return a trace for it. */
export const EMPTY_FROM_S = anchorS - 7200;
export const EMPTY_TO_S = anchorS - 3600;
/** Traces start at anchor - 600 s + i * 10 s: a window opening at anchor - 305 s keeps traces 30..49 and no others. */
export const NARROW_FROM_S = anchorS - 305;
export const NARROW_COUNT = 20;
export const NARROW_IDS = new Set(TRACES.slice(30).map((t) => t.traceId));

export const seedName = (b: { lowerNames?: boolean }, n: string): string =>
  b.lowerNames === true ? n.toLowerCase() : n;
export const rootOf = (t: SeedTrace) => t.spans[0] as SeedTrace["spans"][number];
export const errorsOf = (t: SeedTrace): number => t.spans.filter((s) => s.error).length;
export const servicesOf = (t: SeedTrace): string[] =>
  [...new Set(t.spans.map((s) => s.service))].sort();
export const ERROR_TRACE_IDS = new Set(TRACES.filter((t) => errorsOf(t) > 0).map((t) => t.traceId));

export interface SpecOptions {
  source: string;
  search: Record<string, unknown>;
  fromS?: number;
  toS?: number;
}
/** Spec with a search entry (trace list + longest-trace waterfall) and a by-id entry (waterfall of the 1000-span trace). */
export function traceSpec(o: SpecOptions): Record<string, unknown> {
  const panel = (id: string, data: string, intent: string, chart: string) => ({
    id,
    title: id,
    intent,
    data,
    chart,
    rationale: "Seeded trace.",
  });
  return {
    version: "1",
    title: "Seeded traces",
    ask: "Which trace is the slowest?",
    time: { from: iso(o.fromS ?? FROM_S), to: iso(o.toS ?? TO_S) },
    data: {
      search: { source: o.source, query: o.search },
      byid: { source: o.source, query: { traceId: BIG.traceId } },
    },
    panels: [
      panel("p-wf", "search", "trace-waterfall", "waterfall"),
      panel("p-list", "search", "trace-list", "table"),
      panel("p-scatter", "search", "trace-list", "scatter"),
      panel("p-id", "byid", "trace-waterfall", "waterfall"),
    ],
  };
}

// ---- readers
export interface SnapSpan {
  traceId: string;
  spanId: string;
  parentId?: string;
  name: string;
  service: string;
  startNs: string;
  endNs: string;
  status: string;
  attrs: Record<string, unknown>;
}
export interface Snap {
  miravizSnapshot: number;
  provenance: {
    source: string;
    connector: string;
    format: string;
    query: Record<string, unknown>;
    range: { fromMs: number; toMs: number } | null;
  };
  data: { kind: string; spans: SnapSpan[]; truncation: { truncated: boolean } };
}
export function readSnapshot(cwd: string, spec: string, id: string): { text: string; snap: Snap } {
  const file = join(cwd, ".miraviz/snapshots", spec.replace(/\.miraviz\.json$/, ""), `${id}.json`);
  expect(existsSync(file), file).toBe(true);
  const text = readFileSync(file, "utf8");
  const snap = JSON.parse(text) as Snap;
  expect(snap.miravizSnapshot).toBe(1);
  expect(snap.data.kind).toBe("trace");
  return { text, snap };
}

export interface Wf {
  traceId: string;
  start: string;
  durationUs: number;
  traceCount: number;
  services: string[];
  spans: Array<{
    id: string;
    parent: number;
    depth: number;
    name: string;
    service: number;
    startUs: number;
    durationUs: number;
    status: string;
    critical: boolean;
    attrs: Array<[string, string]>;
  }>;
}
export interface Table {
  columns: Array<{ key: string; dict?: string[] }>;
  rows: Array<Array<string | number | null>>;
  totalRows: number;
}
export interface PagePanel {
  widget?: Wf | Table;
  seriesData?: unknown[][];
  notices: string[];
  truncation: { truncated: boolean };
}
export function pageData(html: string): { panels: Record<string, PagePanel> } {
  const m = /<script type="application\/json" id="miraviz-data">([\s\S]*?)<\/script>/.exec(html);
  expect(m, "miraviz-data script").not.toBeNull();
  return JSON.parse(m?.[1] as string) as { panels: Record<string, PagePanel> };
}

/** Table rows as objects keyed by column, dictionary cells resolved. */
export function tableRows(t: Table): Array<Record<string, string | number | null>> {
  return t.rows.map((r) => {
    const o: Record<string, string | number | null> = {};
    t.columns.forEach((c, i) => {
      const v = r[i] ?? null;
      o[c.key] = c.dict !== undefined && typeof v === "number" ? (c.dict[v] as string) : v;
    });
    return o;
  });
}

/** Asserts a span set (every trace, every span) equals the seeded traces: ids, parents, names, services, times. */
export function expectSpansMatchSeed(
  spans: SnapSpan[],
  traces: SeedTrace[],
  label: string,
  lowerNames = false,
): void {
  const want = traces.reduce((n, t) => n + t.spans.length, 0);
  expect(want, "seed has spans").toBeGreaterThan(0);
  expect(spans.length, `${label}: span count`).toBe(want);
  const got = new Map(spans.map((s) => [`${s.traceId}/${s.spanId}`, s]));
  expect(got.size, `${label}: distinct spans`).toBe(want);
  for (const t of traces) {
    for (const e of t.spans) {
      const s = got.get(`${t.traceId}/${e.spanId}`);
      expect(s, `${label}: span ${t.traceId}/${e.spanId}`).toBeDefined();
      const x = s as SnapSpan;
      expect(
        {
          parent: x.parentId ?? "",
          name: x.name,
          service: x.service,
          startNs: x.startNs,
          durNs: (BigInt(x.endNs) - BigInt(x.startNs)).toString(),
          error: x.status === "error",
        },
        `${label}: ${t.traceId}/${e.spanId}`,
      ).toEqual({
        parent: e.parentSpanId,
        name: lowerNames ? e.name.toLowerCase() : e.name,
        service: e.service,
        startNs: (BigInt(e.start) * 1000n).toString(),
        durNs: (BigInt(e.dur) * 1000n).toString(),
        error: e.error,
      });
    }
  }
}

// ---- readiness
const READY_MS = 90_000;
const REQ_MS = 5_000;
const TRACE_ID_RE = /"trace_?[iI]d"\s*:\s*"([0-9a-fA-F]{32})"/g;
const distinctIds = (text: string): number =>
  new Set([...text.matchAll(TRACE_ID_RE)].map((m) => m[1])).size;
const spansOf = (text: string, id: string): number => text.split(id).length - 1;

async function get(url: string): Promise<{ status: number; text: string }> {
  const r = await fetch(url, { signal: AbortSignal.timeout(REQ_MS) });
  return { status: r.status, text: await r.text() };
}

/** What a backend holds right now: spans of the 1000-span trace by id, and traces found by the search. */
async function observe(b: Backend): Promise<{ byId: number; traces: number }> {
  const base = b.url(endpoints());
  const id = BIG.traceId;
  const iso_ = (sec: number): string => new Date(sec * 1000).toISOString();
  if (b.name === "jaeger" || b.name === "jaeger-current") {
    const q = new URLSearchParams({
      "query.service_name": SERVICE,
      "query.num_traces": "100",
      "query.start_time_min": iso_(FROM_S),
      "query.start_time_max": iso_(TO_S),
    });
    const [one, many] = await Promise.all([
      get(`${base}/api/v3/traces/${id}`),
      get(`${base}/api/v3/traces?${q}`),
    ]);
    return {
      byId: one.status === 200 ? spansOf(one.text, id) : 0,
      traces: many.status === 200 ? distinctIds(many.text) : 0,
    };
  }
  if (b.name === "vt") {
    const q = new URLSearchParams({
      service: SERVICE,
      limit: "100",
      start: String(FROM_S * 1_000_000),
      end: String(TO_S * 1_000_000),
    });
    const [one, many] = await Promise.all([
      get(`${base}/api/traces/${id}`),
      get(`${base}/api/traces?${q}`),
    ]);
    return {
      byId: one.status === 200 ? spansOf(one.text, id) : 0,
      traces:
        many.status === 200
          ? ((JSON.parse(many.text) as { data?: unknown[] }).data ?? []).length
          : 0,
    };
  }
  if (b.name === "tempo") {
    const q = new URLSearchParams({
      q: `{ resource.service.name = "${SERVICE}" }`,
      limit: "100",
      start: String(FROM_S),
      end: String(TO_S),
    });
    const [one, many] = await Promise.all([
      get(`${base}/api/traces/${id}`),
      get(`${base}/api/search?${q}`),
    ]);
    const sp = one.status === 200 ? one.text.split('"spanId"').length - 1 : 0;
    return {
      byId: sp,
      traces:
        many.status === 200
          ? ((JSON.parse(many.text) as { traces?: unknown[] }).traces ?? []).length
          : 0,
    };
  }
  const q = new URLSearchParams({
    serviceName: SERVICE,
    limit: "100",
    endTs: String(TO_S * 1000),
    lookback: String((TO_S - FROM_S) * 1000),
  });
  const [one, many] = await Promise.all([
    get(`${base}/api/v2/trace/${id}`),
    get(`${base}/api/v2/traces?${q}`),
  ]);
  return {
    byId: one.status === 200 ? (JSON.parse(one.text) as unknown[]).length : 0,
    traces: many.status === 200 ? (JSON.parse(many.text) as unknown[]).length : 0,
  };
}

/** Right after `seed`, VictoriaTraces and Tempo (and Jaeger's store) still index: by-id or search can miss data for a few
 *  seconds. Each backend gets its own 90 s until the 1000-span trace is complete by id AND the search returns all
 *  seeded traces; on timeout the error names the last observed counts. */
export async function waitSeeded(bs: Backend[] = BACKENDS): Promise<void> {
  for (const b of bs) {
    const deadline = Date.now() + READY_MS;
    let last = "no answer";
    for (;;) {
      try {
        const o = await observe(b);
        last = `${o.byId} of ${BIG_TRACE_SPANS} spans by id, ${o.traces} of ${N_TRACES} traces in search`;
        if (o.byId >= BIG_TRACE_SPANS && o.traces >= N_TRACES) break;
      } catch (e) {
        last = `error: ${(e as Error).message}`;
      }
      if (Date.now() >= deadline)
        throw new Error(`${b.name}: not ready after ${READY_MS / 1000} s, last observed ${last}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
