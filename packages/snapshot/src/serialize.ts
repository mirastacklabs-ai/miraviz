// contracts §7: spans carry bigint nanoseconds in memory and decimal strings on disk.
// serializeDataset lives in @miraviz/core (D-35) and is re-exported from the package index.
import { MiravizError } from "@miraviz/core";
import type { Dataset, DeserializeDatasetFn, SerializedDataset, Span } from "@miraviz/core";

const DECIMAL = /^(0|[1-9][0-9]*)$/;

function ns(v: string, what: string): bigint {
  if (!DECIMAL.test(v)) {
    throw new MiravizError("E_PARSE", `${what} must be a decimal integer string`);
  }
  return BigInt(v);
}

export const deserializeDataset: DeserializeDatasetFn = (d: SerializedDataset): Dataset => {
  if (d.kind !== "trace") return d;
  return {
    kind: "trace",
    spans: d.spans.map((s, i): Span => ({
      ...s,
      startNs: ns(s.startNs, `spans[${i}].startNs`),
      endNs: ns(s.endNs, `spans[${i}].endNs`),
    })),
    truncation: d.truncation,
  };
};
