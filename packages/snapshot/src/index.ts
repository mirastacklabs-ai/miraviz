// @miraviz/snapshot: snapshot file read/write/serialize and path naming (contracts §7).
export type {
  SerializedDataset,
  SerializedProfileData,
  SerializedSpan,
  SnapshotFile,
  SnapshotFormatVersion,
} from "@miraviz/core";
export { snapshotPath } from "./path.js";
export { serializeDataset, deserializeDataset, snapshotFormatOf } from "@miraviz/core";
export {
  SNAPSHOT_VERSION_SUGGESTION,
  readSnapshot,
  snapshotSuggestion,
  writeSnapshot,
} from "./io.js";
export { parseSnapshotBytes, type SnapshotBounds } from "./validate.js";
