// MT7 helpers specific to the `metrics` profile; the shared harness (CLI, live server, HTTP) is ../support.ts.
export * from "../support.js";
import { endpoints as anyEndpoints, anchorS, iso } from "../support.js";

export const endpoints = (): { prometheus: string; victoriametrics: string } =>
  anyEndpoints<{ prometheus: string; victoriametrics: string }>();
import { STEP_S, N_STEPS, buildMetrics, sampleTs } from "../seed/common.mjs";

export function sourcesFile(): unknown {
  const e = endpoints();
  return {
    sources: {
      prom: {
        type: "prometheus",
        url: e.prometheus,
        auth: { type: "bearer", tokenEnv: "MIRAVIZ_IT_PROM_TOKEN" },
      },
      vm: { type: "prometheus", flavor: "victoriametrics", url: e.victoriametrics },
      "vm-two": { type: "prometheus", flavor: "victoriametrics", url: e.victoriametrics },
      // Nothing listens on port 1: a source that fails to connect, with the dummy credential attached.
      dead: {
        type: "prometheus",
        url: "http://127.0.0.1:1",
        auth: { type: "bearer", tokenEnv: "MIRAVIZ_IT_PROM_TOKEN" },
      },
    },
  };
}

// ---- seeded values
const all = buildMetrics();
export function seeded(name: string, labels: Record<string, string>): number[] {
  const hit = all.find(
    (s) =>
      s.labels["__name__"] === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v),
  );
  if (!hit) throw new Error(`no seeded series ${name}`);
  return hit.values;
}
/** The sample a PromQL instant lookup (last sample <= t) returns at unix-ms `tMs`. */
export function seededAt(values: number[], tMs: number): number | undefined {
  const i = Math.floor((tMs - sampleTs(0)) / (STEP_S * 1000));
  if (i < 0) return undefined;
  return values[Math.min(i, N_STEPS - 1)];
}

export function metricSpec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1",
    title: "Queue depth",
    ask: "How deep is svc-07's queue?",
    time: { from: iso(anchorS - 3600), to: iso(anchorS) },
    data: {
      depth: { source: "prom", query: { expr: 'app_queue_depth{service="svc-07"}' } },
    },
    panels: [
      {
        id: "p1",
        title: "Queue depth",
        intent: "trend",
        data: "depth",
        chart: "line",
        rationale: "Gauge over time.",
      },
    ],
    ...over,
  };
}
