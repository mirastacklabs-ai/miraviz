// contracts §5.1.1 slot 1: a miraviz snapshot file (contracts §7). `parseFile` also returns its provenance.
import { MiravizError } from "@miraviz/core";
import type { Adapter, SnapshotFile } from "@miraviz/core";
import { deserializeDataset, parseSnapshotBytes } from "@miraviz/snapshot";
import { sniffJson } from "../util/sniff.js";

const KINDS = new Set(["metric", "log", "trace", "profile"]);

/** `miravizSnapshot` as a top-level key. Canonical snapshots sort their keys, so `data` comes first and the key can
 *  lie past the 64 KiB head: for a cut-off head, a document whose first member is `data` holding a kind marker
 *  (`kind`, or `entries` for logs, whose keys sort before `kind`) counts too. */
function detect({ head }: { head: Uint8Array }): boolean {
  try {
    const s = sniffJson(new TextDecoder().decode(head));
    if (s.root !== "object") return false;
    if (s.keys.has("miravizSnapshot")) return true;
    if (s.complete) return false;
    const first = [...s.keys.keys()][0];
    if (first !== "data") return false;
    const kind = s.keys.get("data.kind");
    return (typeof kind === "string" && KINDS.has(kind)) || s.keys.has("data.entries");
  } catch {
    return false;
  }
}

/** Reads the whole (already size-capped) stream and validates it as a snapshot. */
export async function parseSnapshotStream(input: AsyncIterable<Uint8Array>): Promise<SnapshotFile> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const c of input) {
    chunks.push(c);
    total += c.byteLength;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return parseSnapshotBytes(bytes);
}

export const miravizSnapshot: Adapter = {
  format: "miraviz-snapshot",
  kind: "any",
  detect,
  async parse(input) {
    try {
      const snap = await parseSnapshotStream(input);
      return { dataset: deserializeDataset(snap.data), format: "miraviz-snapshot" };
    } catch (e) {
      if (e instanceof MiravizError) throw e;
      throw new MiravizError("E_PARSE", "unreadable snapshot");
    }
  },
};
