// contracts §7 (D-35): Dataset → its on-disk form. Only trace spans differ (bigint ns → decimal strings).
// The inverse (D-60) lives here too, so core's validate can load snapshots; the validated reader is in `@miraviz/snapshot`.
import type {
  Dataset,
  DeserializeDatasetFn,
  SerializeDatasetFn,
  SerializedDataset,
  Span,
} from "./contracts/index.js";
import { MiravizError } from "./errors.js";

const DECIMAL = /^(0|[1-9][0-9]*)$/;

function ns(v: string, what: string): bigint {
  if (!DECIMAL.test(v)) {
    throw new MiravizError("E_PARSE", `${what} must be a decimal integer string`);
  }
  return BigInt(v);
}

export const serializeDataset: SerializeDatasetFn = (d: Dataset): SerializedDataset => {
  if (d.kind !== "trace") return d;
  return {
    kind: "trace",
    spans: d.spans.map((s) => ({ ...s, startNs: s.startNs.toString(), endNs: s.endNs.toString() })),
    truncation: d.truncation,
  };
};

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
