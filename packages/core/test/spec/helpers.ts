import type { Diagnostic } from "../../src/contracts/index.js";
import { parseSpec } from "../../src/spec/index.js";

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function validSpec(): Json {
  return {
    version: "1",
    title: "Service health",
    ask: "p95 latency over the last 6h",
    time: { from: "now-6h", to: "now" },
    data: {
      latency: { source: "prom-prod", query: { expr: "up" } },
      archive: { file: "latency.json" },
    },
    panels: [
      {
        id: "p95",
        title: "p95 latency",
        intent: "trend",
        data: "latency",
        chart: "line",
        rationale: "Trend of the p95.",
      },
    ],
  };
}

export function parse(spec: unknown): Diagnostic[] {
  return parseSpec(JSON.stringify(spec), "spec.json").diagnostics;
}

/** Apply `edit` to a fresh valid spec and parse it. */
export function mutated(edit: (s: Json) => void): Diagnostic[] {
  const s = validSpec();
  edit(s);
  return parse(s);
}

export function find(diags: Diagnostic[], code: string, pointer: string): Diagnostic | undefined {
  return diags.find((d) => d.code === code && d.pointer === pointer);
}
