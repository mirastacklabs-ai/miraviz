import { Readable } from "node:stream";
import { gunzipSync, constants, createGunzip } from "node:zlib";
import { MiravizError, protoReader } from "@miraviz/core";
import type { Adapter, ProfileSample } from "@miraviz/core";
import {
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  NO_TRUNCATION,
  STACK_DEPTH_TRUNCATION,
  addSafe,
  scaled,
  unitInfo,
} from "./profile-common.js";
import { countBytes } from "../util/bytes.js";

/** detect() inflates at most about this much of the head. */
const DETECT_OUTPUT_BYTES = 1024 * 1024;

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

/** Keep-last mode for a repeated varint field: only the last `n` elements are kept (the rest are counted in
 *  `dropped`, never decoded into BigInts), so memory stays bounded by `n` however long the field is. */
interface Tail {
  n: number;
  dropped: number;
}

/** Repeated varint field: either one unpacked varint or a packed length-delimited run. More than `max`
 *  elements is E_PARSE; with `tail`, the first elements beyond the last `tail.n` are dropped instead. */
function pushVarints(
  out: bigint[],
  f: { wireType: number; value: bigint | Uint8Array },
  max: number,
  what: string,
  tail?: Tail,
): void {
  const room = (): void => {
    if (!tail && out.length >= max) throw bad(`sample has more than ${max} ${what}`);
  };
  const trim = (): void => {
    if (tail && out.length > 2 * tail.n) {
      tail.dropped += out.length - tail.n;
      out.splice(0, out.length - tail.n);
    }
  };
  if (typeof f.value === "bigint") {
    room();
    out.push(f.value);
    trim();
    return;
  }
  const b = f.value;
  // Pass 1 (no allocation): validate varint lengths and count elements.
  let count = 0;
  let run = 0;
  for (let i = 0; i < b.length; i++) {
    if ((b[i] as number) & 0x80) {
      if (++run >= 10) throw bad("varint longer than 10 bytes");
    } else {
      count++;
      run = 0;
    }
  }
  if (run !== 0) throw bad("truncated packed varint");
  const skip = tail ? Math.max(0, count - tail.n) : 0;
  if (tail) tail.dropped += skip;
  let seen = 0;
  let v = 0n;
  let shift = 0n;
  for (let i = 0; i < b.length; i++) {
    const byte = b[i] as number;
    if (seen >= skip) v |= BigInt(byte & 0x7f) << shift;
    if (byte & 0x80) {
      shift += 7n;
    } else {
      if (seen++ >= skip) {
        room();
        out.push(v);
      }
      v = 0n;
      shift = 0n;
    }
  }
  trim();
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

function decode(buf: Uint8Array): {
  samples: ProfileSample[];
  unit: "cpu-ns" | "bytes" | "count";
  truncated: boolean;
} {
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
  const cut = { hit: false };
  let total = 0;
  let frameBudget = MAX_TOTAL_FRAMES;
  for (const msg of sampleMsgs) {
    const locIds: bigint[] = [];
    const tail: Tail = { n: MAX_STACK_DEPTH, dropped: 0 };
    const vals: bigint[] = [];
    const sr = protoReader(msg);
    for (let g = sr.next(); g !== null; g = sr.next()) {
      // Location ids are leaf-first: only the last MAX_STACK_DEPTH (the root-most) are decoded and kept; the
      // dropped leaf-side ids are not validated against the location table (D-115).
      if (g.field === 1) pushVarints(locIds, g, Number.MAX_SAFE_INTEGER, "locations", tail);
      else if (g.field === 2) pushVarints(vals, g, sampleTypes.length, "values (sample types)");
    }
    // The pprof spec allows a short value list: missing values are 0.
    const raw = idx < vals.length ? BigInt.asIntN(64, vals[idx] as bigint) : 0n;
    if (locIds.length > MAX_STACK_DEPTH) {
      tail.dropped += locIds.length - MAX_STACK_DEPTH;
      locIds.splice(0, locIds.length - MAX_STACK_DEPTH);
    }
    if (raw <= 0n || locIds.length === 0) continue;
    if (raw > BigInt(Number.MAX_SAFE_INTEGER)) throw bad("sample value is too large");
    const stack: string[] = [];
    // location_id[0] is the leaf, so walk from the end (root first). More than MAX_STACK_DEPTH locations: the
    // leaf-most ones are dropped (the loop below stops once the cap is reached).
    for (let i = locIds.length - 1; i >= 0; i--) {
      for (const fr of framesOf(locIds[i] as bigint)) stack.push(fr);
      if (stack.length > MAX_STACK_DEPTH) break; // the root-most MAX_STACK_DEPTH frames are kept
    }
    const cutHere = stack.length > MAX_STACK_DEPTH;
    if (stack.length > MAX_STACK_DEPTH) stack.length = MAX_STACK_DEPTH;
    if (tail.dropped > 0 || cutHere) cut.hit = true;
    // Total-frames budget across samples (Q02): inlined-line expansion can multiply frames far past the input size.
    frameBudget -= stack.length;
    if (frameBudget < 0) {
      cut.hit = true;
      break;
    }
    const value = scaled(Number(raw), scale, unit, "pprof");
    total = addSafe(total, value, "pprof");
    samples.push({ stack, value });
  }
  return { samples, unit, truncated: cut.hit };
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

/** Inflates a gzip head with output bounded to about DETECT_OUTPUT_BYTES. When the whole head would inflate
 *  past that, the longest head prefix that still fits is used (output is monotonic in the input prefix, so a
 *  binary search finds it; every attempt is bounded by maxOutputLength). Throws on corrupt data. */
function inflatePrefix(head: Uint8Array): Uint8Array {
  const tryInflate = (n: number): Uint8Array | null => {
    try {
      return gunzipSync(head.subarray(0, n), {
        finishFlush: constants.Z_SYNC_FLUSH,
        maxOutputLength: DETECT_OUTPUT_BYTES,
      });
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return null;
      throw e;
    }
  };
  const whole = tryInflate(head.byteLength);
  if (whole !== null) return whole;
  let lo = 0;
  let hi = head.byteLength; // hi is known to overflow
  let best: Uint8Array = new Uint8Array(0);
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const out = tryInflate(mid);
    if (out === null) hi = mid;
    else {
      lo = mid;
      best = out;
    }
  }
  return best;
}

/** Gunzips chunks into one growing buffer (capped at maxBytes), consuming and releasing `parts` as it goes. */
async function inflateParts(
  parts: Array<Uint8Array | undefined>,
  maxBytes: number,
): Promise<Uint8Array> {
  const gz = createGunzip();
  async function* drain(): AsyncGenerator<Uint8Array> {
    for (let i = 0; i < parts.length; i++) {
      yield parts[i] as Uint8Array;
      parts[i] = undefined;
    }
    parts.length = 0;
  }
  const src = Readable.from(drain());
  src.on("error", (e) => gz.destroy(e));
  src.pipe(gz);
  try {
    return await readInflated(gz, maxBytes);
  } finally {
    src.destroy();
  }
}

async function readInflated(gz: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  let buf = new Uint8Array(1 << 16);
  let len = 0;
  for await (const chunk of gz) {
    if (len + chunk.byteLength > maxBytes) {
      throw new MiravizError("E_FILE_TOO_LARGE", `input exceeds the limit of ${maxBytes} bytes`);
    }
    if (len + chunk.byteLength > buf.byteLength) {
      const next = new Uint8Array(
        Math.min(Math.max(buf.byteLength * 2, len + chunk.byteLength), maxBytes),
      );
      next.set(buf.subarray(0, len));
      buf = next;
    }
    buf.set(chunk, len);
    len += chunk.byteLength;
  }
  return buf.subarray(0, len);
}

export const pprofAdapter: Adapter = {
  format: "pprof",
  kind: "profile",
  detect({ head }) {
    try {
      if (!isGzip(head)) return false;
      return looksLikeProfile(inflatePrefix(head));
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    // Both raw and gzip input are accepted (Pyroscope returns raw protobuf). Both the compressed and the
    // decompressed size are held to maxBytes. The whole decompressed profile is one record (contracts §5.1).
    const parts: Array<Uint8Array | undefined> = [];
    let size = 0;
    for await (const chunk of countBytes(input, opts.maxBytes)) {
      parts.push(chunk);
      size += chunk.byteLength;
    }
    const first2: number[] = [];
    for (const c of parts) {
      for (let k = 0; k < (c as Uint8Array).byteLength && first2.length < 2; k++) {
        first2.push((c as Uint8Array)[k] as number);
      }
      if (first2.length === 2) break;
    }
    let buf: Uint8Array;
    if (isGzip(Uint8Array.from(first2))) {
      try {
        buf = await inflateParts(parts, opts.maxBytes); // releases the compressed chunks as it consumes them
      } catch (e) {
        if (e instanceof MiravizError) throw e;
        throw bad("not a valid gzip stream");
      }
    } else {
      buf = new Uint8Array(size);
      let off = 0;
      for (const c of parts) {
        buf.set(c as Uint8Array, off);
        off += (c as Uint8Array).byteLength;
      }
      parts.length = 0;
    }
    const { samples, unit, truncated } = decode(buf);
    return {
      format: "pprof",
      dataset: {
        kind: "profile",
        samples,
        unit,
        truncation: truncated ? STACK_DEPTH_TRUNCATION : NO_TRUNCATION,
      },
    };
  },
};
