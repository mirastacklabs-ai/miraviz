// contracts §5.1: adapters.
import type { Dataset, FetchLimits, FormatId, Kind, MetricType } from "./model.js";

export interface DetectInput {
  name?: string;
  head: Uint8Array;
}
export interface LogFieldMap {
  time: string;
  message: string;
  level?: string;
  labels?: string[];
}
export interface ParseOptions {
  limits: FetchLimits;
  maxBytes: number;
  metricTypeOverride?: MetricType;
  fieldMap?: LogFieldMap;
}
export interface ParsedDataset {
  dataset: Dataset;
  format: FormatId;
}

export interface Adapter {
  readonly format: FormatId;
  readonly kind: Kind | "any";
  detect(input: DetectInput): boolean;
  parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset>;
}
