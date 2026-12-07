// Fake pipeline stages for the server tests (a copy of core/test/live-fakes.ts: the import graph keeps tests inside
// their package, and server may import only core, so the theme tokens are a minimal fake).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
  ConnectorResult,
  ConnectorRuntime,
  Dataset,
  EChartsPanelInput,
  LoadedData,
  MetricType,
  PageInput,
  PipelineDeps,
  QueryObject,
  ResolvedRange,
  SnapshotFile,
  SourcesConfig,
  ThemeTokens,
  TransformContext,
} from "@miraviz/core";
import { canonicalJson } from "@miraviz/core";

const TOKENS = {
  name: "light",
  size: {
    pageWidth: 1200,
    panelHeight: 320,
    statHeight: 140,
    tableRowHeight: 22,
    flameRowHeight: 18,
    waterfallRowHeight: 20,
  },
  space: { gap: 16, panelPadding: 12 },
} as unknown as ThemeTokens;
const themes = { light: TOKENS, dark: { ...TOKENS, name: "dark" } };

export const NONE = { truncated: false, hits: [] };
export const NOW = Date.parse("2026-12-06T12:00:00.000Z");

export const SOURCES: SourcesConfig = {
  sources: {
    prom: {
      type: "prometheus",
      url: "https://prom.internal.test",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_PROM_TOKEN" },
    },
    "prom-two": { type: "prometheus", url: "http://prom2.internal.test" },
    "prom-three": { type: "prometheus", url: "http://prom3.internal.test" },
    logs: { type: "loki", url: "http://loki.internal.test" },
    pprof: { type: "pprof-http", url: "http://app.internal.test" },
  },
};

export function spec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1",
    title: "Checkout latency",
    ask: "Why is checkout slow?",
    time: { from: "now-1h", to: "now" },
    data: {
      latency: { source: "prom", query: { expr: "up" } },
      errors: { source: "prom", query: { expr: "errors" } },
      lines: { source: "logs", query: { expr: '{app="x"}' } },
      cpu: { source: "pprof", query: { profile: "cpu", seconds: 10 } },
      archive: { file: "archive.json" },
    },
    panels: [
      {
        id: "p-lat",
        title: "Latency",
        intent: "trend",
        data: "latency",
        chart: "line",
        rationale: "r1",
      },
      {
        id: "p-cmp",
        title: "Compare",
        intent: "comparison",
        data: ["latency", "errors"],
        chart: "line",
        rationale: "r2",
      },
      {
        id: "p-logs",
        title: "Logs",
        intent: "log-table",
        data: "lines",
        chart: "table",
        rationale: "r3",
      },
      {
        id: "p-cpu",
        title: "CPU",
        intent: "flame",
        data: "cpu",
        chart: "flamegraph",
        rationale: "r4",
      },
      {
        id: "p-file",
        title: "Archive",
        intent: "single-value",
        data: "archive",
        chart: "stat",
        rationale: "r5",
      },
    ],
    ...over,
  };
}

export const metric = (v = 1): Dataset => ({
  kind: "metric",
  series: [
    {
      labels: { job: "api" },
      points: [
        [NOW - 60_000, v],
        [NOW, v + 1],
      ],
    },
  ],
  meta: { type: "gauge" },
  truncation: NONE,
});
export const logs = (n = 3): Dataset => ({
  kind: "log",
  entries: Array.from({ length: n }, (_, i) => ({
    ts: NOW - i * 1000,
    level: "info",
    labels: { app: "x" },
    message: `line ${i}`,
  })),
  truncation: NONE,
});
export const profile = (): Dataset => ({
  kind: "profile",
  samples: [{ stack: ["main", "work"], value: 5 }],
  unit: "count",
  truncation: NONE,
});

export interface FetchCall {
  source: string;
  query: QueryObject;
  range: ResolvedRange | null;
  metricTypeOverride?: MetricType;
}

export interface Recorder {
  fetches: FetchCall[];
  transformCtx: TransformContext[];
  pages: PageInput[];
  parsed: string[];
  writes: Array<{ path: string; cwd: string; file: SnapshotFile }>;
  connectorsCreated: number;
}

export type FetchHandler = (call: FetchCall) => Promise<ConnectorResult> | ConnectorResult;

const byType: Record<string, () => Dataset> = {
  prometheus: () => metric(),
  loki: () => logs(),
  "pprof-http": () => profile(),
};

