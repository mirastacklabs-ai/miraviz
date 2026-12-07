import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, JsonValue, ProfileSample } from "@miraviz/core";
import {
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  NO_TRUNCATION,
  STACK_DEPTH_TRUNCATION,
  addSafe,
  headText,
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
    const children: Array<[number, number]> = [];
    let haveNodes = false;
    const samples: number[] = [];
    const deltas: number[] = [];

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
        names.set(n.id, fn === "" ? "(anonymous)" : fn);
        if (typeof n.parent === "number") parent.set(n.id, n.parent);
        if (Array.isArray(n.children)) {
          for (const c of n.children) {
            if (typeof c !== "number") throw bad(`node ${idx} has a non-numeric child`);
            children.push([c, n.id]);
          }
        }
      } else if (key === "samples") {
        if (typeof ev.value !== "number") throw bad(`sample ${idx} is not a node id`);
        samples.push(ev.value);
      } else if (key === "timeDeltas") {
        if (typeof ev.value !== "number" || !Number.isFinite(ev.value)) {
          throw bad(`timeDeltas ${idx} is not a number`);
        }
        deltas.push(ev.value);
      }
    }
    if (!haveNodes) throw bad("no nodes");
    if (samples.length !== deltas.length) throw bad("samples and timeDeltas differ in length");
    for (const [c, p] of children) if (!parent.has(c)) parent.set(c, p);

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
      for (; cur !== undefined && !info.has(cur); cur = parent.get(cur)) {
        if (!names.has(cur)) throw bad(`unknown node id ${cur}`);
        if (seen.has(cur)) throw bad(`node ${cur} is its own ancestor`);
        seen.add(cur);
        chain.push(cur);
      }
      let up = cur === undefined ? undefined : info.get(cur);
      for (let k = chain.length - 1; k >= 0; k--) {
        const n = chain[k] as number;
        const depth = (up?.depth ?? 0) + 1;
        up = { depth, anc: depth <= MAX_STACK_DEPTH ? n : (up as { anc: number }).anc };
        info.set(n, up);
      }
      return info.get(id) as { depth: number; anc: number };
    };
    const stacks = new Map<number, string[]>(); // only for nodes that carry kept samples
    const stackOf = (anc: number): string[] => {
      const hit = stacks.get(anc);
      if (hit) return hit;
      const out: string[] = [];
      for (let c: number | undefined = anc; c !== undefined; c = parent.get(c)) {
        out.push(names.get(c) as string);
      }
      out.reverse();
      stacks.set(anc, out);
      return out;
    };

    // Samples of one node share a stack; their values are summed in first-seen node order. The sample and
    // timeDeltas arrays arrive as separate arrays (either order, possibly before nodes), so both are held;
    // each is a flat array of numbers.
    const byNode = new Map<number, ProfileSample>();
    let total = 0;
    let cut = false;
    let frameBudget = MAX_TOTAL_FRAMES;
    samples.forEach((id, i) => {
      const ns = scaled(deltas[i] as number, 1000, "cpu-ns", "cpuprofile");
      const r = resolve(id); // also validates the node
      if (ns <= 0) return;
      const hit = byNode.get(id);
      if (hit) {
        total = addSafe(total, ns, "cpuprofile");
        hit.value += ns;
        return;
      }
      const had = stacks.has(r.anc);
      const stack = stackOf(r.anc);
      if (!had) frameBudget -= stack.length;
      if (frameBudget < 0) {
        cut = true; // total-frames budget spent: later nodes are dropped (D-115)
        return;
      }
      if (r.depth > MAX_STACK_DEPTH) cut = true; // only for kept samples
      total = addSafe(total, ns, "cpuprofile");
      byNode.set(id, { stack, value: ns });
    });
    return {
      format: "cpuprofile",
      dataset: {
        kind: "profile",
        samples: [...byNode.values()],
        unit: "cpu-ns",
        truncation: cut ? STACK_DEPTH_TRUNCATION : NO_TRUNCATION,
      },
    };
  },
};
