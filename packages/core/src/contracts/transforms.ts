// contracts §5.3: transforms.
import type { Diagnostic } from "./diagnostics.js";
import type { Dataset, MetricType, PanelDataset, PanelKind, Truncation } from "./model.js";
import type { Transform } from "./spec.js";

export type TransformOp = Transform["op"];
export interface TransformContext {
  entries: Readonly<Record<string, Dataset>>;
  range?: { fromMs: number; toMs: number };
  /** Set by applyTransforms; transforms report render-time reductions (D-188). */
  notice?: (text: string) => void;
}
export interface TransformDef<T extends Transform = Transform> {
  readonly op: T["op"];
  readonly accepts: readonly PanelKind[];
  produces(input: PanelKind): PanelKind;
  apply(input: PanelDataset, params: T, ctx: TransformContext): PanelDataset;
}

/** Shape of a dataset at one step; validator rules read these (§5.6). */
export interface DatasetShape {
  kind: PanelKind;
  labels: string[];
  metricType?: MetricType;
  unit?: string;
  seriesCount: number;
  spanOrders?: number;
  gapsPct?: number;
  truncation: Truncation;
}
export type TransformOutcome =
  | { ok: true; output: PanelDataset; steps: DatasetShape[]; notices?: string[] }
  | { ok: false; error: Diagnostic; steps: DatasetShape[] };
