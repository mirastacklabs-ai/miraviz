// contracts §7 (D-35): Dataset → its on-disk form. Only trace spans differ (bigint ns → decimal strings).
// The inverse (D-60) lives here too, so core's validate can load snapshots; the validated reader is in `@miraviz/snapshot`.
import type {
  Dataset,
  DeserializeDatasetFn,
  SerializeDatasetFn,
  ProfileData,
  SerializedDataset,
  SerializedProfileData,
  SnapshotFormatVersion,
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

/** The snapshot format version `d` is written with: 2 for indexed profile data (D-184), 1 for everything else. */
export function snapshotFormatOf(d: SerializedDataset): SnapshotFormatVersion {
  return d.kind === "profile" && "names" in d ? 2 : 1;
}

/** D-184: each distinct frame name and each distinct stack once, both in first-seen order; one `samples` entry per
 *  in-memory sample (values never merged). Arrays shared between samples are keyed once (identity cache). */
function serializeProfile(d: ProfileData): SerializedProfileData {
  const nameIds = new Map<string, number>();
  const names: string[] = [];
  const stackIds = new Map<string, number>();
  const byArray = new Map<readonly string[], number>();
  const stacks: number[][] = [];
  const samples: Array<{ stack: number; value: number }> = [];
  for (const s of d.samples) {
    let id = byArray.get(s.stack);
    if (id === undefined) {
      const ids = s.stack.map((n) => {
        let k = nameIds.get(n);
        if (k === undefined) {
          k = names.length;
          nameIds.set(n, k);
          names.push(n);
        }
        return k;
      });
      const key = ids.join(",");
      id = stackIds.get(key);
      if (id === undefined) {
        id = stacks.length;
        stackIds.set(key, id);
        stacks.push(ids);
      }
      byArray.set(s.stack, id);
    }
    samples.push({ stack: id, value: s.value });
  }
  return { kind: "profile", names, stacks, samples, unit: d.unit, truncation: d.truncation };
}

export const serializeDataset: SerializeDatasetFn = (d: Dataset): SerializedDataset => {
  if (d.kind === "profile") return serializeProfile(d);
  if (d.kind !== "trace") return d;
  return {
    kind: "trace",
    spans: d.spans.map((s) => ({ ...s, startNs: s.startNs.toString(), endNs: s.endNs.toString() })),
    truncation: d.truncation,
  };
};

/** Input must come from `parseSnapshotBytes` or `serializeDataset` (bounds are enforced there, D-184); the index checks
 *  here are a guard only. */
export const deserializeDataset: DeserializeDatasetFn = (d: SerializedDataset): Dataset => {
  if (d.kind === "profile" && "names" in d) {
    const built: string[][] = d.stacks.map((st, i) =>
      st.map((k, j) => {
        const n = Number.isInteger(k) ? d.names[k] : undefined;
        if (n === undefined) {
          throw new MiravizError("E_PARSE", `stacks[${i}][${j}] is not a valid name index`);
        }
        return n;
      }),
    );
    return {
      kind: "profile",
      samples: d.samples.map((s, i) => {
        const stack = Number.isInteger(s.stack) ? built[s.stack] : undefined;
        if (stack === undefined) {
          throw new MiravizError("E_PARSE", `samples[${i}].stack is not a valid stack index`);
        }
        return { stack, value: s.value };
      }),
      unit: d.unit,
      truncation: d.truncation,
    };
  }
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