export function makeDeps(
  cwd: string,
  opts: {
    handler?: FetchHandler;
    sources?: SourcesConfig | null;
    over?: Partial<PipelineDeps>;
  } = {},
): { deps: PipelineDeps; rec: Recorder } {
  const rec: Recorder = {
    fetches: [],
    transformCtx: [],
    pages: [],
    parsed: [],
    writes: [],
    connectorsCreated: 0,
  };
  const sources = opts.sources === undefined ? SOURCES : opts.sources;
  const handler: FetchHandler =
    opts.handler ??
    ((call) => {
      const def = SOURCES.sources[call.source];
      const d = (byType[def?.type ?? "prometheus"] ?? (() => metric()))();
      return { dataset: d, format: "prometheus-matrix", truncation: d.truncation };
    });
  const runtime = (config: SourcesConfig): ConnectorRuntime => ({
    sources: config,
    fetch: async (source, query, range, o) => {
      const call: FetchCall = {
        source,
        query,
        range,
        ...(o.metricTypeOverride !== undefined ? { metricTypeOverride: o.metricTypeOverride } : {}),
      };
      rec.fetches.push(call);
      return handler(call);
    },
    probe: async () => {
      throw new Error("unused");
    },
  });
  const deps = {
    version: "9.9.9",
    cwd,
    clock: { nowMs: () => NOW },
    loadSources: () => sources,
    connectors: (config: SourcesConfig) => {
      rec.connectorsCreated++;
      return runtime(config);
    },
    adapters: {
      parseFile: async (path: string, o: { cwd: string }): Promise<LoadedData> => {
        rec.parsed.push(resolve(o.cwd, path));
        return {
          dataset: metric(7),
          provenance: { type: "file", file: path, format: "prometheus-matrix" },
        } as unknown as LoadedData;
      },
    },
    snapshots: {
      path: (c: string, _spec: string, id: string) =>
        join(c, ".miraviz", "snapshots", "s", `${id}.json`),
      read: async () => {
        throw new Error("unused");
      },
      write: async (path: string, file: SnapshotFile, c: string) => {
        rec.writes.push({ path, cwd: c, file });
        const abs = resolve(c, path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, canonicalJson(file), { mode: 0o600 });
      },
    },
    transform: {
      apply: (input: Dataset, _ops: unknown, ctx: TransformContext) => {
        rec.transformCtx.push(ctx);
        return { ok: true, output: input, steps: [] };
      },
      shapeOf: () => {
        throw new Error("unused");
      },
      downsample: (d: Dataset) => d,
    },
    profile: { summarize: () => ({}) },
    echarts: {
      buildOption: (input: EChartsPanelInput) => ({
        animation: false,
        series: input.inputs.flatMap((i) =>
          i.data.kind === "metric"
            ? i.data.series.map((s, k) => ({ id: `s${k}`, name: i.dataId, data: s.points }))
            : [],
        ),
      }),
      renderSvg: () => "",
    },
    flame: {
      build: () => ({
        root: { name: "all", total: 5, self: 0, children: [] },
        unit: "count",
        diff: false,
        totals: { value: 5 },
        maxDepth: 2,
      }),
      widgetData: () => ({
        unit: "count",
        diff: false,
        totals: { value: 5 },
        names: ["all"],
        nodes: [[0, 0, 5, 0]],
      }),
      svg: () => ({ tag: "g" }),
    },
    trace: {
      waterfall: () => ({
        traceId: "t1",
        start: "2026-12-06T12:00:00.000Z",
        durationUs: 1,
        traceCount: 7,
        services: ["a"],
        spans: [],
      }),
      waterfallSvg: () => ({ tag: "g" }),
      list: () => [],
      listTable: () => ({ columns: [], rows: [], totalRows: 0, truncated: false }),
      listScatter: () => ({ series: [{ data: [[1, 2]] }] }),
    },
    html: {
      renderPage: (input: PageInput) => {
        rec.pages.push(input);
        return `<!DOCTYPE html><html>${canonicalJson(input.config)}</html>`;
      },
      tableSvg: () => ({ tag: "g" }),
      logTable: (d: { entries: unknown[] }, caps: { maxRows?: number }) => {
        const total = d.entries.length;
        const rows = Math.min(total, caps.maxRows ?? 2);
        return {
          columns: [{ key: "message", label: "message", type: "text" }],
          rows: Array.from({ length: rows }, (_, i) => [`line ${i}`]),
          totalRows: total,
          truncated: rows < total,
        };
      },
    },
    raster: { rasterize: async () => new Uint8Array() },
    themes,
    ...opts.over,
  } as unknown as PipelineDeps;
  return { deps, rec };
}

export function writeSpec(cwd: string, s: unknown = spec(), name = "s.miraviz.json"): void {
  writeFileSync(join(cwd, name), typeof s === "string" ? s : JSON.stringify(s));
}
