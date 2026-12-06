// @miraviz/snapshot: snapshot file read/write/serialize and path naming (contracts §7).
export type { SerializedDataset, SerializedSpan, SnapshotFile } from "@miraviz/core";
export { snapshotPath } from "./path.js";
export { serializeDataset } from "@miraviz/core";
export { deserializeDataset } from "./serialize.js";
export { readSnapshot, writeSnapshot } from "./io.js";
export { parseSnapshotBytes } from "./validate.js";
