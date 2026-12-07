// @miraviz/snapshot: snapshot file read/write/serialize and path naming (contracts §7).
export type { SerializedDataset, SerializedSpan, SnapshotFile } from "@miraviz/core";
export { snapshotPath } from "./path.js";
export { serializeDataset, deserializeDataset } from "@miraviz/core";
export { readSnapshot, writeSnapshot } from "./io.js";
export { parseSnapshotBytes, type SnapshotBounds } from "./validate.js";
