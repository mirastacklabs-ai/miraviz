import { Readable } from "node:stream";
import { gunzipSync, constants, createGunzip } from "node:zlib";
import { MiravizError, protoReader } from "@miraviz/core";
import type { Adapter, ProfileSample, Truncation } from "@miraviz/core";
import {
  MAX_FRAME_NAME,
  MAX_PROFILE_ENTRIES,
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  MERGE_PROBE_CAP,
  SAMPLE_FRAME_COST,
  addSafe,
  cutFrameName,
  profileTruncation,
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

// ---------------------------------------------------------------------------------------------------------------
// Allocation-free protobuf wire scanning (D-115). A 64-bit value is held as two uint32 halves (lo, hi), so no
// BigInt is built per field and ids compare exactly.

/** Output of `varintAt`: the low and high 32 bits of the varint just read. */
let VLO = 0;
let VHI = 0;

/** Reads the varint at buf[p] (not past `end`) into VLO/VHI and returns the position after it. Truncated and
 *  over-64-bit varints are E_PARSE, as in core's protoReader. */
function varintAt(buf: Uint8Array, p: number, end: number): number {
  let lo = 0;
  let hi = 0;
  for (let n = 0; n < 10; n++) {
    if (p >= end) throw bad("truncated varint");
    const b = buf[p++] as number;
    if (n === 9 && b > 1) throw bad("varint does not fit in 64 bits");
    const v = b & 0x7f;
    if (n < 4) lo |= v << (7 * n);
    else if (n === 4) {
      lo |= (v & 0x0f) << 28;
      hi = v >>> 4;
    } else hi |= v << (7 * n - 32);
    if ((b & 0x80) === 0) {
      VLO = lo >>> 0;
      VHI = hi >>> 0;
      return p;
    }
  }
  throw bad("varint does not fit in 64 bits"); // unreachable: the 10th byte is ≤ 1
}

/** Counts the varints of a packed run without decoding them. Truncated and over-64-bit varints are E_PARSE. */
function countPacked(buf: Uint8Array, start: number, end: number): number {
  let count = 0;
  let run = 0;
  for (let i = start; i < end; i++) {
    const b = buf[i] as number;
    if (run === 9 && b > 1) throw bad("varint does not fit in 64 bits");
    if (b & 0x80) run++;
    else {
      count++;
      run = 0;
    }
  }
  if (run !== 0) throw bad("truncated packed varint");
  return count;
}

const u32le = (b: Uint8Array, p: number): number =>
  ((b[p] as number) |
    ((b[p + 1] as number) << 8) |
    ((b[p + 2] as number) << 16) |
    ((b[p + 3] as number) << 24)) >>>
  0;

/** Reusable field scanner over buf[start, end). After next() returns true: `field`, `wire`; for wire types 0, 1
 *  and 5 the value in `lo`/`hi`; for wire type 2 the payload bounds `start`/`stop`. Validates like protoReader. */
class Scan {
  pos = 0;
  end = 0;
  field = 0;
  wire = 0;
  lo = 0;
  hi = 0;
  start = 0;
  stop = 0;
  constructor(private readonly buf: Uint8Array) {}
  reset(start: number, end: number): this {
    this.pos = start;
    this.end = end;
    return this;
  }
  next(): boolean {
    const { buf, end } = this;
    if (this.pos >= end) return false;
    let p = varintAt(buf, this.pos, end);
    if (VHI !== 0 || VLO >>> 3 === 0) throw bad("field number out of range");
    this.field = VLO >>> 3;
    this.wire = VLO & 7;
    switch (this.wire) {
      case 0:
        p = varintAt(buf, p, end);
        this.lo = VLO;
        this.hi = VHI;
        break;
      case 1:
        if (p + 8 > end) throw bad("truncated fixed-width field");
        this.lo = u32le(buf, p);
        this.hi = u32le(buf, p + 4);
        p += 8;
        break;
      case 5:
        if (p + 4 > end) throw bad("truncated fixed-width field");
        this.lo = u32le(buf, p);
        this.hi = 0;
        p += 4;
        break;
      case 2:
        p = varintAt(buf, p, end);
        if (VHI !== 0 || VLO > end - p) throw bad("length-delimited field overruns the buffer");
        this.start = p;
        this.stop = p + VLO;
        p = this.stop;
        break;
      default:
        throw bad(`unsupported wire type ${this.wire}`);
    }
    this.pos = p;
    return true;
  }
  /** The scalar value as a number (exact up to 2^53, rounded above, like Number(bigint)). */
  num(): number {
    return this.hi * 4294967296 + this.lo;
  }
}

const hex = (lo: number, hi: number): string =>
  `0x${hi !== 0 ? hi.toString(16) + lo.toString(16).padStart(8, "0") : lo.toString(16)}`;
const dec64 = (lo: number, hi: number): string => ((BigInt(hi) << 32n) | BigInt(lo)).toString();

/** id → table index over uint64 ids held as lo/hi halves; the last entry wins on duplicate ids (as a Map would).
 *  Dense ids 1..n in order (what Go and Pyroscope write) need no index; others use a sorted permutation. */
class IdIndex {
  private readonly perm: Uint32Array | null;
  constructor(
    private readonly lo: Uint32Array,
    private readonly hi: Uint32Array,
  ) {
    const n = lo.length;
    let dense = true;
    for (let i = 0; i < n && dense; i++) dense = hi[i] === 0 && lo[i] === i + 1;
    if (dense) {
      this.perm = null;
      return;
    }
    const perm = new Uint32Array(n);
    for (let i = 0; i < n; i++) perm[i] = i;
    perm.sort(
      (a, b) =>
        (hi[a] as number) - (hi[b] as number) || (lo[a] as number) - (lo[b] as number) || a - b,
    );
    this.perm = perm;
  }
  /** Index of the last entry with id (qlo, qhi), or -1. */
  find(qlo: number, qhi: number): number {
    const { lo, hi, perm } = this;
    if (perm === null) return qhi === 0 && qlo >= 1 && qlo <= lo.length ? qlo - 1 : -1;
    let a = 0;
    let b = perm.length;
    while (a < b) {
      const m = (a + b) >>> 1;
      const k = perm[m] as number;
      const h = hi[k] as number;
      if (h < qhi || (h === qhi && (lo[k] as number) <= qlo)) a = m + 1;
      else b = m;
    }
    if (a === 0) return -1;
    const k = perm[a - 1] as number;
    return hi[k] === qhi && lo[k] === qlo ? k : -1;
  }
}

/** Reads the location ids of one sample message (repeated field 1, packed and unpacked runs in any order) and
 *  stores only the ids after the first `skip` into outLo/outHi[0..). The skipped prefix is passed over with a plain
 *  byte scan and never decoded or stored. Returns the number stored. The message must already be validated
 *  (`countPacked`); outLo/outHi must hold count - skip ids. */
export function readIdWindow(
  buf: Uint8Array,
  start: number,
  end: number,
  skip: number,
  outLo: Uint32Array,
  outHi: Uint32Array,
): number {
  const s = new Scan(buf).reset(start, end);
  let seen = 0;
  let k = 0;
  while (s.next()) {
    if (s.field !== 1) continue;
    if (s.wire !== 2) {
      if (seen++ >= skip) {
        outLo[k] = s.lo;
        outHi[k] = s.hi;
        k++;
      }
      continue;
    }
    let p = s.start;
    while (seen < skip && p < s.stop) if (((buf[p++] as number) & 0x80) === 0) seen++;
    while (p < s.stop) {
      p = varintAt(buf, p, s.stop);
      outLo[k] = VLO;
      outHi[k] = VHI;
      k++;
      seen++;
    }
  }
  return k;
}

/** Work counters for tests (structural bounds, not timing). */
export interface PprofStats {
  /** string-table entries decoded to strings (each at most once) */
  stringsDecoded: number;
  /** location lines turned into frames (each location at most once) */
  linesMaterialized: number;
  /** location ids decoded from sample messages */
  idsDecoded: number;
  /** stored walks compared by the identical-sample merge (at most MERGE_PROBE_CAP per sample) */
  probes: number;
}

/** Decodes a raw (not gzipped) pprof Profile. Memory is linear in the input with small constants: the tables are
 *  typed arrays of offsets and ids (each capped at MAX_PROFILE_ENTRIES entries, else E_PARSE); sample messages are
 *  not held but scanned in place; strings are decoded once, only when a kept frame names them; a location's frames
 *  are built once, at most MAX_STACK_DEPTH of them (D-115). */
export function decodePprof(
  buf: Uint8Array,
  stats?: PprofStats,
): { samples: ProfileSample[]; unit: "cpu-ns" | "bytes" | "count"; truncation: Truncation } {
  if (buf.byteLength > 0xffffffff) throw bad("profile is too large");
  const top = new Scan(buf);
  const s = new Scan(buf);
  const t = new Scan(buf);

  // Pass 1a: validate the top level and count the table entries.
  let nStr = 0;
  let nFn = 0;
  let nLoc = 0;
  let nST = 0;
  top.reset(0, buf.length);
  while (top.next()) {
    if (top.wire !== 2) continue;
    if (top.field === P_SAMPLE_TYPE) nST++;
    else if (top.field === P_LOCATION) nLoc++;
    else if (top.field === P_FUNCTION) nFn++;
    else if (top.field === P_STRING_TABLE) nStr++;
  }
  const cap = (n: number, what: string): void => {
    if (n > MAX_PROFILE_ENTRIES) throw bad(`profile has more than ${MAX_PROFILE_ENTRIES} ${what}`);
  };
  cap(nStr, "strings");
  cap(nFn, "functions");
  cap(nLoc, "locations");
  cap(nST, "sample types");

  // Pass 1b: fill the tables (exact sizes) and validate every sample type, function, location and line message.
  const strStart = new Uint32Array(nStr);
  const strEnd = new Uint32Array(nStr);
  const stType = new Float64Array(nST);
  const stUnit = new Float64Array(nST);
  const fnLo = new Uint32Array(nFn);
  const fnHi = new Uint32Array(nFn);
  const fnName = new Float64Array(nFn);
  const locLo = new Uint32Array(nLoc);
  const locHi = new Uint32Array(nLoc);
  const locStart = new Uint32Array(nLoc);
  const locEnd = new Uint32Array(nLoc);
  const locLines = new Uint32Array(nLoc);
  let defaultType = 0;
  let iStr = 0;
  let iFn = 0;
  let iLoc = 0;
  let iST = 0;
  top.reset(0, buf.length);
  while (top.next()) {
    const f = top.field;
    if (top.wire !== 2) {
      if (f === P_DEFAULT_SAMPLE_TYPE) defaultType = top.num();
      continue;
    }
    if (f === P_STRING_TABLE) {
      strStart[iStr] = top.start;
      strEnd[iStr++] = top.stop;
    } else if (f === P_SAMPLE_TYPE) {
      let type = 0;
      let unit = 0;
      s.reset(top.start, top.stop);
      while (s.next()) {
        if (s.wire === 2) continue;
        if (s.field === 1) type = s.num();
        else if (s.field === 2) unit = s.num();
      }
      stType[iST] = type;
      stUnit[iST++] = unit;
    } else if (f === P_FUNCTION) {
      let lo = 0;
      let hi = 0;
      let name = 0;
      s.reset(top.start, top.stop);
      while (s.next()) {
        if (s.wire === 2) continue;
        if (s.field === 1) {
          lo = s.lo;
          hi = s.hi;
        } else if (s.field === 2) name = s.num();
      }
      fnLo[iFn] = lo;
      fnHi[iFn] = hi;
      fnName[iFn++] = name;
    } else if (f === P_LOCATION) {
      let lo = 0;
      let hi = 0;
      let lines = 0;
      s.reset(top.start, top.stop);
      while (s.next()) {
        if (s.field === 1 && s.wire !== 2) {
          lo = s.lo;
          hi = s.hi;
        } else if (s.field === 4 && s.wire === 2) {
          t.reset(s.start, s.stop);
          while (t.next()) {
            /* validate the line message */
          }
          lines++;
        }
      }
      locLo[iLoc] = lo;
      locHi[iLoc] = hi;
      locStart[iLoc] = top.start;
      locEnd[iLoc] = top.stop;
      locLines[iLoc++] = lines;
    }
  }
  if (nST === 0) throw bad("no sample types");

  const dec = new TextDecoder();
  // Frame names: decoded once per string index, and only their head: a name is cut to MAX_FRAME_NAME code points
  // (at most 4 bytes each), so at most 4 * MAX_FRAME_NAME + 4 bytes are ever decoded per name.
  const NAME_BYTES = 4 * MAX_FRAME_NAME + 4;
  const nameCache = new Map<number, string>();
  const cutNames = new Set<string>();
  const nameOf = (i: number): string => {
    if (!(i >= 0 && i < nStr)) return "";
    let v = nameCache.get(i);
    if (v === undefined) {
      const st = strStart[i] as number;
      const en = Math.min(strEnd[i] as number, st + NAME_BYTES);
      const full = dec.decode(buf.subarray(st, en));
      v = cutFrameName(full);
      if (v !== full || en < (strEnd[i] as number)) {
        if (v === full) v = `${full}…`; // unreachable in practice: NAME_BYTES always holds > MAX_FRAME_NAME points
        cutNames.add(v);
      }
      nameCache.set(i, v);
      if (stats) stats.stringsDecoded++;
    }
    return v;
  };
  // default_sample_type indexes the string table; it names a sample type. Unset (0) or unmatched → the last one.
  let idx = nST - 1;
  if (defaultType !== 0) {
    const hit = stType.indexOf(defaultType);
    if (hit >= 0) idx = hit;
  }
  // The unit names unitInfo knows are short: a longer unit string is unknown (count) and is not decoded.
  const ui = stUnit[idx] as number;
  const unitName =
    ui >= 0 && ui < nStr && (strEnd[ui] as number) - (strStart[ui] as number) <= 64
      ? dec.decode(buf.subarray(strStart[ui] as number, strEnd[ui] as number))
      : "";
  if (stats && unitName !== "") stats.stringsDecoded++;
  const { unit, scale } = unitInfo(unitName);

  const fnIndex = new IdIndex(fnLo, fnHi);
  const locIndex = new IdIndex(locLo, locHi);

  // A location's frames, root → leaf: line 0 is the innermost inlined call and the last line the caller, so the
  // lines are reversed. Only the root-most MAX_STACK_DEPTH lines are ever kept (the leaf-side ones are skipped by
  // count, not decoded). Built once per location, only for locations of kept samples.
  const frames = new Map<number, string[]>();
  const lineLo = new Uint32Array(MAX_STACK_DEPTH);
  const lineHi = new Uint32Array(MAX_STACK_DEPTH);
  const framesOf = (li: number): string[] => {
    const cached = frames.get(li);
    if (cached) return cached;
    const n = locLines[li] as number;
    const skip = n - Math.min(n, MAX_STACK_DEPTH);
    let aLo = 0;
    let aHi = 0;
    let k = 0;
    let got = 0;
    s.reset(locStart[li] as number, locEnd[li] as number);
    while (s.next()) {
      if (s.field === 3 && s.wire !== 2) {
        aLo = s.lo;
        aHi = s.hi;
      } else if (s.field === 4 && s.wire === 2 && k++ >= skip) {
        let lo = 0;
        let hi = 0;
        t.reset(s.start, s.stop);
        while (t.next()) {
          if (t.field === 1 && t.wire !== 2) {
            lo = t.lo;
            hi = t.hi;
          }
        }
        lineLo[got] = lo;
        lineHi[got++] = hi;
      }
    }
    if (stats) stats.linesMaterialized += got;
    let addr: string | undefined;
    const out = new Array<string>(Math.max(got, 1));
    for (let j = got - 1, o = 0; j >= 0; j--, o++) {
      const fi = fnIndex.find(lineLo[j] as number, lineHi[j] as number);
      const name = fi < 0 ? "" : nameOf(fnName[fi] as number);
      out[o] = name !== "" ? name : (addr ??= hex(aLo, aHi));
    }
    if (got === 0) out[0] = hex(aLo, aHi);
    frames.set(li, out);
    return out;
  };

  const samples: ProfileSample[] = [];
  let depthCut = false;
  let nameCut = false;
  let spent = false; // the frame budget refused a new sample: later samples only merge into kept ones
  let total = 0;
  let frameBudget = MAX_TOTAL_FRAMES;
  const idLo = new Uint32Array(MAX_STACK_DEPTH + 1);
  const idHi = new Uint32Array(MAX_STACK_DEPTH + 1);
  const walk = new Uint32Array(MAX_STACK_DEPTH + 1);
  // Samples with the same walked location sequence have the same kept stack: they merge (values summed, first-seen
  // order). Keyed by a hash of the walk, confirmed against the stored walk of each sample in the bucket. A bucket holds
  // at most MERGE_PROBE_CAP samples; a sample matching none of a full bucket stays a distinct sample (D-115).
  const byHash = new Map<number, number[]>();
  const walks: Array<Uint32Array | undefined> = []; // per kept sample; undefined when not in a bucket
  const need = MAX_STACK_DEPTH + 1;
  // Pass 2: the samples, in file order, scanned in place.
  top.reset(0, buf.length);
  while (top.next()) {
    if (top.field !== P_SAMPLE || top.wire !== 2) continue;
    const ss = top.start;
    const se = top.stop;
    // Scan 1: count the location ids (validated, not decoded) and pick the value of the chosen sample type.
    let nIds = 0;
    let nVal = 0;
    let vLo = 0;
    let vHi = 0;
    s.reset(ss, se);
    while (s.next()) {
      if (s.field === 1) nIds += s.wire === 2 ? countPacked(buf, s.start, s.stop) : 1;
      else if (s.field === 2) {
        if (s.wire !== 2) {
          if (nVal === idx) {
            vLo = s.lo;
            vHi = s.hi;
          }
          if (++nVal > nST) throw bad(`sample has more than ${nST} values (sample types)`);
        } else {
          for (let p = s.start; p < s.stop;) {
            p = varintAt(buf, p, s.stop);
            if (nVal === idx) {
              vLo = VLO;
              vHi = VHI;
            }
            if (++nVal > nST) throw bad(`sample has more than ${nST} values (sample types)`);
          }
        }
      }
    }
    // The pprof spec allows a short value list: missing values are 0. Values are int64 (two's complement).
    if (vHi >= 0x80000000 || (vLo === 0 && vHi === 0) || nIds === 0) continue;
    if (vHi >= 0x200000) throw bad("sample value is too large");
    const value = scaled(vHi * 4294967296 + vLo, scale, unit, "pprof");

    // Location ids are leaf-first. Walking from the root, a sample keeps at most MAX_STACK_DEPTH frames; one more
    // tells whether it is cut. Each location yields ≥ 1 frame, so only the root-most MAX_STACK_DEPTH + 1 ids are
    // decoded; the leaf-side rest is skipped unvalidated (D-115).
    const K = Math.min(nIds, need);
    readIdWindow(buf, ss, se, nIds - K, idLo, idHi);
    if (stats) stats.idsDecoded += K;
    let sum = 0;
    let w = 0;
    let h = 0x811c9dc5;
    for (let i = K - 1; i >= 0 && sum < need; i--) {
      const li = locIndex.find(idLo[i] as number, idHi[i] as number);
      if (li < 0)
        throw bad(
          `sample references unknown location ${dec64(idLo[i] as number, idHi[i] as number)}`,
        );
      walk[w++] = li;
      h = Math.imul(h ^ li, 0x01000193);
      sum += Math.max(1, locLines[li] as number);
    }
    const key = (h >>> 0) * 1048576 + (w & 0xfffff);
    const bucket = byHash.get(key);
    let hit = -1;
    if (bucket !== undefined) {
      for (const k of bucket) {
        if (stats) stats.probes++;
        const kw = walks[k] as Uint32Array;
        if (kw.length !== w) continue;
        let same = true;
        for (let j = 0; j < w && same; j++) same = kw[j] === walk[j];
        if (same) {
          hit = k;
          break;
        }
      }
    }
    if (hit >= 0) {
      total = addSafe(total, value, "pprof");
      (samples[hit] as ProfileSample).value += value;
      continue;
    }
    if (spent) continue;
    const len = Math.min(sum, MAX_STACK_DEPTH);
    if (len + SAMPLE_FRAME_COST > frameBudget) {
      // Total-frames budget across samples (Q02): inlined-line expansion can multiply frames far past the input.
      depthCut = true;
      spent = true;
      continue;
    }
    frameBudget -= len + SAMPLE_FRAME_COST;
    let stack: string[];
    const first = framesOf(walk[0] as number);
    if (w === 1 && first.length === len)
      stack = first; // one fully-taken location: share its cached frames
    else {
      stack = new Array<string>(len);
      let o = 0;
      for (let j = 0; j < w && o < len; j++) {
        const fr = j === 0 ? first : framesOf(walk[j] as number);
        const take = Math.min(fr.length, len - o);
        for (let q = 0; q < take; q++) stack[o++] = fr[q] as string;
      }
    }
    if (sum > MAX_STACK_DEPTH) depthCut = true; // the root-most MAX_STACK_DEPTH frames are kept
    if (!nameCut && cutNames.size > 0) for (const f of stack) if (cutNames.has(f)) nameCut = true;
    total = addSafe(total, value, "pprof");
    const at = samples.length;
    samples.push({ stack, value });
    if (bucket === undefined) byHash.set(key, [at]);
    else if (bucket.length < MERGE_PROBE_CAP) bucket.push(at);
    else {
      walks.push(undefined); // a full bucket: kept unmerged, not probed by later samples
      continue;
    }
    walks.push(walk.slice(0, w));
  }
  return { samples, unit, truncation: profileTruncation(depthCut, nameCut) };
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
    // D-117: on success, a throw or an early stop, neither stream outlives the call.
    src.destroy();
    gz.destroy();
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
    const { samples, unit, truncation } = decodePprof(buf);
    return {
      format: "pprof",
      dataset: {
        kind: "profile",
        samples,
        unit,
        truncation,
      },
    };
  },
};
