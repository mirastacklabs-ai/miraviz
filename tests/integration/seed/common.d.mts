// Types for the plain-ESM seed model, for the TypeScript integration tests (MT7).
export const SEED: number;
export const STEP_S: number;
export const N_STEPS: number;
export const ANCHOR_S: number;
export const ANCHOR_MS: number;
export function evalTime(): number;
export function sampleTs(i: number): number;
export interface SeedSeries {
  labels: Record<string, string>;
  values: number[];
}
export function buildMetrics(): SeedSeries[];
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
