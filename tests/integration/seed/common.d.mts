// Types for the plain-ESM seed model, for the TypeScript integration tests (MT7).
export const SEED: number;
export const STEP_S: number;
export const N_STEPS: number;
export const SERVICES: string[];
export const CODES: string[];
export const LEVELS: string[];
export const ANCHOR_S: number;
export const ANCHOR_MS: number;
export function evalTime(): number;
export function sampleTs(i: number): number;
export interface SeedSeries {
  labels: Record<string, string>;
  values: number[];
}
export function buildMetrics(): SeedSeries[];

// ---- traces (TR5)
export const N_TRACES: number;
export const BIG_TRACE_INDEX: number;
export const BIG_TRACE_SPANS: number;
export const TRACE_SERVICES: string[];
export interface SeedSpan {
  spanId: string;
  parent: number;
  parentSpanId: string;
  name: string;
  service: string;
  start: number; // epoch microseconds
  dur: number; // microseconds
  depth: number;
  children: number;
  error: boolean;
  status: number;
}
export interface SeedTrace {
  traceId: string;
  spans: SeedSpan[];
}
export function buildTraces(): SeedTrace[];
export const WINDOW_S: number;
export const NEEDLE: string;
export const NEEDLE_IDX: number;
export interface SeedLogLine {
  ts: number;
  service: string;
  level: string;
  message: string;
}
export function buildLogs(): SeedLogLine[];
export function logCounts(lines?: SeedLogLine[]): Record<string, number>;
export const PROFILE_APP: string;
export const PROFILE_COUNT: number;
export const PROFILE_STACKS: Array<[string[], number]>;
export const PROFILE_SAMPLE_TOTAL: number;
