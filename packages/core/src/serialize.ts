// contracts §7 (D-35): Dataset → its on-disk form. Only trace spans differ (bigint ns → decimal strings).
// The inverse and the validated reader live in `@miraviz/snapshot`.
import type { Dataset, SerializeDatasetFn, SerializedDataset } from "./contracts/index.js";

export const serializeDataset: SerializeDatasetFn = (d: Dataset): SerializedDataset => {
  if (d.kind !== "trace") return d;
  return {
    kind: "trace",
    spans: d.spans.map((s) => ({ ...s, startNs: s.startNs.toString(), endNs: s.endNs.toString() })),
    truncation: d.truncation,
  };
};
