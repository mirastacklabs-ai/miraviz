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
