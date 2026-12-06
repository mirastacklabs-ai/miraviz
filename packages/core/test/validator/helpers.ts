import type {
  Dataset,
  DatasetShape,
  Diagnostic,
  EntryState,
  PanelState,
  RuleContext,
  SourcesConfig,
  Spec,
  TransformOutcome,
} from "../../src/index.js";

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function spec(): Json {
  return {
    version: "1",
    title: "t",
    ask: "a",
    time: { from: "now-6h", to: "now" },
    data: {
      latency: { source: "prom", query: { expr: "up" } },
      archive: { file: "data/latency.json" },
    },
    panels: [
      {
        id: "p95",
        title: "p95",
        intent: "trend",
        data: "latency",
        chart: "line",
        rationale: "r",
      },
    ],
  };
}

export const sourcesConfig = (): SourcesConfig => ({
  sources: {
    prom: { type: "prometheus", url: "http://x" },
    loki: { type: "loki", url: "http://y" },
  },
});

export function shape(over: Partial<DatasetShape> = {}): DatasetShape {
  return {
    kind: "metric",
    labels: ["job", "le"],
    metricType: "gauge",
    seriesCount: 2,
    truncation: { truncated: false, hits: [] },
    ...over,
  };
}

export function ok(
  kind: DatasetShape["kind"],
  steps: DatasetShape[] = [shape({ kind })],
): TransformOutcome {
  return { ok: true, output: { kind } as unknown as Dataset, steps };
}

export function ctx(s: Json, over: Partial<RuleContext> = {}): RuleContext {
  return {
    spec: s as Spec,
    specFile: "specs/x.miraviz.json",
    sources: sourcesConfig(),
    entries: {},
    panels: [],
    ...over,
  };
}

export const panelState = (
  panelIndex: number,
  ...outcomes: Array<[string, TransformOutcome | null]>
): PanelState => ({
  panelIndex,
  inputs: outcomes.map(([dataId, outcome]) => ({ dataId, outcome })),
});

export const has = (d: Diagnostic[], code: string, pointer: string): Diagnostic | undefined =>
  d.find((x) => x.code === code && x.pointer === pointer);

export const loadedMetric = (over: Json = {}): EntryState =>
  ({
    status: "loaded",
    kind: "metric",
    provenance: {
      type: "source",
      source: "prom",
      connector: "prometheus",
      query: { expr: "up" },
      range: null,
      fetchedAt: "2026-01-01T00:00:00Z",
      format: "prometheus-json",
    },
    summary: { truncated: false },
    ...over,
  }) as unknown as EntryState;
