import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, JsonValue, ProfileSample, Truncation } from "@miraviz/core";
import {
  MAX_CPUPROFILE_SAMPLES,
  MAX_PROFILE_ENTRIES,
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  NumList,
  SAMPLE_FRAME_COST,
  addSafe,
  cutFrameName,
  headText,
  profileTruncation,
  scaled,
} from "./profile-common.js";

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid cpuprofile: ${detail}`);
}
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const cpuprofileAdapter: Adapter = {
  format: "cpuprofile",
  kind: "profile",
  detect({ head }) {
    try {
      const t = headText(head);
      if (!/^\s*\{/.test(t) || !t.includes('"nodes"')) return false;
      if (t.includes('"samples"') && t.includes('"timeDeltas"')) return true;
      // The sample arrays follow a long node list; a full head may end before them.
      return head.byteLength >= 65536 && t.includes('"callFrame"');
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    // Node entries and `children` listings are kept in input order in typed lists; ids are renumbered later by a
    // sort, never hashed (D-132: attacker-chosen numeric Map keys can share one V8 hash chain).
    const ids = new NumList();
    const names: string[] = [];
    const parents = new NumList(); // explicit `parent`, NaN when absent
    const cut: boolean[] = [];
    const childIds = new NumList();
    const childOwners = new NumList();
    const samples = new NumList();
    const deltas = new NumList();

    for await (const ev of streamJsonArray(input, [["nodes"], ["samples"], ["timeDeltas"]], {
      maxBytes: opts.maxBytes,
      maxElementBytes: MAX_CPUPROFILE_ELEMENT_BYTES,
    })) {
      const [key, idx] = ev.path;
      if (typeof idx !== "number") {
        continue;
      }
      if (key === "nodes") {
        const n = ev.value;
        if (!isObj(n) || typeof n.id !== "number" || !Number.isInteger(n.id)) {
          throw bad(`node ${idx} has no integer id`);
        }
        if (ids.length >= MAX_PROFILE_ENTRIES) throw bad(`more than ${MAX_PROFILE_ENTRIES} nodes`);
        const cf = n.callFrame;
        const fn = isObj(cf) && typeof cf.functionName === "string" ? cf.functionName : "";
        const name = fn === "" ? "(anonymous)" : cutFrameName(fn);
        ids.push(n.id);
        names.push(name);
        cut.push(name !== fn && fn !== "");
        parents.push(typeof n.parent === "number" ? n.parent : NaN);
        if (Array.isArray(n.children)) {
          for (const c of n.children) {
            if (typeof c !== "number") throw bad(`node ${idx} has a non-numeric child`);
            if (childIds.length >= MAX_PROFILE_ENTRIES) {
              throw bad(`more than ${MAX_PROFILE_ENTRIES} child listings`);
            }
            childIds.push(c);
            childOwners.push(n.id);
          }
        }
      } else if (key === "samples") {
        if (typeof ev.value !== "number") throw bad(`sample ${idx} is not a node id`);
        if (samples.length >= MAX_CPUPROFILE_SAMPLES) {
          throw bad(`more than ${MAX_CPUPROFILE_SAMPLES} samples`);
        }
        samples.push(ev.value);
      } else if (key === "timeDeltas") {
        if (typeof ev.value !== "number" || !Number.isFinite(ev.value)) {
          throw bad(`timeDeltas ${idx} is not a number`);
        }
        if (deltas.length >= MAX_CPUPROFILE_SAMPLES) {
          throw bad(`more than ${MAX_CPUPROFILE_SAMPLES} timeDeltas`);
        }
        deltas.push(ev.value);
      }
    }
    if (ids.length === 0) throw bad("no nodes");
    if (samples.length !== deltas.length) throw bad("samples and timeDeltas differ in length");
    const out = cpuprofileSamples({
      ids,
      names,
      parents,
      cut,
      childIds,
      childOwners,
      samples,
      deltas,
    });
    return {
      format: "cpuprofile",
      dataset: {
        kind: "profile",
        samples: out.samples,
        unit: "cpu-ns",
        truncation: out.truncation,
      },
    };
  },
};

/** One `nodes` element of a `.cpuprofile` is at most this many UTF-8 bytes (D-129): nodes are small, and the
 *  children lists are capped at MAX_PROFILE_ENTRIES listings anyway. */
export const MAX_CPUPROFILE_ELEMENT_BYTES = 64 * 1024 * 1024;

/** A read-only numeric sequence (an array or a NumList). */
export interface NumSeq {
  readonly length: number;
  at(i: number): number | undefined;
}

/** The parsed `.cpuprofile` tables, in input order. */
export interface CpuprofileParts {
  /** node entries: id, function name (already cut), explicit `parent` (NaN when absent), name-was-cut flag */
  ids: NumSeq;
  names: readonly string[];
  parents: NumSeq;
  cut?: readonly boolean[];
  /** `children` listings: the listed child id and the id of the node that lists it. The first listing of a child
   *  sets its parent; an explicit `parent` takes precedence */
  childIds: NumSeq;
  childOwners: NumSeq;
  /** sample node ids and their time deltas (µs), same length */
  samples: NumSeq;
  deltas: NumSeq;
}

/** Work counters for tests (structural bounds, not timing). */
export interface CpuprofileStats {
  /** stack arrays built */
  stacksBuilt: number;
  /** frames in the stack arrays built */
  framesBuilt: number;
  /** id comparisons (sort comparator calls plus binary-search steps): O(n log n), never a hash chain (D-132) */
  compares?: number;
}

/** Raw node id → dense node index, without hashing (D-132). Duplicate ids share one dense node. Ids 1..n in input
 *  order (what V8 writes) need no index; others use a sorted permutation and binary search, as pprof's IdIndex. */
class NodeIndex {
  /** dense node per entry */
  readonly ofEntry: Int32Array;
  /** number of distinct ids */
  readonly size: number;
  private readonly sorted: Float64Array | null; // distinct ids ascending (null: dense 1..n)
  private readonly denseOfSorted: Int32Array | null;
  constructor(
    ids: NumSeq,
    private readonly stats?: CpuprofileStats,
  ) {
    const n = ids.length;
    let dense = true;
    for (let i = 0; i < n && dense; i++) dense = ids.at(i) === i + 1;
    this.ofEntry = new Int32Array(n);
    if (dense) {
      for (let i = 0; i < n; i++) this.ofEntry[i] = i;
      this.size = n;
      this.sorted = null;
      this.denseOfSorted = null;
      return;
    }
    const raw = new Float64Array(n);
    for (let i = 0; i < n; i++) raw[i] = ids.at(i) as number;
    const perm = new Uint32Array(n);
    for (let i = 0; i < n; i++) perm[i] = i;
    perm.sort((a, b) => {
      if (stats) stats.compares = (stats.compares ?? 0) + 1;
      return (raw[a] as number) - (raw[b] as number) || a - b;
    });
    // Dense indices in first-seen order: a group of equal ids takes the index of its first entry's rank.
    const groupOf = new Int32Array(n); // per sorted position: group number
    let groups = 0;
    for (let k = 0; k < n; k++) {
      if (k > 0 && raw[perm[k] as number] !== raw[perm[k - 1] as number]) groups++;
      groupOf[k] = groups;
    }
    groups = n === 0 ? 0 : groups + 1;
    const sorted = new Float64Array(groups);
    const firstEntry = new Int32Array(groups).fill(-1);
    for (let k = 0; k < n; k++) {
      const g = groupOf[k] as number;
      const e = perm[k] as number;
      sorted[g] = raw[e] as number;
      if (firstEntry[g] === -1) firstEntry[g] = e; // perm is stable within a group: the first is the earliest
    }
    // Rank groups by their first entry (input order) → dense index.
    const isFirst = new Uint8Array(n);
    for (let g = 0; g < groups; g++) isFirst[firstEntry[g] as number] = 1;
    const denseOfEntryFirst = new Int32Array(n).fill(-1);
    let d = 0;
    for (let e = 0; e < n; e++) if (isFirst[e] === 1) denseOfEntryFirst[e] = d++;
    const denseOfSorted = new Int32Array(groups);
    for (let g = 0; g < groups; g++) {
      denseOfSorted[g] = denseOfEntryFirst[firstEntry[g] as number] as number;
    }
    for (let k = 0; k < n; k++) {
      this.ofEntry[perm[k] as number] = denseOfSorted[groupOf[k] as number] as number;
    }
    this.size = groups;
    this.sorted = sorted;
    this.denseOfSorted = denseOfSorted;
  }
  /** Dense index of a raw id, or -1 when no node has it. */
  find(id: number): number {
    const { sorted, denseOfSorted, stats } = this;
    if (sorted === null) return Number.isInteger(id) && id >= 1 && id <= this.size ? id - 1 : -1;
    let a = 0;
    let b = sorted.length;
    while (a < b) {
      if (stats) stats.compares = (stats.compares ?? 0) + 1;
      const m = (a + b) >>> 1;
      if ((sorted[m] as number) < id) a = m + 1;
      else b = m;
    }
    return a < sorted.length && sorted[a] === id
      ? ((denseOfSorted as Int32Array)[a] as number)
      : -1;
  }
}

/** Turns the tables into samples (one per node, in first-seen order). A kept sample is charged its stack length
 *  against MAX_TOTAL_FRAMES before its stack is built; stacks are built once per node (or depth-cap ancestor) and
 *  shared (D-115). Node ids are renumbered by sorting, never hashed (D-132). */
export function cpuprofileSamples(
  p: CpuprofileParts,
  stats?: CpuprofileStats,
): { samples: ProfileSample[]; truncation: Truncation } {
  const { samples, deltas } = p;
  const index = new NodeIndex(p.ids, stats);
  const n = index.size;
  // Per dense node: name and cut flag of the last entry with its id; explicit parent of the last entry that has one.
  const nameOf = new Array<string>(n);
  const cutOf = new Uint8Array(n);
  const NONE = -1;
  const UNKNOWN = -2; // explicit parent naming no node: an error once walked
  const up = new Int32Array(n).fill(NONE);
  const unknownParent = new Float64Array(n); // the raw id behind UNKNOWN, for the message
  const hasExplicit = new Uint8Array(n);
  for (let e = 0; e < p.ids.length; e++) {
    const d = index.ofEntry[e] as number;
    nameOf[d] = p.names[e] as string;
    cutOf[d] = p.cut?.[e] === true ? 1 : 0;
    const raw = p.parents.at(e) as number;
    if (!Number.isNaN(raw)) {
      const pd = index.find(raw);
      up[d] = pd >= 0 ? pd : UNKNOWN;
      if (pd < 0) unknownParent[d] = raw;
      hasExplicit[d] = 1;
    }
  }
  // The first listing of a child sets its parent unless it has an explicit one. Listings of unknown ids are never
  // walked, so they are ignored.
  const listed = new Uint8Array(n);
  for (let i = 0; i < p.childIds.length; i++) {
    const c = index.find(p.childIds.at(i) as number);
    if (c < 0 || listed[c] === 1) continue;
    listed[c] = 1;
    if (hasExplicit[c] === 0) up[c] = index.find(p.childOwners.at(i) as number);
  }

  // Per node (memoised for every node on a walked chain, so the walks are amortised linear): depth (0 = not yet
  // known), and `anc`, the node whose stack is this node's kept (root-most MAX_STACK_DEPTH) stack. A node deeper
  // than the cap shares the array of its depth-cap ancestor.
  const depth = new Int32Array(n);
  const anc = new Int32Array(n);
  const mark = new Int32Array(n); // walk number that put the node on the current chain
  let walkNo = 0;
  const chain: number[] = [];
  const resolve = (id: number): number => {
    const start = index.find(id);
    if (start < 0) throw bad(`unknown node id ${String(id).slice(0, 40)}`);
    if (depth[start] !== 0) return start;
    walkNo++;
    chain.length = 0;
    let cur = start;
    for (;;) {
      if (mark[cur] === walkNo) throw bad(`node ${String(id).slice(0, 40)} is its own ancestor`);
      mark[cur] = walkNo;
      chain.push(cur);
      const next = up[cur] as number;
      if (next === UNKNOWN) {
        throw bad(`unknown node id ${String(unknownParent[cur]).slice(0, 40)}`);
      }
      if (next === NONE || depth[next] !== 0) break;
      cur = next;
    }
    const top = up[chain[chain.length - 1] as number] as number;
    let aboveDepth = top >= 0 ? (depth[top] as number) : 0;
    let aboveAnc = top >= 0 ? (anc[top] as number) : -1;
    for (let k = chain.length - 1; k >= 0; k--) {
      const node = chain[k] as number;
      const dd = aboveDepth + 1;
      const a = dd <= MAX_STACK_DEPTH ? node : aboveAnc;
      depth[node] = dd;
      anc[node] = a;
      aboveDepth = dd;
      aboveAnc = a;
    }
    return start;
  };
  let nameCut = false;
  const stacks = new Array<string[] | undefined>(n); // only for nodes that carry kept samples
  const stackOf = (a: number): string[] => {
    const hit = stacks[a];
    if (hit) return hit;
    const out: string[] = [];
    for (let c = a; c >= 0; c = up[c] as number) {
      out.push(nameOf[c] as string);
      if (cutOf[c] === 1) nameCut = true;
    }
    out.reverse();
    stacks[a] = out;
    if (stats) {
      stats.stacksBuilt++;
      stats.framesBuilt += out.length;
    }
    return out;
  };

  // Samples of one node share a stack; their values are summed in first-seen node order.
  const out: ProfileSample[] = [];
  const sampleOf = new Int32Array(n).fill(-1);
  let total = 0;
  let depthCut = false;
  let spent = false;
  let frameBudget = MAX_TOTAL_FRAMES;
  for (let i = 0; i < samples.length; i++) {
    const ns = scaled(deltas.at(i) as number, 1000, "cpu-ns", "cpuprofile");
    const d = resolve(samples.at(i) as number); // also validates the node
    if (ns <= 0) continue;
    const at = sampleOf[d] as number;
    if (at >= 0) {
      total = addSafe(total, ns, "cpuprofile");
      (out[at] as ProfileSample).value += ns;
      continue;
    }
    if (spent) continue;
    // Every kept sample is charged its own length, shared array or not: downstream stages walk each sample's stack.
    const dep = depth[d] as number;
    const len = Math.min(dep, MAX_STACK_DEPTH) + SAMPLE_FRAME_COST;
    if (len > frameBudget) {
      depthCut = true; // total-frames budget spent: this and later new nodes are dropped, unbuilt (D-115)
      spent = true;
      continue;
    }
    frameBudget -= len;
    if (dep > MAX_STACK_DEPTH) depthCut = true; // only for kept samples
    total = addSafe(total, ns, "cpuprofile");
    sampleOf[d] = out.length;
    out.push({ stack: stackOf(anc[d] as number), value: ns });
  }
  return { samples: out, truncation: profileTruncation(depthCut, nameCut) };
}
