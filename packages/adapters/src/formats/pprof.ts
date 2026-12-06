import { gunzipSync, constants, createGunzip } from "node:zlib";
import { MiravizError, protoReader } from "@miraviz/core";
import type { Adapter, ProfileSample } from "@miraviz/core";
import { NO_TRUNCATION, collect, scaled, unitInfo } from "./profile-common.js";

// pprof Profile (profile.proto) field numbers.
const P_SAMPLE_TYPE = 1;
const P_SAMPLE = 2;
const P_LOCATION = 4;
const P_FUNCTION = 5;
const P_STRING_TABLE = 6;
const P_DEFAULT_SAMPLE_TYPE = 14;

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid pprof: ${detail}`);
}

const isGzip = (b: Uint8Array): boolean => b.byteLength >= 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Repeated varint field: either one unpacked varint or a packed length-delimited run. */
function pushVarints(out: bigint[], f: { wireType: number; value: bigint | Uint8Array }): void {
  if (typeof f.value === "bigint") {
    out.push(f.value);
    return;
  }
  const b = f.value;
  let v = 0n;
  let shift = 0n;
  for (let i = 0; i < b.length; i++) {
    const byte = b[i] as number;
    v |= BigInt(byte & 0x7f) << shift;
    if (byte & 0x80) {
      shift += 7n;
      if (shift > 63n) throw bad("varint longer than 10 bytes");
    } else {
      out.push(v);
      v = 0n;
      shift = 0n;
    }
  }
  if (shift !== 0n) throw bad("truncated packed varint");
}

function readSampleType(msg: Uint8Array): { type: number; unit: number } {
  const r = protoReader(msg);
  let type = 0;
  let unit = 0;
  for (let f = r.next(); f !== null; f = r.next()) {
    if (f.field === 1 && typeof f.value === "bigint") type = Number(f.value);
    else if (f.field === 2 && typeof f.value === "bigint") unit = Number(f.value);
  }
  return { type, unit };
}

const hex = (a: bigint): string => `0x${BigInt.asUintN(64, a).toString(16)}`;

function decode(buf: Uint8Array): { samples: ProfileSample[]; unit: "cpu-ns" | "bytes" | "count" } {
  const dec = new TextDecoder();
  const strings: Uint8Array[] = [];
  const sampleTypes: Array<{ type: number; unit: number }> = [];
  const sampleMsgs: Uint8Array[] = [];
  const funcName = new Map<bigint, number>();
  const locations = new Map<bigint, { address: bigint; funcs: bigint[] }>();
  let defaultType = 0;

  const r = protoReader(buf);
  for (let f = r.next(); f !== null; f = r.next()) {
    const v = f.value;
    if (f.field === P_SAMPLE_TYPE && v instanceof Uint8Array) sampleTypes.push(readSampleType(v));
    else if (f.field === P_SAMPLE && v instanceof Uint8Array) sampleMsgs.push(v);
    else if (f.field === P_STRING_TABLE && v instanceof Uint8Array) strings.push(v);
    else if (f.field === P_DEFAULT_SAMPLE_TYPE && typeof v === "bigint") defaultType = Number(v);
    else if (f.field === P_FUNCTION && v instanceof Uint8Array) {
      const fr = protoReader(v);
      let id = 0n;
      let name = 0;
      for (let g = fr.next(); g !== null; g = fr.next()) {
        if (g.field === 1 && typeof g.value === "bigint") id = g.value;
        else if (g.field === 2 && typeof g.value === "bigint") name = Number(g.value);
      }
      funcName.set(id, name);
    } else if (f.field === P_LOCATION && v instanceof Uint8Array) {
      const lr = protoReader(v);
      let id = 0n;
      let address = 0n;
      const funcs: bigint[] = [];
      for (let g = lr.next(); g !== null; g = lr.next()) {
        if (g.field === 1 && typeof g.value === "bigint") id = g.value;
        else if (g.field === 3 && typeof g.value === "bigint") address = g.value;
        else if (g.field === 4 && g.value instanceof Uint8Array) {
          const ln = protoReader(g.value);
          let fid = 0n;
          for (let h = ln.next(); h !== null; h = ln.next()) {
            if (h.field === 1 && typeof h.value === "bigint") fid = h.value;
          }
          funcs.push(fid);
        }
      }
      locations.set(id, { address, funcs });
    }
  }

  if (sampleTypes.length === 0) throw bad("no sample types");
  const str = (i: number): string => {
    const s = strings[i];
    return s === undefined ? "" : dec.decode(s);
  };
  // default_sample_type indexes the string table; it names a sample type. Unset (0) or unmatched → the last one.
  let idx = sampleTypes.length - 1;
  if (defaultType !== 0) {
    const hit = sampleTypes.findIndex((t) => t.type === defaultType);
    if (hit >= 0) idx = hit;
  }
  const { unit, scale } = unitInfo(str((sampleTypes[idx] as { unit: number }).unit));

  const frames = new Map<bigint, string[]>(); // location id → frames, root → leaf
  const framesOf = (id: bigint): string[] => {
    const cached = frames.get(id);
    if (cached) return cached;
    const loc = locations.get(id);
    if (!loc) throw bad(`sample references unknown location ${id}`);
    const out: string[] = [];
    // Line 0 is the innermost inlined call; the last line is the caller. Root → leaf means reversed.
    for (let i = loc.funcs.length - 1; i >= 0; i--) {
      const nameIdx = funcName.get(loc.funcs[i] as bigint);
      const name = nameIdx === undefined ? "" : str(nameIdx);
      out.push(name !== "" ? name : hex(loc.address));
    }
    if (out.length === 0) out.push(hex(loc.address));
    frames.set(id, out);
    return out;
  };

  const samples: ProfileSample[] = [];
  for (const msg of sampleMsgs) {
    const locIds: bigint[] = [];
    const vals: bigint[] = [];
    const sr = protoReader(msg);
    for (let g = sr.next(); g !== null; g = sr.next()) {
      if (g.field === 1) pushVarints(locIds, g);
      else if (g.field === 2) pushVarints(vals, g);
    }
    if (vals.length !== sampleTypes.length)
      throw bad("sample value count differs from sample types");
    const raw = BigInt.asIntN(64, vals[idx] as bigint);
    if (raw <= 0n || locIds.length === 0) continue;
    const stack: string[] = [];
    // location_id[0] is the leaf, so walk from the end.
    for (let i = locIds.length - 1; i >= 0; i--) stack.push(...framesOf(locIds[i] as bigint));
    samples.push({ stack, value: scaled(Number(raw), scale) });
  }
  return { samples, unit };
}

/** Tolerant check on a gunzipped prefix: it must start with well-formed Profile fields. */
function looksLikeProfile(prefix: Uint8Array): boolean {
  const r = protoReader(prefix);
  let ok = 0;
  let sawProfileField = false;
  try {
    for (let f = r.next(); f !== null; f = r.next()) {
      if (f.field > 15) return false;
      ok++;
      if (f.field === P_SAMPLE_TYPE || f.field === P_STRING_TABLE) sawProfileField = true;
    }
  } catch {
    /* the prefix may cut the last field */
  }
  return ok > 0 && sawProfileField;
}

export const pprofAdapter: Adapter = {
  format: "pprof",
  kind: "profile",
  detect({ head }) {
    try {
      if (!isGzip(head)) return false;
      const prefix = gunzipSync(head, { finishFlush: constants.Z_SYNC_FLUSH });
      return looksLikeProfile(prefix);
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    // Both raw and gzip input are accepted (Pyroscope returns raw protobuf). Both the compressed and the
    // decompressed size are held to maxBytes.
    const raw = await collect(input, opts.maxBytes);
    let buf = raw;
    if (isGzip(raw)) {
      try {
        const gz = createGunzip();
        gz.end(raw);
        buf = await collect(gz as AsyncIterable<Uint8Array>, opts.maxBytes);
      } catch (e) {
        if (e instanceof MiravizError) throw e;
        throw bad("not a valid gzip stream");
      }
    }
    return {
      format: "pprof",
      dataset: { kind: "profile", ...decode(buf), truncation: NO_TRUNCATION },
    };
  },
};
