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
    const names = new Map<number, string>();
    const parent = new Map<number, number>();
    const childParent = new Map<number, number>();
    const cutNames = new Set<string>();
    let haveNodes = false;
    const samples = new NumList();
    const deltas = new NumList();

    for await (const ev of streamJsonArray(input, [["nodes"], ["samples"], ["timeDeltas"]], {
      maxBytes: opts.maxBytes,
    })) {
      const [key, idx] = ev.path;
      if (typeof idx !== "number") {
        continue;
      }
      if (key === "nodes") {
        haveNodes = true;
        const n = ev.value;
        if (!isObj(n) || typeof n.id !== "number" || !Number.isInteger(n.id)) {
          throw bad(`node ${idx} has no integer id`);
        }
        const cf = n.callFrame;
        const fn = isObj(cf) && typeof cf.functionName === "string" ? cf.functionName : "";
        const name = fn === "" ? "(anonymous)" : cutFrameName(fn);
        if (name !== fn && fn !== "") cutNames.add(name);
        names.set(n.id, name);
        if (names.size > MAX_PROFILE_ENTRIES) throw bad(`more than ${MAX_PROFILE_ENTRIES} nodes`);
        if (typeof n.parent === "number") parent.set(n.id, n.parent);
        if (Array.isArray(n.children)) {
          for (const c of n.children) {
            if (typeof c !== "number") throw bad(`node ${idx} has a non-numeric child`);
            // The first listing wins; an explicit `parent` field wins over any listing.
            if (!childParent.has(c)) {
              if (childParent.size >= MAX_PROFILE_ENTRIES) {
                throw bad(`more than ${MAX_PROFILE_ENTRIES} child ids`);
              }
              childParent.set(c, n.id);
            }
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
    if (!haveNodes) throw bad("no nodes");
    if (samples.length !== deltas.length) throw bad("samples and timeDeltas differ in length");
    const out = cpuprofileSamples({ names, parent, childParent, samples, deltas, cutNames });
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

/** The parsed `.cpuprofile` tables. */
export interface CpuprofileParts {
  /** node id → function name */
  names: Map<number, string>;
  /** explicit `parent` fields */
  parent: Map<number, number>;
  /** parent derived from `children` lists (first listing); an explicit `parent` takes precedence */
  childParent: Map<number, number>;
  /** sample node ids and their time deltas (µs), same length */
  samples: { length: number; at(i: number): number | undefined };
  deltas: { length: number; at(i: number): number | undefined };
  /** frame names that were cut to MAX_FRAME_NAME code points */
  cutNames?: Set<string>;
}

/** Work counters for tests (structural bounds, not timing). */
export interface CpuprofileStats {
  /** stack arrays built */
  stacksBuilt: number;
  /** frames in the stack arrays built */
  framesBuilt: number;
}

/** Turns the tables into samples (one per node, in first-seen order). A kept sample is charged its stack length
 *  against MAX_TOTAL_FRAMES before its stack is built; stacks are built once per node (or depth-cap ancestor) and
 *  shared (D-115). */
export function cpuprofileSamples(
  p: CpuprofileParts,
  stats?: CpuprofileStats,
): { samples: ProfileSample[]; truncation: Truncation } {
  const { names, parent, childParent, samples, deltas } = p;
  const cutNames = p.cutNames ?? new Set<string>();
  let nameCut = false;
  const up = (c: number): number | undefined => {
    const e = parent.get(c);
    return e !== undefined ? e : childParent.get(c);
  };

  // Per node (memoised for every node on a walked chain, so the walks are amortised linear): depth, and `anc`,
  // the node whose stack is this node's kept (root-most MAX_STACK_DEPTH) stack. A node deeper than the cap
  // shares the array of its depth-cap ancestor.
  const info = new Map<number, { depth: number; anc: number }>();
  const resolve = (id: number): { depth: number; anc: number } => {
    const known = info.get(id);
    if (known) return known;
    const chain: number[] = [];
    const seen = new Set<number>();
    let cur: number | undefined = id;
    for (; cur !== undefined && !info.has(cur); cur = up(cur)) {
      if (!names.has(cur)) throw bad(`unknown node id ${cur}`);
      if (seen.has(cur)) throw bad(`node ${cur} is its own ancestor`);
      seen.add(cur);
      chain.push(cur);
    }
    let above = cur === undefined ? undefined : info.get(cur);
    for (let k = chain.length - 1; k >= 0; k--) {
      const n = chain[k] as number;
      const depth = (above?.depth ?? 0) + 1;
      above = { depth, anc: depth <= MAX_STACK_DEPTH ? n : (above as { anc: number }).anc };
      info.set(n, above);
    }
    return info.get(id) as { depth: number; anc: number };
  };
  const stacks = new Map<number, string[]>(); // only for nodes that carry kept samples
  const stackOf = (anc: number): string[] => {
    const hit = stacks.get(anc);
    if (hit) return hit;
    const out: string[] = [];
    for (let c: number | undefined = anc; c !== undefined; c = up(c)) {
      out.push(names.get(c) as string);
    }
    out.reverse();
    stacks.set(anc, out);
    if (!nameCut && cutNames.size > 0) for (const f of out) if (cutNames.has(f)) nameCut = true;
    if (stats) {
      stats.stacksBuilt++;
      stats.framesBuilt += out.length;
    }
    return out;
  };

  // Samples of one node share a stack; their values are summed in first-seen node order.
  const byNode = new Map<number, ProfileSample>();
  let total = 0;
  let cut = false;
  let spent = false;
  let frameBudget = MAX_TOTAL_FRAMES;
  for (let i = 0; i < samples.length; i++) {
    const id = samples.at(i) as number;
    const ns = scaled(deltas.at(i) as number, 1000, "cpu-ns", "cpuprofile");
    const r = resolve(id); // also validates the node
    if (ns <= 0) continue;
    const hit = byNode.get(id);
    if (hit) {
      total = addSafe(total, ns, "cpuprofile");
      hit.value += ns;
      continue;
    }
    if (spent) continue;
    // Every kept sample is charged its own length, shared array or not: downstream stages walk each sample's stack.
    const len = Math.min(r.depth, MAX_STACK_DEPTH) + SAMPLE_FRAME_COST;
    if (len > frameBudget) {
      cut = true; // total-frames budget spent: this and later new nodes are dropped, unbuilt (D-115)
      spent = true;
      continue;
    }
    frameBudget -= len;
    if (r.depth > MAX_STACK_DEPTH) cut = true; // only for kept samples
    total = addSafe(total, ns, "cpuprofile");
    byNode.set(id, { stack: stackOf(r.anc), value: ns });
  }
  return { samples: [...byNode.values()], truncation: profileTruncation(cut, nameCut) };
}
