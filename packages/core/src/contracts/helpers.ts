// contracts §1.4: types of the shared helpers (declared here per §1.3, re-exported from helpers/).
import type { JsonValue } from "./render.js";

export interface JsonStreamEvent {
  path: Array<string | number>;
  value: JsonValue;
}

/** Varint (0), fixed64 (1) and fixed32 (5) fields are `bigint` (fixed values are unsigned, little-endian);
 *  length-delimited (2) fields are a `Uint8Array` view into the input. */
export interface ProtoField {
  field: number;
  wireType: 0 | 1 | 2 | 5;
  value: bigint | Uint8Array;
}
export interface ProtoReader {
  next(): ProtoField | null;
  /** Offset of the next unread byte; may be set to any offset within the buffer. */
  pos: number;
}
