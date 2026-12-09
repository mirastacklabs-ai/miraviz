// Helpers shared by the profile adapters (PR1). The byte cap is MT1's shared `countBytes`.
import { MiravizError } from "@miraviz/core";
import type { ProfileUnit, Truncation } from "@miraviz/core";
import { countBytes } from "../util/bytes.js";

export const NO_TRUNCATION: Truncation = { truncated: false, hits: [] };

/** Concatenates the (capped) input into one buffer. */
export async function collect(
  input: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of countBytes(input, maxBytes)) {
    parts.push(chunk);
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

export function parseError(format: string, detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid ${format}: ${detail}`);
}

/** Time unit name → cpu-ns scale; bytes → bytes; anything else → count (contracts §5.1.2). */
export function unitInfo(unit: string): { unit: ProfileUnit; scale: number } {
  switch (unit) {
    case "nanoseconds":
      return { unit: "cpu-ns", scale: 1 };
    case "microseconds":
      return { unit: "cpu-ns", scale: 1e3 };
    case "milliseconds":
      return { unit: "cpu-ns", scale: 1e6 };
    case "seconds":
      return { unit: "cpu-ns", scale: 1e9 };
    case "bytes":
      return { unit: "bytes", scale: 1 };
    default:
      return { unit: "count", scale: 1 };
  }
}

/** Deepest stack kept from any profile format (frames). A deeper stack is cut to its root-most frames and flagged
 *  with `STACK_DEPTH_TRUNCATION` (plan §5.3, D-115). */
export const MAX_STACK_DEPTH = 100_000;

/** Frame budget of one profile: every kept (distinct) sample costs its kept stack length plus SAMPLE_FRAME_COST
 *  (after inlined-line expansion). A new sample past the budget is dropped and flagged with `maxStackDepth`; later
 *  samples only merge into kept ones (D-115). */
export const MAX_TOTAL_FRAMES = 2_000_000;

/** Fixed budget charge per kept sample, for the per-sample overhead (object, array) beyond its frames (D-115). */
export const SAMPLE_FRAME_COST = 8;

/** Stored samples compared per merge-hash bucket (D-115). A bucket keeps at most this many samples; a sample that
 *  matches none of a full bucket is kept as a new distinct sample (charged like any other) and not added to it, so
 *  constructed hash collisions cost O(MERGE_PROBE_CAP) per sample, never a scan of every colliding sample. Identical
 *  stacks may then stay unmerged, which changes no flame graph or total. Deterministic (no seed). */
export const MERGE_PROBE_CAP = 8;

/** Longest frame name kept, in code points. A longer name keeps its first MAX_FRAME_NAME code points plus "…" and
 *  flags `maxFrameNameLength` (D-115). */
export const MAX_FRAME_NAME = 1024;

/** `name` cut to MAX_FRAME_NAME code points plus "…", or `name` itself when it fits. */
export function cutFrameName(name: string): string {
  if (name.length <= MAX_FRAME_NAME) return name;
  let cp = 0;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < name.length) {
      const d = name.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        if (cp === MAX_FRAME_NAME) return `${name.slice(0, i)}…`;
        cp++;
        i++;
        continue;
      }
    }
    if (cp === MAX_FRAME_NAME) return `${name.slice(0, i)}…`;
    cp++;
  }
  return name;
}

/** The truncation of a profile: `maxFrameNameLength` and/or `maxStackDepth` hits, in limit-name order. */
export function profileTruncation(depthCut: boolean, nameCut: boolean): Truncation {
  if (!depthCut && !nameCut) return NO_TRUNCATION;
  const hits: Truncation["hits"] = [];
  if (nameCut) hits.push({ limit: "maxFrameNameLength", max: MAX_FRAME_NAME });
  if (depthCut) hits.push({ limit: "maxStackDepth", max: MAX_STACK_DEPTH });
  return { truncated: true, hits };
}

/** A growable Float64Array (doubling), for long numeric arrays without per-element JS-array overhead. */
export class NumList {
  private buf = new Float64Array(1024);
  length = 0;
  push(v: number): void {
    if (this.length === this.buf.length) {
      const next = new Float64Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = v;
  }
  at(i: number): number {
    return this.buf[i] as number;
  }
}

/** Entries per table of one profile (pprof strings, functions, locations, sample types; `.cpuprofile` nodes). More is
 *  E_PARSE. Bounds the index memory to a few tens of MB per table whatever the input (D-115). */
export const MAX_PROFILE_ENTRIES = 1 << 22;
/** Open frames and trie nodes an evented speedscope profile may hold (D-185); the whole-profile path never meets it. */
export const MAX_EVENTED_ENTRIES = 1 << 22;

/** Samples (and timeDeltas) of one `.cpuprofile`. More is E_PARSE; keeps both arrays far below V8's array-length
 *  limit (D-115). */
export const MAX_CPUPROFILE_SAMPLES = 1 << 25;

export const STACK_DEPTH_TRUNCATION: Truncation = {
  truncated: true,
  hits: [{ limit: "maxStackDepth", max: MAX_STACK_DEPTH }],
};

/** Scales a raw sample value to the dataset unit. The value must be finite; cpu-ns values are rounded to
 *  integers (count/bytes are left as given); the result must not exceed Number.MAX_SAFE_INTEGER. */
export function scaled(value: number, scale: number, unit: ProfileUnit, format: string): number {
  if (!Number.isFinite(value)) throw parseError(format, "sample value is not a finite number");
  const v = unit === "cpu-ns" ? Math.round(value * scale) : value * scale;
  if (Math.abs(v) > Number.MAX_SAFE_INTEGER) throw parseError(format, "sample value is too large");
  return v;
}

/** Adds to a running sum, throwing E_PARSE when it passes Number.MAX_SAFE_INTEGER. */
export function addSafe(sum: number, add: number, format: string): number {
  const s = sum + add;
  if (s > Number.MAX_SAFE_INTEGER) throw parseError(format, "sample values sum past 2^53 - 1");
  return s;
}

/** Decodes the head as UTF-8 text, tolerating a cut multi-byte tail; strips a BOM. */
export function headText(head: Uint8Array): string {
  const t = new TextDecoder("utf-8").decode(head);
  return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
}

/** A growable Int32Array (doubling). */
export class IntList {
  private buf: Int32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.buf = new Int32Array(Math.max(capacity, 16));
  }
  push(v: number): void {
    if (this.length === this.buf.length) {
      const next = new Int32Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = v;
  }
  at(i: number): number {
    return this.buf[i] as number;
  }
  set(i: number, v: number): void {
    this.buf[i] = v;
  }
  pop(): number {
    return this.buf[--this.length] as number;
  }
}

/** 32-bit FNV-1a step over one integer (deterministic, no seed). */
export const fnvStep = (h: number, v: number): number => Math.imul(h ^ v, 0x01000193);
export const FNV_SEED = 0x811c9dc5;

/** Bucket of a 32-bit hash in a table of `mask + 1` buckets (a bijective mix of `h`, then the low bits). */
export function probeSlot(h: number, mask: number): number {
  let x = h ^ (h >>> 16);
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  return x & mask;
}

/** Most buckets of a ProbeTable (2^22: a 16 MiB head array). */
export const PROBE_MAX_BUCKETS = 1 << 22;
/** Longest chain of one bucket; a fuller bucket makes the table grow, up to PROBE_MAX_BUCKETS. */
export const PROBE_SLOT_CAP = 64;

/** A deterministic hash index from a 32-bit hash to caller ids (D-130). Lookups are exact: a bucket that would pass
 *  PROBE_SLOT_CAP entries makes the table double (as does a load factor over 3/4), so ids sharing a bucket but not a
 *  hash are never dropped. An id is refused (not stored: it stays valid for the caller but is never found again, so
 *  identical stacks stay unmerged, which changes no flame graph or total) only when MERGE_PROBE_CAP stored ids
 *  already share its full 32-bit hash, as pprof's merge (D-115), or when its bucket is full at PROBE_MAX_BUCKETS.
 *  Honest input meets neither (8-way full-hash collisions, or 64 ids in one of 4M buckets); constructed input costs at
 *  most PROBE_SLOT_CAP hash compares and MERGE_PROBE_CAP equality checks per lookup. No JS Map, no seed. */
export class ProbeTable {
  private head: Int32Array;
  private count: Uint8Array;
  private mask: number;
  private readonly ids = new IntList();
  private readonly hashes = new IntList();
  private readonly links = new IntList();
  constructor(bits = 10) {
    this.head = new Int32Array(1 << bits).fill(-1);
    this.count = new Uint8Array(1 << bits);
    this.mask = (1 << bits) - 1;
  }
  /** Buckets in use now (for tests). */
  get buckets(): number {
    return this.head.length;
  }
  /** The first stored id for hash `h` that `eq` accepts, else -1. */
  find(h: number, eq: (id: number) => boolean): number {
    const hh = h | 0;
    for (let s = this.head[probeSlot(hh, this.mask)] as number; s >= 0; s = this.links.at(s)) {
      if (this.hashes.at(s) === hh && eq(this.ids.at(s))) return this.ids.at(s);
    }
    return -1;
  }
  /** Stores `id` under hash `h`; false when it is refused (see the class note). */
  add(h: number, id: number): boolean {
    const hh = h | 0;
    let b = probeSlot(hh, this.mask);
    let same = 0;
    for (let s = this.head[b] as number; s >= 0; s = this.links.at(s)) {
      if (this.hashes.at(s) === hh) same++;
    }
    if (same >= MERGE_PROBE_CAP) return false;
    while ((this.count[b] as number) >= PROBE_SLOT_CAP) {
      if (this.head.length >= PROBE_MAX_BUCKETS) return false;
      this.grow();
      b = probeSlot(hh, this.mask);
    }
    this.link(this.ids.length, b);
    this.ids.push(id);
    this.hashes.push(hh);
    if (this.ids.length > (this.head.length >>> 2) * 3 && this.head.length < PROBE_MAX_BUCKETS) {
      this.grow();
    }
    return true;
  }
  private link(slot: number, b: number): void {
    if (slot === this.links.length) this.links.push(this.head[b] as number);
    else this.links.set(slot, this.head[b] as number);
    this.head[b] = slot;
    this.count[b] = (this.count[b] as number) + 1;
  }
  /** Doubles the buckets and relinks every stored slot (a bucket only splits). */
  private grow(): void {
    const size = this.head.length * 2;
    this.head = new Int32Array(size).fill(-1);
    this.count = new Uint8Array(size);
    this.mask = size - 1;
    for (let s = 0; s < this.ids.length; s++) this.link(s, probeSlot(this.hashes.at(s), this.mask));
  }
}
