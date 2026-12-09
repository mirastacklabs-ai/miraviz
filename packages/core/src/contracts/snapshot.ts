// contracts §7: snapshot file format.
import type {
  LogData,
  MetricData,
  ProfileData,
  ProfileUnit,
  Span,
  SourceProvenance,
  Truncation,
} from "./model.js";

export interface SerializedSpan extends Omit<Span, "startNs" | "endNs"> {
  startNs: string;
  endNs: string;
}
/** Version-2 profile data (D-184): each distinct frame name and each distinct stack once. `names` in first-seen order
 *  while walking `stacks`; `stacks` in first-seen order while walking `samples`, frames root first. */
export interface SerializedProfileData {
  kind: "profile";
  names: string[];
  stacks: number[][];
  samples: Array<{ stack: number; value: number }>;
  unit: ProfileUnit;
  truncation: Truncation;
}
export type SnapshotFormatVersion = 1 | 2;
export type SerializedDataset =
  | MetricData
  | LogData
  | ProfileData
  | SerializedProfileData
  | { kind: "trace"; spans: SerializedSpan[]; truncation: Truncation };

export interface SnapshotFile {
  miravizSnapshot: SnapshotFormatVersion; // 2 iff data is SerializedProfileData (D-184)
  miravizVersion: string;
  spec: { file: string; dataId: string };
  provenance: SourceProvenance;
  data: SerializedDataset;
}
