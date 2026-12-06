// contracts §7: snapshot file format.
import type {
  LogData,
  MetricData,
  ProfileData,
  Span,
  SourceProvenance,
  Truncation,
} from "./model.js";

export interface SerializedSpan extends Omit<Span, "startNs" | "endNs"> {
  startNs: string;
  endNs: string;
}
export type SerializedDataset =
  | MetricData
  | LogData
  | ProfileData
  | { kind: "trace"; spans: SerializedSpan[]; truncation: Truncation };

export interface SnapshotFile {
  miravizSnapshot: 1;
  miravizVersion: string;
  spec: { file: string; dataId: string };
  provenance: SourceProvenance;
  data: SerializedDataset;
}
